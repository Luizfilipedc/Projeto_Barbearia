import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { hashPassword } from './auth.ts';

let dbInstance: DatabaseSync | null = null;

export function getDb(customPath?: string): DatabaseSync {
  if (dbInstance && !customPath) return dbInstance;

  const dbPath = customPath || process.env.DB_PATH || path.resolve(process.cwd(), 'data', 'barberflow.sqlite');
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  initSchema(db);

  if (!customPath) {
    dbInstance = db;
  }
  return db;
}

export function setDbForTest(db: DatabaseSync): void {
  dbInstance = db;
  initSchema(db);
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS barbershops (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      open_time TEXT NOT NULL DEFAULT '09:00',
      close_time TEXT NOT NULL DEFAULT '20:00',
      is_open INTEGER NOT NULL DEFAULT 1,
      owner_pin_hash TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      barbershop_id TEXT NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'owner',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS services (
      id TEXT PRIMARY KEY,
      barbershop_id TEXT NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL,
      price_cents INTEGER NOT NULL,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS chairs (
      id TEXT PRIMARY KEY,
      barbershop_id TEXT NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      label TEXT NOT NULL,
      barber_name TEXT NOT NULL,
      barber_specialty TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'free',
      current_service_session_id TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS appointments (
      id TEXT PRIMARY KEY,
      barbershop_id TEXT NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
      chair_id TEXT REFERENCES chairs(id) ON DELETE SET NULL,
      service_id TEXT REFERENCES services(id) ON DELETE SET NULL,
      service_name TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL,
      price_cents INTEGER NOT NULL,
      client_name TEXT NOT NULL,
      client_phone TEXT NOT NULL DEFAULT '',
      scheduled_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS service_sessions (
      id TEXT PRIMARY KEY,
      barbershop_id TEXT NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
      chair_id TEXT NOT NULL REFERENCES chairs(id) ON DELETE CASCADE,
      barber_name TEXT NOT NULL,
      appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
      service_id TEXT REFERENCES services(id) ON DELETE SET NULL,
      service_name TEXT NOT NULL,
      client_name TEXT NOT NULL,
      expected_duration_minutes INTEGER NOT NULL,
      price_cents INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      actual_duration_seconds INTEGER,
      status TEXT NOT NULL DEFAULT 'in_progress'
    );

    CREATE TABLE IF NOT EXISTS waitlist (
      id TEXT PRIMARY KEY,
      barbershop_id TEXT NOT NULL REFERENCES barbershops(id) ON DELETE CASCADE,
      client_name TEXT NOT NULL,
      client_phone TEXT NOT NULL DEFAULT '',
      preferred_chair_id TEXT REFERENCES chairs(id) ON DELETE SET NULL,
      service_id TEXT REFERENCES services(id) ON DELETE SET NULL,
      service_name TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'waiting',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_users_barbershop ON users(barbershop_id);
    CREATE INDEX IF NOT EXISTS idx_chairs_barbershop ON chairs(barbershop_id);
    CREATE INDEX IF NOT EXISTS idx_services_barbershop ON services(barbershop_id);
    CREATE INDEX IF NOT EXISTS idx_appointments_barbershop_time ON appointments(barbershop_id, scheduled_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_barbershop_started ON service_sessions(barbershop_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_waitlist_barbershop ON waitlist(barbershop_id, status);
  `);

  // Migration for existing databases created before owner_pin_hash
  const cols = db.prepare('PRAGMA table_info(barbershops)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'owner_pin_hash')) {
    db.exec(`ALTER TABLE barbershops ADD COLUMN owner_pin_hash TEXT NOT NULL DEFAULT '';`);
  }
  const missingPinShops = db
    .prepare("SELECT id FROM barbershops WHERE owner_pin_hash = '' OR owner_pin_hash IS NULL")
    .all() as Array<{ id: string }>;
  if (missingPinShops.length > 0) {
    const defaultPinHash = hashPassword('9999');
    const updateStmt = db.prepare('UPDATE barbershops SET owner_pin_hash = ? WHERE id = ?');
    for (const row of missingPinShops) {
      updateStmt.run(defaultPinHash, row.id);
    }
  }
}

export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'barbearia';
}
