import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { openDatabase } from '../server/database.js';
import { readConfig } from '../server/config.js';
import { backup } from '../server/operations.js';

const oldSnapshot = 'leave-2001-01-01T00-00-00-000Z-1234abcd.sqlite';
function fixture() {
  const directory = mkdtempSync(path.join(tmpdir(), 'leave-operations-'));
  const backupDir = path.join(directory, 'backups');
  const backupCopyDir = path.join(directory, 'second drive');
  mkdirSync(backupDir); mkdirSync(backupCopyDir);
  const db = openDatabase(path.join(directory, 'app.sqlite'));
  db.prepare("INSERT INTO departments(name) VALUES ('Committed WAL data')").run();
  return { directory, backupDir, backupCopyDir, db, close() { db.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('backup retention and secondary destination configuration are validated', () => {
  assert.equal(readConfig({}).backupRetentionDays, 0);
  assert.equal(readConfig({}).backupCopyDir, undefined);
  assert.equal(readConfig({ BACKUP_RETENTION_DAYS: '30' }).backupRetentionDays, 30);
  for (const value of ['-1', '1.5', 'invalid', '3651']) assert.throws(() => readConfig({ BACKUP_RETENTION_DAYS: value }));
  assert.throws(() => readConfig({ BACKUP_COPY_DIR: './public/copies' }), /outside public/);
  assert.throws(() => readConfig({ BACKUP_COPY_DIR: './backups' }), /must differ/);
});

test('verified backups and second copies include committed WAL data without partial files', async () => {
  const f = fixture();
  try {
    const filename = await backup(f.db, f);
    const copy = path.join(f.backupCopyDir, path.basename(filename));
    assert.deepEqual(readFileSync(copy), readFileSync(filename));
    const restored = new Database(copy, { readonly: true });
    try {
      assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok');
      assert.deepEqual(restored.prepare('SELECT name FROM departments').all(), [{ name: 'Committed WAL data' }]);
    } finally { restored.close(); }
    assert.deepEqual(readdirSync(f.backupDir), [path.basename(filename)]);
    assert.deepEqual(readdirSync(f.backupCopyDir), [path.basename(filename)]);
  } finally { f.close(); }
});

test('retention removes only expired application snapshots after both destinations succeed', async () => {
  const f = fixture();
  try {
    for (const directory of [f.backupDir, f.backupCopyDir]) {
      writeFileSync(path.join(directory, oldSnapshot), 'expired');
      writeFileSync(path.join(directory, 'manual-recovery.sqlite'), 'keep');
      writeFileSync(path.join(directory, `${oldSnapshot}.partial`), 'keep');
      writeFileSync(path.join(directory, 'leave-2099-01-01T00-00-00-000Z-1234abcd.sqlite'), 'future');
      mkdirSync(path.join(directory, 'leave-2001-01-01T00-00-00-000Z-aaaaaaaa.sqlite'));
    }
    const filename = await backup(f.db, { ...f, backupRetentionDays: 30 });
    for (const directory of [f.backupDir, f.backupCopyDir]) {
      assert.equal(existsSync(path.join(directory, oldSnapshot)), false);
      for (const keep of ['manual-recovery.sqlite', `${oldSnapshot}.partial`, 'leave-2099-01-01T00-00-00-000Z-1234abcd.sqlite', 'leave-2001-01-01T00-00-00-000Z-aaaaaaaa.sqlite', path.basename(filename)]) {
        assert.ok(existsSync(path.join(directory, keep)), keep);
      }
    }
  } finally { f.close(); }
});

test('retention is disabled by default and protects the active database path', async () => {
  const f = fixture();
  try {
    const filename = path.join(f.backupDir, oldSnapshot);
    await f.db.backup(filename);
    await backup(f.db, { backupDir: f.backupDir });
    assert.ok(existsSync(filename));
    const active = openDatabase(filename);
    try {
      const alias = path.join(f.directory, 'backup directory alias');
      symlinkSync(f.backupDir, alias, 'junction');
      await backup(active, { backupDir: alias, backupRetentionDays: 1 });
      assert.ok(existsSync(filename));
      assert.equal(active.pragma('integrity_check', { simple: true }), 'ok');
    } finally { active.close(); }
  } finally { f.close(); }
});

test('unavailable secondary storage preserves local backup and skips retention', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.backupDir, oldSnapshot), 'keep on copy failure');
    const missing = path.join(f.directory, 'disconnected drive');
    await assert.rejects(backup(f.db, { ...f, backupCopyDir: missing, backupRetentionDays: 1 }), /saved locally.*copy or retention failed/);
    assert.equal(existsSync(missing), false);
    assert.ok(existsSync(path.join(f.backupDir, oldSnapshot)));
    const names = readdirSync(f.backupDir);
    assert.equal(names.length, 2);
    assert.equal(names.some(name => name.endsWith('.partial')), false);
  } finally { f.close(); }
});

test('failed snapshot verification never publishes a completed backup or prunes history', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.backupDir, oldSnapshot), 'keep');
    const invalidSource = { backup: async (filename: string) => { writeFileSync(filename, 'invalid SQLite'); } };
    await assert.rejects(backup(invalidSource as unknown as typeof f.db, { ...f, backupRetentionDays: 1 }), /failed before completion/);
    assert.deepEqual(readdirSync(f.backupDir), [oldSnapshot]);
    assert.deepEqual(readdirSync(f.backupCopyDir), []);
  } finally { f.close(); }
});
