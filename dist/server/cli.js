import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { existsSync, renameSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { readConfig } from './config.js';
import { audit, openDatabase } from './database.js';
import { hashPassword } from './security.js';
import { acquireOperationLock, backup } from './operations.js';
async function ask(label) {
    const rl = createInterface({ input: stdin, output: stdout });
    try {
        return (await rl.question(label)).trim();
    }
    finally {
        rl.close();
    }
}
async function secret(label) {
    if (!stdin.isTTY)
        throw new Error('Run account setup in an interactive terminal.');
    stdout.write(label);
    stdin.setRawMode(true);
    stdin.resume();
    return new Promise((resolve, reject) => {
        let value = '';
        const done = () => { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); stdout.write('\n'); };
        const onData = (chunk) => {
            for (const ch of chunk.toString()) {
                if (ch === '\u0003') {
                    done();
                    reject(new Error('Setup cancelled.'));
                    return;
                }
                if (ch === '\r' || ch === '\n') {
                    done();
                    resolve(value);
                    return;
                }
                if (ch === '\u007f' || ch === '\b')
                    value = value.slice(0, -1);
                else if (ch >= ' ' && ch !== '\u001b')
                    value += ch;
            }
        };
        stdin.on('data', onData);
    });
}
async function main() {
    const config = readConfig();
    const command = process.argv[2];
    if (!['setup', 'demo', 'backup', 'restore'].includes(command))
        throw new Error('Use setup, demo, backup, or restore.');
    if (command === 'restore') {
        const sourcePath = path.resolve(process.argv[3] ?? '');
        if (!process.argv[3] || !existsSync(sourcePath))
            throw new Error('Usage: npm run restore -- "C:\\path\\backup.sqlite"');
        if (sourcePath === config.databasePath)
            throw new Error('Choose a backup file, not the active database.');
        const release = acquireOperationLock(config.databasePath);
        const staged = `${config.databasePath}.restore-${Date.now()}`;
        try {
            const source = new Database(sourcePath, { readonly: true, fileMustExist: true });
            try {
                if (source.pragma('integrity_check', { simple: true }) !== 'ok' || source.pragma('user_version', { simple: true }) !== 1)
                    throw new Error('Backup integrity or schema version is invalid.');
                // Verify expected application tables before touching the active file.
                source.prepare('SELECT id, password_hash FROM employees LIMIT 1').all();
                source.prepare('SELECT token_hash FROM sessions LIMIT 1').all();
                await source.backup(staged);
            }
            finally {
                source.close();
            }
            const restored = openDatabase(staged);
            try {
                restored.prepare('DELETE FROM sessions').run();
                audit(restored, null, 'DATABASE_RESTORED', 'database', null);
                restored.pragma('wal_checkpoint(TRUNCATE)');
            }
            finally {
                restored.close();
            }
            if (existsSync(config.databasePath)) {
                const current = openDatabase(config.databasePath);
                try {
                    console.log(`Pre-restore backup: ${await backup(current, config)}`);
                    current.pragma('wal_checkpoint(TRUNCATE)');
                }
                finally {
                    current.close();
                }
            }
            for (const suffix of ['-wal', '-shm'])
                if (existsSync(config.databasePath + suffix))
                    unlinkSync(config.databasePath + suffix);
            // Windows cannot atomically rename over an open file; the lock requires the server to be stopped.
            renameSync(staged, config.databasePath);
            console.log('Restore complete. All sessions were revoked. Start the application.');
        }
        finally {
            if (existsSync(staged))
                unlinkSync(staged);
            release();
        }
        return;
    }
    if (command === 'backup' && !existsSync(config.databasePath))
        throw new Error('No database exists. Run setup first.');
    const release = command === 'backup' ? () => { } : acquireOperationLock(config.databasePath);
    const db = openDatabase(config.databasePath);
    try {
        if (command === 'backup') {
            console.log(await backup(db, config));
            return;
        }
        if (command === 'setup') {
            if (db.prepare("SELECT id FROM employees WHERE role='HR' AND active=1").get()) {
                console.log('An active HR account already exists. Setup preserved existing accounts.');
                return;
            }
            const name = z.string().min(1).max(120).parse(await ask('First HR administrator name: '));
            const email = z.email().max(254).parse(await ask('HR email: ')).toLowerCase();
            const password = z.string().min(12).max(128).parse(await secret('Password (12+ characters, hidden): '));
            if (password !== await secret('Confirm password: '))
                throw new Error('Passwords did not match.');
            const hash = await hashPassword(password);
            db.transaction(() => {
                const id = Number(db.prepare("INSERT INTO employees(code,name,email,password_hash,role,must_change_password) VALUES (?,?,?,?,'HR',0)").run(`HR-${Date.now()}`, name, email, hash).lastInsertRowid);
                audit(db, id, 'INITIAL_HR_CREATED', 'employees', id);
            })();
            console.log('HR administrator created. Run npm start after building.');
            return;
        }
        if (db.prepare('SELECT id FROM employees LIMIT 1').get())
            throw new Error('Demo seeding requires an empty database. Use a separate DATABASE_PATH.');
        const password = await secret('Temporary password for the three sample accounts (12+ characters): ');
        z.string().min(12).max(128).parse(password);
        const hash = await hashPassword(password);
        db.transaction(() => {
            const department = Number(db.prepare("INSERT INTO departments(name) VALUES ('Engineering')").run().lastInsertRowid);
            const insert = db.prepare('INSERT INTO employees(code,name,email,password_hash,role,department_id,manager_id) VALUES (?,?,?,?,?,?,?)');
            const hr = Number(insert.run('HR001', 'Sample HR', 'hr@example.test', hash, 'HR', department, null).lastInsertRowid);
            const manager = Number(insert.run('MGR001', 'Sample Manager', 'manager@example.test', hash, 'MANAGER', department, hr).lastInsertRowid);
            insert.run('EMP001', 'Sample Employee', 'employee@example.test', hash, 'EMPLOYEE', department, manager);
            audit(db, null, 'DEMO_CREATED', 'database', null);
        })();
        console.log('Created hr@example.test, manager@example.test, employee@example.test. Each must change its temporary password.');
    }
    finally {
        db.close();
        release();
    }
}
main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
