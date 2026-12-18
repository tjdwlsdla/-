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
      if (req.user.role !== role) return res.status(403).json({ error: `${role} 권한이 필요합니다.` });
      next();
    };
  }

  app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body || {};
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email || '');
    if (!user || !bcrypt.compareSync(password || '', user.password_hash)) {
      return res.status(401).json({ error: '이메일 또는 비밀번호가 올바르지 않습니다.' });
    }
    const token = jwt.sign({ id: user.id, email: user.email, name: user.name, role: user.role }, JWT_SECRET, { expiresIn: '6h' });
    res.json({ token, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
  });

  app.get('/api/equipment', authRequired, (req, res) => {
    res.json(db.prepare('SELECT * FROM equipment ORDER BY id DESC').all());
  });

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

  app.post('/api/rentals', authRequired, requireRole('STUDENT'), (req, res) => {
    const { equipment_id, start_date, end_date } = req.body || {};
    if (!equipment_id || !start_date || !end_date || start_date > end_date) {
      return res.status(400).json({ error: '장비와 유효한 기간이 필요합니다.' });
    }
    const eq = db.prepare('SELECT * FROM equipment WHERE id = ?').get(equipment_id);
    if (!eq || eq.status !== 'AVAILABLE') return res.status(400).json({ error: '대여 가능한 기자재가 아닙니다.' });

    const tx = db.transaction(() => {
      const info = db.prepare(
        "INSERT INTO rentals (equipment_id, student_id, start_date, end_date, status) VALUES (?, ?, ?, ?, 'PENDING')"
      ).run(equipment_id, req.user.id, start_date, end_date);
      db.prepare('INSERT INTO rental_logs (rental_id, actor_id, action) VALUES (?, ?, ?)').run(info.lastInsertRowid, req.user.id, 'REQUEST');
      return db.prepare('SELECT * FROM rentals WHERE id = ?').get(info.lastInsertRowid);
    });
    res.status(201).json(tx());
  });

  app.post('/api/rentals/:id/cancel', authRequired, (req, res) => {
    const tx = db.transaction(() => {
      const r = db.prepare('SELECT * FROM rentals WHERE id = ?').get(req.params.id);
      if (!r) return { status: 404, body: { error: '신청 내역이 없습니다.' } };
      if (r.student_id !== req.user.id) return { status: 403, body: { error: '본인 신청만 취소할 수 있습니다.' } };
      if (r.status !== 'PENDING') return { status: 409, body: { error: 'PENDING 상태만 취소 가능합니다.' } };
      db.prepare("UPDATE rentals SET status = 'CANCELLED', updated_at = datetime('now') WHERE id = ?").run(r.id);
      db.prepare('INSERT INTO rental_logs (rental_id, actor_id, action) VALUES (?, ?, ?)').run(r.id, req.user.id, 'CANCEL');
      return { status: 200, body: { id: r.id, status: 'CANCELLED' } };
    });
    const out = tx();
    res.status(out.status).json(out.body);
  });

  app.post('/api/rentals/:id/approve', authRequired, requireRole('STAFF'), (req, res) => {
    const tx = db.transaction(() => {
      const r = db.prepare('SELECT * FROM rentals WHERE id = ?').get(req.params.id);
      if (!r) return { status: 404, body: { error: '신청 내역이 없습니다.' } };
      if (r.status !== 'PENDING') return { status: 409, body: { error: 'PENDING 상태만 승인 가능합니다.' } };
      const overlap = db.prepare(`
        SELECT id FROM rentals
        WHERE equipment_id = ? AND status = 'APPROVED' AND NOT (end_date < ? OR start_date > ?)
      `).get(r.equipment_id, r.start_date, r.end_date);
      if (overlap) return { status: 409, body: { error: '승인된 대여 기간과 겹칩니다.' } };
      db.prepare("UPDATE rentals SET status = 'APPROVED', decided_by = ?, updated_at = datetime('now') WHERE id = ?").run(req.user.id, r.id);
      db.prepare('INSERT INTO rental_logs (rental_id, actor_id, action) VALUES (?, ?, ?)').run(r.id, req.user.id, 'APPROVE');
      return { status: 200, body: { id: r.id, status: 'APPROVED' } };
    });
    const out = tx();
    res.status(out.status).json(out.body);
  });

  app.post('/api/rentals/:id/reject', authRequired, requireRole('STAFF'), (req, res) => {
    const tx = db.transaction(() => {
      const r = db.prepare('SELECT * FROM rentals WHERE id = ?').get(req.params.id);
      if (!r) return { status: 404, body: { error: '신청 내역이 없습니다.' } };
      if (r.status !== 'PENDING') return { status: 409, body: { error: 'PENDING 상태만 거절 가능합니다.' } };
      db.prepare("UPDATE rentals SET status = 'REJECTED', decided_by = ?, updated_at = datetime('now') WHERE id = ?").run(req.user.id, r.id);
      db.prepare('INSERT INTO rental_logs (rental_id, actor_id, action) VALUES (?, ?, ?)').run(r.id, req.user.id, 'REJECT');
      return { status: 200, body: { id: r.id, status: 'REJECTED' } };
    });
    const out = tx();
    res.status(out.status).json(out.body);
  });

  app.post('/api/rentals/:id/return', authRequired, requireRole('STAFF'), (req, res) => {
    const tx = db.transaction(() => {
      const r = db.prepare('SELECT * FROM rentals WHERE id = ?').get(req.params.id);
      if (!r) return { status: 404, body: { error: '신청 내역이 없습니다.' } };
      if (r.status !== 'APPROVED') return { status: 409, body: { error: 'APPROVED 상태만 반납 가능합니다.' } };
      db.prepare("UPDATE rentals SET status = 'RETURNED', updated_at = datetime('now') WHERE id = ?").run(r.id);
      db.prepare('INSERT INTO rental_logs (rental_id, actor_id, action) VALUES (?, ?, ?)').run(r.id, req.user.id, 'RETURN');
      return { status: 200, body: { id: r.id, status: 'RETURNED' } };
    });
    const out = tx();
    res.status(out.status).json(out.body);
  });

  app.get('/api/health', (_, res) => res.json({ ok: true }));
  return app;
}
