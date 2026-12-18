import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initDb } from '../src/db.js';
import { createApp } from '../src/app.js';

async function startTestServer() {
  const db = initDb({ seed: true, dbPath: ':memory:' });
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  return { server, baseUrl };
}

async function req(baseUrl, path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json() };
}

test('정상 흐름 + 권한 위반 + 기간 중복 승인 거절 + 종료 상태 재변경 거절', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const student = await req(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'student@test.ac.kr', password: 'Student1234!' }
    });
    const staff = await req(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'staff@test.ac.kr', password: 'Staff1234!' }
    });
    assert.equal(student.status, 200);
    assert.equal(staff.status, 200);

    // 1. 정상 신청
    const r1 = await req(baseUrl, '/api/rentals', {
      method: 'POST',
      token: student.data.token,
      body: { equipment_id: 1, start_date: '2026-12-20', end_date: '2026-12-22' }
    });
    assert.equal(r1.status, 201);

    // 2. 학생이 승인 시도 -> 403 거절
    const badApprove = await req(baseUrl, `/api/rentals/${r1.data.id}/approve`, {
      method: 'POST',
      token: student.data.token
    });
    assert.equal(badApprove.status, 403);

    // 3. 담당자 승인 -> 200
    const okApprove = await req(baseUrl, `/api/rentals/${r1.data.id}/approve`, {
      method: 'POST',
      token: staff.data.token
    });
    assert.equal(okApprove.status, 200);

    // 4. 겹치는 기간 신청 후 승인 -> 409 거절
    const r2 = await req(baseUrl, '/api/rentals', {
      method: 'POST',
      token: student.data.token,
      body: { equipment_id: 1, start_date: '2026-12-21', end_date: '2026-12-23' }
    });
    const dupApprove = await req(baseUrl, `/api/rentals/${r2.data.id}/approve`, {
      method: 'POST',
      token: staff.data.token
    });
    assert.equal(dupApprove.status, 409);

    // 5. 반납 처리 후 재반납 -> 409 거절
    const ret1 = await req(baseUrl, `/api/rentals/${r1.data.id}/return`, {
      method: 'POST',
      token: staff.data.token
    });
    assert.equal(ret1.status, 200);
    const ret2 = await req(baseUrl, `/api/rentals/${r1.data.id}/return`, {
      method: 'POST',
      token: staff.data.token
    });
    assert.equal(ret2.status, 409);
  } finally {
    server.close();
  }
});