import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { openDatabase } from '../server/database.js';
import { readConfig } from '../server/config.js';
import { hashPassword } from '../server/security.js';
import { acquireOperationLock, backup } from '../server/operations.js';

const password = 'Initial-password-123';
const hash = await hashPassword(password);
const temp = mkdtempSync(path.join(tmpdir(), 'leave-foundation-'));
after(() => rmSync(temp, { recursive: true, force: true }));
function fixture(temporary = false) {
  const db = openDatabase(':memory:');
  db.prepare("INSERT INTO departments(id,name) VALUES (1,'Engineering')").run();
  const insert = db.prepare('INSERT INTO employees(id,code,name,email,password_hash,role,department_id,manager_id,must_change_password) VALUES (?,?,?,?,?,?,1,?,?)');
  insert.run(1, 'HR01', 'HR User', 'hr@example.test', hash, 'HR', null, 0);
  insert.run(2, 'M01', 'Manager One', 'manager@example.test', hash, 'MANAGER', 1, 0);
  insert.run(3, 'E01', 'Employee One', 'employee@example.test', hash, 'EMPLOYEE', 2, temporary ? 1 : 0);
  insert.run(4, 'E02', 'Other Employee', 'other@example.test', hash, 'EMPLOYEE', 1, 0);
  const config = readConfig({ DATABASE_PATH: path.join(temp, 'unused.sqlite') });
  return { db, app: createApp(db, config), config };
}
async function login(app: ReturnType<typeof createApp>, email = 'hr@example.test') {
  const agent = request.agent(app);
  const response = await agent.post('/api/auth/login').send({ email, password }).expect(200);
  return { agent, csrf: response.body.csrf as string, response };
}

test('login uses an HTTP-only cookie and exposes no password hash', async () => {
  const { db, app } = fixture();
  try {
    await request(app).get('/api/employees').expect(401);
    await request(app).post('/api/auth/login').send({ email: 'hr@example.test', password: 'wrong' }).expect(401);
    const { agent, response } = await login(app);
    assert.match(response.headers['set-cookie'][0], /HttpOnly/);
    assert.match(response.headers['set-cookie'][0], /SameSite=Strict/);
    const me = await agent.get('/api/auth/me').expect(200);
    assert.equal(me.body.user.role, 'HR');
    assert.equal(me.body.user.password_hash, undefined);
    const rows = await agent.get('/api/employees').expect(200);
    assert.equal(rows.body.length, 4);
    assert.equal(JSON.stringify(rows.body).includes('argon2'), false);
  } finally { db.close(); }
});

test('employee and manager directory scopes are enforced by the server', async () => {
  const { db, app } = fixture();
  try {
    const employee = await login(app, 'employee@example.test');
    assert.deepEqual((await employee.agent.get('/api/employees').expect(200)).body.map((e: { id: number }) => e.id), [3]);
    await employee.agent.get('/api/admin/audit').expect(403);
    await employee.agent.post('/api/admin/departments').set('X-CSRF-Token', employee.csrf).send({ name: 'Forbidden' }).expect(403);
    const manager = await login(app, 'manager@example.test');
    const ids = (await manager.agent.get('/api/employees').expect(200)).body.map((e: { id: number }) => e.id).sort();
    assert.deepEqual(ids, [2, 3]);
    await manager.agent.get('/api/admin/audit').expect(403);
  } finally { db.close(); }
});

test('mutations require CSRF tokens and reject foreign origins', async () => {
  const { db, app } = fixture();
  try {
    const { agent, csrf } = await login(app);
    await agent.post('/api/admin/departments').send({ name: 'Operations' }).expect(403);
    await agent.post('/api/admin/departments').set('X-CSRF-Token', 'é'.repeat(64)).send({ name: 'Operations' }).expect(403);
    await agent.post('/api/admin/departments').set('Origin', 'https://foreign.test').set('X-CSRF-Token', csrf).send({ name: 'Operations' }).expect(403);
    await agent.post('/api/admin/departments').set('X-CSRF-Token', csrf).send({ name: 'Operations' }).expect(201);
    await agent.post('/api/admin/departments').set('X-CSRF-Token', csrf).send({ name: 'operations' }).expect(409);
  } finally { db.close(); }
});

test('temporary passwords block business endpoints until changed and rotate sessions', async () => {
  const { db, app } = fixture(true);
  try {
    const { agent, csrf } = await login(app, 'employee@example.test');
    const other = await login(app, 'employee@example.test');
    await agent.get('/api/employees').expect(403);
    const changed = await agent.post('/api/auth/password').set('X-CSRF-Token', csrf).send({ current_password: password, new_password: 'New-password-456' }).expect(200);
    assert.notEqual(changed.body.csrf, csrf);
    await agent.get('/api/employees').expect(200);
    await other.agent.get('/api/auth/me').expect(401);
    await agent.post('/api/auth/logout').set('X-CSRF-Token', changed.body.csrf).expect(200);
    await agent.get('/api/auth/me').expect(401);
  } finally { db.close(); }
});

test('HR creates accounts, enforces uniqueness and records changes without secrets', async () => {
  const { db, app } = fixture();
  try {
    const { agent, csrf } = await login(app);
    const employee = { code: 'E03', name: 'New Person', email: 'new@example.test', role: 'EMPLOYEE', department_id: 1, manager_id: 2, temporary_password: password };
    const created = await agent.post('/api/admin/employees').set('X-CSRF-Token', csrf).send(employee).expect(201);
    await agent.post('/api/admin/employees').set('X-CSRF-Token', csrf).send(employee).expect(409);
    const fresh = await login(app, employee.email);
    assert.equal((await fresh.agent.get('/api/auth/me')).body.user.must_change_password, 1);
    assert.equal((db.prepare('SELECT COUNT(*) count FROM notifications WHERE employee_id=?').get(created.body.id) as { count: number }).count, 1);
    const audit = await agent.get('/api/admin/audit').expect(200);
    assert.ok(audit.body.some((a: { action: string }) => a.action === 'EMPLOYEE_CREATED'));
    assert.ok(!JSON.stringify(audit.body).includes(password));
  } finally { db.close(); }
});

test('last HR protection, eligible managers, cycles, and active reports are validated', async () => {
  const { db, app } = fixture();
  try {
    const { agent, csrf } = await login(app);
    const patch = (id: number, body: object) => agent.patch(`/api/admin/employees/${id}`).set('X-CSRF-Token', csrf).send(body);
    await patch(1, { active: false }).expect(409);
    await patch(1, { role: 'EMPLOYEE' }).expect(409);
    await patch(2, { active: false }).expect(409);
    await patch(2, { role: 'EMPLOYEE' }).expect(409);
    await patch(2, { manager_id: 2 }).expect(400);
    await patch(1, { manager_id: 2 }).expect(400);
    await patch(4, { manager_id: 3 }).expect(400);
    await patch(4, { department_id: 999 }).expect(400);
  } finally { db.close(); }
});

test('deactivation preserves records and revokes sessions; reset forces password change', async () => {
  const { db, app } = fixture();
  try {
    const hr = await login(app);
    const employee = await login(app, 'employee@example.test');
    await hr.agent.patch('/api/admin/employees/3').set('X-CSRF-Token', hr.csrf).send({ active: false }).expect(200);
    await employee.agent.get('/api/auth/me').expect(401);
    assert.ok(db.prepare('SELECT id FROM employees WHERE id=3').get());
    await request(app).post('/api/auth/login').send({ email: 'employee@example.test', password }).expect(401);
    await hr.agent.patch('/api/admin/employees/3').set('X-CSRF-Token', hr.csrf).send({ active: true }).expect(200);
    const again = await login(app, 'employee@example.test');
    await hr.agent.post('/api/admin/employees/3/reset-password').set('X-CSRF-Token', hr.csrf).send({ temporary_password: 'Reset-password-789' }).expect(200);
    await again.agent.get('/api/auth/me').expect(401);
    assert.equal((db.prepare('SELECT must_change_password FROM employees WHERE id=3').get() as { must_change_password: number }).must_change_password, 1);
  } finally { db.close(); }
});

test('notifications can only be read by their owner; expired sessions are rejected', async () => {
  const { db, app } = fixture();
  try {
    db.prepare("INSERT INTO notifications(id,employee_id,message) VALUES (1,3,'Private update')").run();
    const other = await login(app, 'other@example.test');
    assert.deepEqual((await other.agent.get('/api/notifications')).body, []);
    await other.agent.post('/api/notifications/1/read').set('X-CSRF-Token', other.csrf).expect(404);
    const owner = await login(app, 'employee@example.test');
    await owner.agent.post('/api/notifications/1/read').set('X-CSRF-Token', owner.csrf).expect(200);
    db.prepare('UPDATE sessions SET expires_at=0').run();
    await owner.agent.get('/api/auth/me').expect(401);
  } finally { db.close(); }
});

test('login attempts are rate limited', async () => {
  const { db, app } = fixture();
  try {
    for (let i = 0; i < 10; i++) await request(app).post('/api/auth/login').send({ email: 'missing@example.test', password: 'wrong' }).expect(401);
    await request(app).post('/api/auth/login').send({ email: 'missing@example.test', password: 'wrong' }).expect(429);
  } finally { db.close(); }
});

test('Wi-Fi binding requires HTTPS and validates application timezone', () => {
  assert.throws(() => readConfig({ HOST: '0.0.0.0' }), /requires TLS/);
  assert.throws(() => readConfig({ APP_TIMEZONE: 'Invalid/Zone' }));
  assert.throws(() => readConfig({ TLS_CERT_PATH: './test.pem' }), /both/);
  assert.throws(() => readConfig({ DATABASE_PATH: './dist/client/private.sqlite' }), /outside public/);
  assert.throws(() => readConfig({ BACKUP_DIR: './public/backups' }), /outside public/);
  assert.equal(readConfig({ HOST: '0.0.0.0', APP_ORIGIN: 'https://192.168.1.2:3000', TLS_CERT_PATH: './cert.pem', TLS_KEY_PATH: './key.pem' }).tls, true);
});

test('database survives restart; online backup restores through CLI and rejects a running server', async () => {
  const databasePath = path.join(temp, 'restore.sqlite');
  const backupDir = path.join(temp, 'snapshots');
  let db = openDatabase(databasePath);
  db.prepare("INSERT INTO departments(name) VALUES ('Original')").run();
  const original = await backup(db, { backupDir });
  const filename = path.join(backupDir, 'leave-2001-01-01T00-00-00-000Z-1234abcd.sqlite');
  renameSync(original, filename);
  db.prepare("UPDATE departments SET name='Changed'").run();
  db.close();
  db = openDatabase(databasePath);
  assert.equal((db.prepare('SELECT name FROM departments').get() as { name: string }).name, 'Changed');
  db.close();
  const env = { ...process.env, DATABASE_PATH: databasePath, BACKUP_DIR: backupDir, BACKUP_RETENTION_DAYS: '1', BACKUP_COPY_DIR: '' };
  const execute = () => promisify(execFile)(process.execPath, ['--import', 'tsx', 'server/cli.ts', 'restore', filename], { env });
  const release = acquireOperationLock(databasePath);
  try { await assert.rejects(execute(), /Database is in use/); } finally { release(); }
  await execute();
  assert.ok(existsSync(filename));
  db = openDatabase(databasePath);
  try {
    assert.equal((db.prepare('SELECT name FROM departments').get() as { name: string }).name, 'Original');
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action='DATABASE_RESTORED'").get());
  } finally { db.close(); }
});
