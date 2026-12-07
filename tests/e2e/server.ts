import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { openDatabase } from '../../server/database.js';
import { hashPassword } from '../../server/security.js';

const directory = mkdtempSync(path.join(tmpdir(), 'leave-e2e-'));
const databasePath = path.join(directory, 'app.sqlite');
const db = openDatabase(databasePath);
const hash = await hashPassword('Browser-test-password-123');
db.prepare("INSERT INTO departments(id,name) VALUES (1,'Engineering'),(2,'Operations')").run();
const put = db.prepare('INSERT INTO employees(id,code,name,email,password_hash,role,department_id,manager_id,must_change_password) VALUES (?,?,?,?,?,?,?,?,0)');
put.run(1, 'HR1', 'HR Admin', 'hr@example.test', hash, 'HR', null, null);
put.run(2, 'M1', 'Team Manager', 'manager@example.test', hash, 'MANAGER', 1, 1);
put.run(3, 'E1', 'Team Employee', 'employee@example.test', hash, 'EMPLOYEE', 1, 2);
put.run(4, 'E2', 'Other Team Employee', 'other@example.test', hash, 'EMPLOYEE', 2, 1);
db.close();
const child = spawn(process.execPath, ['dist/server/index.js'], {
  stdio: 'inherit', env: { ...process.env, HOST: '127.0.0.1', PORT: '4180', APP_ORIGIN: 'http://127.0.0.1:4180',
    APP_TIMEZONE: 'Asia/Kolkata', DATABASE_PATH: databasePath, BACKUP_DIR: path.join(directory, 'backups'), TLS_CERT_PATH: '', TLS_KEY_PATH: '' },
});
process.on('SIGINT', () => child.kill('SIGINT'));
process.on('SIGTERM', () => child.kill('SIGTERM'));
child.on('exit', code => { rmSync(directory, { recursive: true, force: true }); process.exit(code ?? 0); });
