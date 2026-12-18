import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JWT_SECRET = process.env.JWT_SECRET || 'dev-only-secret-change-in-prod';

export function createApp(db) {
  const app = express();
  app.use(express.json());
  app.use(express.static(path.join(__dirname, '..', 'public')));

  function authRequired(req, res, next) {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    if (!token) return res.status(401).json({ error: '로그인이 필요합니다.' });
    try {
      req.user = jwt.verify(token, JWT_SECRET);
      next();
    } catch {
      return res.status(401).json({ error: '유효하지 않거나 만료된 토큰입니다.' });
    }
  }

  function requireRole(role) {
    return (req, res, next) => {
      if (req.user.role !== role) {
        return res.status(403).json({ error: `${role} 권한이 필요합니다.` });
      }
      next();
    };
  }

  // 회원가입
  app.post('/api/auth/register', (req, res) => {
    const { email, password, name } = req.body || {};
    if (!email || !password || !name || String(password).length < 8) {
      return res.status(400).json({ error: '이메일, 이름, 8자 이상 비밀번호가 필요합니다.' });
    }
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) return res.status(409).json({ error: '이미 가입된 이메일입니다.' });

    const hash = bcrypt.hashSync(password, 10);
    const info = db
      .prepare('INSERT INTO users (email, password_hash, name, role) VALUES (?, ?, ?, ?)')
      .run(email, hash, name, 'STUDENT');
    return res.status(201).json({ id: info.lastInsertRowid, email, name, role: 'STUDENT' });
  });

  // 로그인
  app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body || {};
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email || '');
    if (!user || !bcrypt.compareSync(password || '', user.password_hash)) {
      return res.status(401).json({ error: '이메일 또는 비밀번호가 올바르지 않습니다.' });
    }
    const token = jwt.sign(
      { id: user.id, email: user.email, name: user.name, role: user.role },
      JWT_SECRET,
      { expiresIn: '6h' }
    );
    return res.json({
      token,
      user: { id: user.id, email: user.email, name: user.name, role: user.role }
    });
  });

  // 기자재 조회
  app.get('/api/equipment', authRequired, (req, res) => {
    const rows = db.prepare('SELECT * FROM equipment ORDER BY id DESC').all();
    res.json(rows);
  });

  // 기자재 등록 (담당자)
  app.post('/api/equipment', authRequired, requireRole('STAFF'), (req, res) => {
    const { name, category } = req.body || {};
    if (!name || !category) return res.status(400).json({ error: '장비명과 분류가 필요합니다.' });
    const info = db
      .prepare('INSERT INTO equipment (name, category, status) VALUES (?, ?, ?)')
      .run(name, category, 'AVAILABLE');
    res.status(201).json(db.prepare('SELECT * FROM equipment WHERE id = ?').get(info.lastInsertRowid));
  });

  // 기자재 비활성화 (물리 삭제 대신 이력 보존)
  app.patch('/api/equipment/:id/deactivate', authRequired, requireRole('STAFF'), (req, res) => {
    const eq = db.prepare('SELECT * FROM equipment WHERE id = ?').get(req.params.id);
    if (!eq) return res.status(404).json({ error: '기자재를 찾을 수 없습니다.' });
    db.prepare("UPDATE equipment SET status = 'INACTIVE' WHERE id = ?").run(eq.id);
    res.json({ id: eq.id, status: 'INACTIVE' });
  });

  // 대여 목록 조회 (학생은 본인 것, 담당자는 전체)
  app.get('/api/rentals', authRequired, (req, res) => {
    const baseSql = `
      SELECT r.*, e.name AS equipment_name, u.name AS student_name
      FROM rentals r
      JOIN equipment e ON e.id = r.equipment_id
      JOIN users u ON u.id = r.student_id
    `;
    const rows = req.user.role === 'STAFF'
      ? db.prepare(`${baseSql} ORDER BY r.id DESC`).all()
      : db.prepare(`${baseSql} WHERE r.student_id = ? ORDER BY r.id DESC`).all(req.user.id);
    res.json(rows);
  });

  // 대여 신청 (학생)
  app.post('/api/rentals', authRequired, requireRole('STUDENT'), (req, res) => {
    const { equipment_id, start_date, end_date } = req.body || {};
    if (!equipment_id || !start_date || !end_date) {
      return res.status(400).json({ error: '장비, 시작일, 종료일이 필요합니다.' });
    }
    if (start_date > end_date) {
      return res.status(400).json({ error: '종료일은 시작일보다 빠를 수 없습니다.' });
    }
    const eq = db.prepare('SELECT * FROM equipment WHERE id = ?').get(equipment_id);
    if (!eq || eq.status !== 'AVAILABLE') {
      return res.status(400).json({ error: '대여 가능한 기자재가 아닙니다.' });
    }

    const createTx = db.transaction(() => {
      const info = db.prepare(`
        INSERT INTO rentals (equipment_id, student_id, start_date, end_date, status)
        VALUES (?, ?, ?, ?, 'PENDING')
      `).run(equipment_id, req.user.id, start_date, end_date);
      db.prepare('INSERT INTO rental_logs (rental_id, actor_id, action) VALUES (?, ?, ?)').run(
        info.lastInsertRowid, req.user.id, 'REQUEST'
      );
      return db.prepare('SELECT * FROM rentals WHERE id = ?').get(info.lastInsertRowid);
    });

    res.status(201).json(createTx());
  });

  // 대여 취소 (신청한 학생 본인, PENDING 상태만)
  app.post('/api/rentals/:id/cancel', authRequired, (req, res) => {
    const cancelTx = db.transaction(() => {
      const r = db.prepare('SELECT * FROM rentals WHERE id = ?').get(req.params.id);
      if (!r) return { status: 404, body: { error: '신청 내역을 찾을 수 없습니다.' } };
      if (r.student_id !== req.user.id) return { status: 403, body: { error: '본인 신청만 취소할 수 있습니다.' } };
      if (r.status !== 'PENDING') return { status: 409, body: { error: '신청(PENDING) 상태에서만 취소할 수 있습니다.' } };

      db.prepare("UPDATE rentals SET status = 'CANCELLED', updated_at = datetime('now') WHERE id = ?").run(r.id);
      db.prepare('INSERT INTO rental_logs (rental_id, actor_id, action) VALUES (?, ?, ?)').run(r.id, req.user.id, 'CANCEL');
      return { status: 200, body: { id: r.id, status: 'CANCELLED' } };
    });

    const out = cancelTx();
    res.status(out.status).json(out.body);
  });

  // 대여 승인 (담당자, PENDING 상태 + 기간 중복 검사 + 트랜잭션)
  app.post('/api/rentals/:id/approve', authRequired, requireRole('STAFF'), (req, res) => {
    const approveTx = db.transaction(() => {
      const r = db.prepare('SELECT * FROM rentals WHERE id = ?').get(req.params.id);
      if (!r) return { status: 404, body: { error: '신청 내역을 찾을 수 없습니다.' } };
      if (r.status !== 'PENDING') return { status: 409, body: { error: 'PENDING 상태만 승인할 수 있습니다.' } };

      const overlap = db.prepare(`
        SELECT id FROM rentals
        WHERE equipment_id = ?
          AND status = 'APPROVED'
          AND NOT (end_date < ? OR start_date > ?)
      `).get(r.equipment_id, r.start_date, r.end_date);

      if (overlap) {
        return { status: 409, body: { error: '동일 기자재의 승인된 대여 기간과 겹칩니다.' } };
      }

      db.prepare(`
        UPDATE rentals
        SET status = 'APPROVED', decided_by = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(req.user.id, r.id);
      db.prepare('INSERT INTO rental_logs (rental_id, actor_id, action) VALUES (?, ?, ?)').run(r.id, req.user.id, 'APPROVE');
      return { status: 200, body: { id: r.id, status: 'APPROVED' } };
    });

    const out = approveTx();
    res.status(out.status).json(out.body);
  });

  // 대여 거절 (담당자, PENDING 상태만)
  app.post('/api/rentals/:id/reject', authRequired, requireRole('STAFF'), (req, res) => {
    const rejectTx = db.transaction(() => {
      const r = db.prepare('SELECT * FROM rentals WHERE id = ?').get(req.params.id);
      if (!r) return { status: 404, body: { error: '신청 내역을 찾을 수 없습니다.' } };
      if (r.status !== 'PENDING') return { status: 409, body: { error: 'PENDING 상태만 거절할 수 있습니다.' } };

      db.prepare(`
        UPDATE rentals
        SET status = 'REJECTED', decided_by = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(req.user.id, r.id);
      db.prepare('INSERT INTO rental_logs (rental_id, actor_id, action) VALUES (?, ?, ?)').run(r.id, req.user.id, 'REJECT');
      return { status: 200, body: { id: r.id, status: 'REJECTED' } };
    });

    const out = rejectTx();
    res.status(out.status).json(out.body);
  });

  // 반납 처리 (담당자, APPROVED 상태만)
  app.post('/api/rentals/:id/return', authRequired, requireRole('STAFF'), (req, res) => {
    const returnTx = db.transaction(() => {
      const r = db.prepare('SELECT * FROM rentals WHERE id = ?').get(req.params.id);
      if (!r) return { status: 404, body: { error: '신청 내역을 찾을 수 없습니다.' } };
      if (r.status !== 'APPROVED') return { status: 409, body: { error: '대여 중(APPROVED) 상태만 반납할 수 있습니다.' } };

      db.prepare("UPDATE rentals SET status = 'RETURNED', updated_at = datetime('now') WHERE id = ?").run(r.id);
      db.prepare('INSERT INTO rental_logs (rental_id, actor_id, action) VALUES (?, ?, ?)').run(r.id, req.user.id, 'RETURN');
      return { status: 200, body: { id: r.id, status: 'RETURNED' } };
    });

    const out = returnTx();
    res.status(out.status).json(out.body);
  });

  app.get('/api/health', (_, res) => res.json({ ok: true }));
  return app;
}