import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { migrateWorkflows, schemaVersion } from './migrations.js';

export type Db = Database.Database;
export type Role = 'EMPLOYEE' | 'MANAGER' | 'HR';
export interface Employee {
  id: number; code: string; name: string; email: string; role: Role;
  department_id: number | null; manager_id: number | null;
  active: number; must_change_password: number; created_at: string;
}
export const publicColumns = 'e.id, e.code, e.name, e.email, e.role, e.department_id, e.manager_id, e.active, e.must_change_password, e.created_at';

export function openDatabase(filename: string): Db {
  if (filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true });
  const db = new Database(filename);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  const version = db.pragma('user_version', { simple: true }) as number;
  if (version > schemaVersion) { db.close(); throw new Error('Database is newer than this application.'); }
  if (version < 1) db.transaction(() => {
    db.exec(`
      CREATE TABLE departments (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE TABLE employees (
        id INTEGER PRIMARY KEY, code TEXT NOT NULL COLLATE NOCASE UNIQUE,
        name TEXT NOT NULL, email TEXT NOT NULL COLLATE NOCASE UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('EMPLOYEE','MANAGER','HR')),
        department_id INTEGER REFERENCES departments(id),
        manager_id INTEGER REFERENCES employees(id),
        active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
        must_change_password INTEGER NOT NULL DEFAULT 1 CHECK(must_change_password IN (0,1)),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        CHECK(manager_id IS NULL OR manager_id <> id)
      );
      CREATE INDEX employees_manager ON employees(manager_id, active);
      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES employees(id),
        csrf_token TEXT NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE INDEX sessions_expiry ON sessions(expires_at);
      CREATE TABLE notifications (
        id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES employees(id),
        message TEXT NOT NULL, read_at TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE INDEX notifications_employee ON notifications(employee_id, id);
      CREATE TABLE audit_logs (
        id INTEGER PRIMARY KEY, actor_id INTEGER REFERENCES employees(id),
        action TEXT NOT NULL, entity TEXT NOT NULL, entity_id INTEGER,
        details TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      PRAGMA user_version = 1;
    `);
  })();
  migrateWorkflows(db);
  return db;
}

export function audit(db: Db, actor: number | null, action: string, entity: string, id: number | null, details: unknown = {}) {
  db.prepare('INSERT INTO audit_logs(actor_id, action, entity, entity_id, details) VALUES (?,?,?,?,?)')
    .run(actor, action, entity, id, JSON.stringify(details));
}
