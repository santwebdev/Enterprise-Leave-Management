import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import { readConfig } from './config.js';
import { openDatabase } from './database.js';
import { createApp } from './app.js';
import { acquireOperationLock, backup } from './operations.js';
import { autoApprove } from './leave.js';
import { runAttendanceAlerts } from './attendance.js';

const config = readConfig();
const release = acquireOperationLock(config.databasePath);
process.on('exit', release);
const db = openDatabase(config.databasePath);
const app = createApp(db, config, process.argv.includes('--dev'));
function scheduledChecks() {
  try { autoApprove(db); runAttendanceAlerts(db, config.timezone); }
  catch (error) { console.error('Scheduled checks failed:', error); }
}
scheduledChecks();
const server = config.tls
  ? https.createServer({ cert: readFileSync(config.certPath), key: readFileSync(config.keyPath) }, app)
  : http.createServer(app);
let stopping = false;
let backingUp: Promise<unknown> | undefined;
function scheduledBackup() {
  if (backingUp) return;
  backingUp = backup(db, config).then(file => console.log(`Backup saved: ${file}${config.backupCopyDir ? `; copy saved in ${config.backupCopyDir}` : ''}`))
    .catch(error => console.error('Backup failed:', error)).finally(() => { backingUp = undefined; });
}
// Back up on startup and every 24 hours while the host is running.
server.listen(config.port, config.host, () => {
  console.log(`Leave Management: ${config.origin} (${config.timezone})`);
  scheduledBackup();
});
const maintenance = setInterval(() => {
  db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(Date.now());
  scheduledChecks();
}, 60000);
const daily = setInterval(scheduledBackup, 24 * 3600000);
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(maintenance); clearInterval(daily);
  server.close(async () => {
    await backingUp;
    db.close(); release();
    process.exit(0);
  });
  server.closeIdleConnections();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
server.on('error', error => { console.error(error); process.exit(1); });
