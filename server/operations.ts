import { closeSync, existsSync, mkdirSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import { copyFile, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Config } from './config.js';
import type { Db } from './database.js';

// Server, setup, and restore share a lock; backups use SQLite's online API.
export function acquireOperationLock(databasePath: string) {
  mkdirSync(path.dirname(databasePath), { recursive: true });
  const filename = `${databasePath}.lock`;
  let fd: number;
  try { fd = openSync(filename, 'wx'); }
  catch { throw new Error(`Database is in use, or a stale lock exists: ${filename}. Stop the app first. After a crash, verify no server is running before removing the lock.`); }
  writeFileSync(fd, `PID ${process.pid}\n`);
  let released = false;
  return () => { if (released) return; released = true; closeSync(fd); if (existsSync(filename)) unlinkSync(filename); };
}

type BackupConfig = Pick<Config, 'backupDir'> & Partial<Pick<Config, 'backupCopyDir' | 'backupRetentionDays' | 'databasePath'>>;
const snapshotName = /^leave-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)-[a-f0-9]{8}\.sqlite$/;

function verifySnapshot(filename: string) {
  const snapshot = new Database(filename, { fileMustExist: true });
  try {
    // Make the staged snapshot self-contained; verification must not leave WAL sidecars.
    snapshot.pragma('journal_mode = DELETE');
    if (snapshot.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('Backup integrity check failed.');
  } finally { snapshot.close(); }
}

async function pruneSnapshots(directory: string, cutoff: number, protectedPaths: string[]) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const match = snapshotName.exec(entry.name);
    if (!entry.isFile() || !match) continue;
    const filename = path.join(directory, entry.name);
    if (protectedPaths.includes(await realpath(filename))) continue;
    const timestamp = match[1].replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, 'T$1:$2:$3.$4Z');
    // Ignore unrelated files and symlinks; use the snapshot date, not copy/modify time.
    if (Date.parse(timestamp) < cutoff) await rm(filename);
  }
}

export async function backup(db: Db, config: BackupConfig) {
  mkdirSync(config.backupDir, { recursive: true });
  const filename = path.join(config.backupDir, `leave-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}.sqlite`);
  const staged = `${filename}.partial`;
  let copyStaged: string | undefined;
  let saved = false;
  try {
    await db.backup(staged);
    verifySnapshot(staged);
    await rename(staged, filename);
    saved = true;
    // Resolve aliases so retention also protects a live database reached via a junction/symlink.
    const protectedPaths = await Promise.all([filename,
      ...(db.name && db.name !== ':memory:' ? [db.name] : []),
      ...(config.databasePath && existsSync(config.databasePath) ? [config.databasePath] : []),
    ].map(file => realpath(file)));
    if (config.backupCopyDir) {
      // Do not create a missing drive/mount directory and silently copy onto the host disk.
      if (!(await stat(config.backupCopyDir)).isDirectory()) throw new Error('BACKUP_COPY_DIR must be an existing directory.');
      if (await realpath(config.backupDir) === await realpath(config.backupCopyDir)) throw new Error('Backup destinations must be different directories.');
      const copyPath = path.join(config.backupCopyDir, path.basename(filename));
      copyStaged = `${copyPath}.partial`;
      await copyFile(filename, copyStaged);
      verifySnapshot(copyStaged);
      await rename(copyStaged, copyPath);
      protectedPaths.push(await realpath(copyPath));
    }
    if (config.backupRetentionDays) {
      const cutoff = Date.now() - config.backupRetentionDays * 86400000;
      await pruneSnapshots(config.backupDir, cutoff, protectedPaths);
      if (config.backupCopyDir) await pruneSnapshots(config.backupCopyDir, cutoff, protectedPaths);
    }
  } catch (error) {
    throw new Error(`Backup ${saved ? `saved locally at ${filename}, but copy or retention failed` : 'failed before completion'}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  } finally {
    await rm(staged, { force: true });
    if (copyStaged) await rm(copyStaged, { force: true });
  }
  return filename;
}
