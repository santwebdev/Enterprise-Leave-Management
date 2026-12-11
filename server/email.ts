import { randomUUID } from 'node:crypto';
import type { Config } from './config.js';
import type { Db } from './database.js';

type EmailConfig = Config['email'];
export interface EmailContent { subject: string; text: string }
const settings = new WeakMap<Db, EmailConfig>();

export function configureEmail(db: Db, config: EmailConfig) {
  settings.set(db, config);
}

// Called in the same transaction as the in-app notification and business change.
export function queueEmail(db: Db, notificationId: number, content: EmailContent) {
  if (!settings.get(db)?.enabled) return;
  db.prepare('INSERT INTO email_outbox(id,notification_id,subject,body) VALUES (?,?,?,?)')
    .run(randomUUID(), notificationId, content.subject, content.text);
}

interface PendingEmail {
  id: string; subject: string; body: string; attempts: number;
  name: string; email: string; active: number;
}
class DeliveryError extends Error {
  constructor(message: string, readonly retryAfterMs = 0) { super(message); }
}
function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

async function sendEmail(config: EmailConfig, row: PendingEmail, fetcher: typeof fetch) {
  const text = `Hello ${row.name},\n\n${row.body}\n\nOpen Leave Management: ${config.origin}\nSign in to review this update.\n\nThis is an automated notification.`;
  const response = await fetcher('https://api.brevo.com/v3/smtp/email', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { accept: 'application/json', 'content-type': 'application/json', 'api-key': config.apiKey },
    body: JSON.stringify({ sender: { email: config.fromAddress, name: config.fromName },
      to: [{ email: row.email, name: row.name }], subject: row.subject,
      textContent: text, htmlContent: `<html><body><p>${escapeHtml(text).replaceAll('\n', '<br>')}</p></body></html>` }),
  });
  // Do not log provider response bodies: they can contain employee details.
  if (!response.ok) {
    const retryAfter = response.headers.get('retry-after');
    const seconds = retryAfter && Number(retryAfter);
    const delay = retryAfter ? (Number.isFinite(seconds) ? Number(seconds) * 1000 : Date.parse(retryAfter) - Date.now()) : 0;
    await response.body?.cancel();
    throw new DeliveryError(`Brevo HTTP ${response.status}`, Number.isFinite(delay) ? Math.max(0, Math.min(delay, 86400000)) : 0);
  }
  await response.body?.cancel();
}

// A single server owns the database lock. Share a promise to prevent overlapping
// startup/timer runs, and drain this promise before closing SQLite on shutdown.
export function createEmailWorker(db: Db, config: EmailConfig, fetcher: typeof fetch = fetch,
  log: (message: string) => void = console.warn) {
  configureEmail(db, config);
  let running: Promise<void> | undefined;
  let stopped = false;
  async function deliver(now: number) {
    const rows = db.prepare(`SELECT o.id,o.subject,o.body,o.attempts,e.name,e.email,e.active
      FROM email_outbox o JOIN notifications n ON n.id=o.notification_id JOIN employees e ON e.id=n.employee_id
      WHERE o.status='PENDING' AND o.next_attempt_at<=? ORDER BY o.next_attempt_at,o.rowid LIMIT 10`).all(now) as PendingEmail[];
    for (const row of rows) {
      if (stopped) break;
      if (!row.active) {
        db.prepare("UPDATE email_outbox SET status='SKIPPED',last_error='Recipient inactive' WHERE id=?").run(row.id);
        continue;
      }
      try {
        await sendEmail(config, row, fetcher);
      } catch (error) {
        const message = error instanceof DeliveryError ? error.message : 'Email network error or timeout';
        const delay = Math.max(Math.min(60000 * 2 ** Math.min(row.attempts, 6), 3600000), error instanceof DeliveryError ? error.retryAfterMs : 0);
        db.prepare('UPDATE email_outbox SET attempts=attempts+1,next_attempt_at=?,last_error=? WHERE id=?')
          .run(now + delay, message, row.id);
        if (!(error instanceof DeliveryError) || /HTTP (401|402|403|429|5\d\d)$/.test(message)) {
          db.prepare("UPDATE email_outbox SET next_attempt_at=MAX(next_attempt_at,?) WHERE status='PENDING'").run(now + delay);
        }
        log(`Email ${row.id} deferred: ${message}. Check docs/EMAIL-SETUP.md.`);
        // Authentication, quota, or network failures are usually shared by the
        // whole queue. Stop the batch instead of hammering the provider.
        break;
      }
      db.prepare("UPDATE email_outbox SET status='SENT',attempts=attempts+1,sent_at=?,last_error=NULL WHERE id=?")
        .run(new Date().toISOString(), row.id);
    }
  }
  return {
    run(now = Date.now()): Promise<void> {
      if (stopped || !config.enabled) return Promise.resolve();
      if (!running) running = deliver(now).catch(() => log('Email queue processing failed. Check the database and restart the application.'))
        .finally(() => { running = undefined; });
      return running;
    },
    async stop() { stopped = true; await running; },
  };
}
