import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';

export function openDb(dbPath = process.env.DB_PATH || './data/equipflow.db') {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  return db;
}

export function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('STUDENT', 'STAFF')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS equipment (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'INACTIVE')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS rentals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      equipment_id INTEGER NOT NULL REFERENCES equipment(id),
      student_id INTEGER NOT NULL REFERENCES users(id),
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'RETURNED')),
      decided_by INTEGER REFERENCES users(id),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK (start_date <= end_date)
    );

    CREATE TABLE IF NOT EXISTS rental_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rental_id INTEGER NOT NULL REFERENCES rentals(id),
      actor_id INTEGER NOT NULL REFERENCES users(id),
      action TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

export function seedData(db) {
  const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (userCount > 0) return;

  const studentHash = bcrypt.hashSync('Student1234!', 10);
  const staffHash = bcrypt.hashSync('Staff1234!', 10);

  db.prepare(
    'INSERT INTO users (email, password_hash, name, role) VALUES (?, ?, ?, ?)'
  ).run('student@test.ac.kr', studentHash, '김학생', 'STUDENT');
  db.prepare(
    'INSERT INTO users (email, password_hash, name, role) VALUES (?, ?, ?, ?)'
  ).run('staff@test.ac.kr', staffHash, '박담당', 'STAFF');

  db.prepare(
    'INSERT INTO equipment (name, category, status) VALUES (?, ?, ?)'
  ).run('MacBook Pro 14 (A-01)', '노트북', 'AVAILABLE');
  db.prepare(
    'INSERT INTO equipment (name, category, status) VALUES (?, ?, ?)'
  ).run('Sony A7 IV (C-02)', '카메라', 'AVAILABLE');
  db.prepare(
    'INSERT INTO equipment (name, category, status) VALUES (?, ?, ?)'
  ).run('iPad Pro 12.9 (T-03)', '태블릿', 'AVAILABLE');
}

export function initDb({ seed = false, dbPath } = {}) {
  const db = openDb(dbPath);
  initSchema(db);
  if (seed) seedData(db);
  return db;
}