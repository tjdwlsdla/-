import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initDb } from '../src/db.js';
import { createApp } from '../src/app.js';

async function req(baseUrl, path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json() };
}

test('정상 흐름 + 권한 위반 + 기간 중복 승인 거절 + 재반납 거절', async () => {
  const db = initDb({ seed: true, dbPath: ':memory:' });
  const server = await new Promise((resolve) => {
    const s = createApp(db).listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const student = await req(baseUrl, '/api/auth/login', { method: 'POST', body: { email: 'student@test.ac.kr', password: 'Student1234!' } });
    const staff = await req(baseUrl, '/api/auth/login', { method: 'POST', body: { email: 'staff@test.ac.kr', password: 'Staff1234!' } });
    const r1 = await req(baseUrl, '/api/rentals', { method: 'POST', token: student.data.token, body: { equipment_id: 1, start_date: '2026-12-20', end_date: '2026-12-22' } });
    assert.equal(r1.status, 201);
    assert.equal((await req(baseUrl, `/api/rentals/${r1.data.id}/approve`, { method: 'POST', token: student.data.token })).status, 403);
    assert.equal((await req(baseUrl, `/api/rentals/${r1.data.id}/approve`, { method: 'POST', token: staff.data.token })).status, 200);
    const r2 = await req(baseUrl, '/api/rentals', { method: 'POST', token: student.data.token, body: { equipment_id: 1, start_date: '2026-12-21', end_date: '2026-12-23' } });
    assert.equal((await req(baseUrl, `/api/rentals/${r2.data.id}/approve`, { method: 'POST', token: staff.data.token })).status, 409);
    assert.equal((await req(baseUrl, `/api/rentals/${r1.data.id}/return`, { method: 'POST', token: staff.data.token })).status, 200);
    assert.equal((await req(baseUrl, `/api/rentals/${r1.data.id}/return`, { method: 'POST', token: staff.data.token })).status, 409);
  } finally {
    server.close();
  }
});
