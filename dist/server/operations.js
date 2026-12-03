import { closeSync, existsSync, mkdirSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
// Server, setup, and restore share a lock; backups use SQLite's online API.
export function acquireOperationLock(databasePath) {
    mkdirSync(path.dirname(databasePath), { recursive: true });
    const filename = `${databasePath}.lock`;
    let fd;
    try {
        fd = openSync(filename, 'wx');
    }
    catch {
        throw new Error(`Database is in use, or a stale lock exists: ${filename}. Stop the app first. After a crash, verify no server is running before removing the lock.`);
    }
    writeFileSync(fd, `PID ${process.pid}\n`);
    let released = false;
    return () => { if (released)
        return; released = true; closeSync(fd); if (existsSync(filename))
        unlinkSync(filename); };
}
export async function backup(db, config) {
    mkdirSync(config.backupDir, { recursive: true });
    const filename = path.join(config.backupDir, `leave-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}.sqlite`);
    await db.backup(filename);
    return filename;
}
