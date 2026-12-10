import 'dotenv/config';
import path from 'node:path';
import { z } from 'zod';

const schema = z.object({
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_ORIGIN: z.url().default('http://localhost:3000'),
  APP_TIMEZONE: z.string().default('Asia/Kolkata'),
  DATABASE_PATH: z.string().default('./data/leave-management.sqlite'),
  BACKUP_DIR: z.string().default('./backups'),
  BACKUP_COPY_DIR: z.string().trim().default(''),
  BACKUP_RETENTION_DAYS: z.coerce.number().int().min(0).max(3650).default(0),
  SESSION_HOURS: z.coerce.number().int().min(1).max(24).default(8),
  TLS_CERT_PATH: z.string().default(''),
  TLS_KEY_PATH: z.string().default(''),
  EMAIL_ENABLED: z.enum(['true', 'false']).default('false'),
  BREVO_API_KEY: z.string().trim().default(''),
  EMAIL_FROM_ADDRESS: z.union([z.email().max(254), z.literal('')]).default(''),
  EMAIL_FROM_NAME: z.string().trim().min(1).max(120).default('Leave Management'),
});

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const value = schema.parse(env);
  if (value.EMAIL_ENABLED === 'true' && (!value.BREVO_API_KEY || !value.EMAIL_FROM_ADDRESS)) {
    throw new Error('Email requires BREVO_API_KEY and a verified EMAIL_FROM_ADDRESS. See docs/EMAIL-SETUP.md.');
  }
  new Intl.DateTimeFormat('en', { timeZone: value.APP_TIMEZONE }).format();
  if (Boolean(value.TLS_CERT_PATH) !== Boolean(value.TLS_KEY_PATH)) {
    throw new Error('Set both TLS_CERT_PATH and TLS_KEY_PATH.');
  }
  const tls = Boolean(value.TLS_CERT_PATH);
  const origin = new URL(value.APP_ORIGIN);
  if (origin.origin !== value.APP_ORIGIN) throw new Error('APP_ORIGIN must contain only scheme, host and port.');
  if (tls !== (origin.protocol === 'https:')) throw new Error('APP_ORIGIN scheme must match TLS configuration.');
  if (!['http:', 'https:'].includes(origin.protocol)) throw new Error('Use an HTTP or HTTPS origin.');
  if (!['127.0.0.1', 'localhost', '::1'].includes(value.HOST) && !tls) {
    throw new Error('Wi-Fi access requires TLS certificates. See docs/WINDOWS-SETUP.md.');
  }
  const databasePath = path.resolve(value.DATABASE_PATH);
  const backupDir = path.resolve(value.BACKUP_DIR);
  const backupCopyDir = value.BACKUP_COPY_DIR ? path.resolve(value.BACKUP_COPY_DIR) : undefined;
  if (backupCopyDir === backupDir) throw new Error('BACKUP_COPY_DIR must differ from BACKUP_DIR.');
  for (const privatePath of [databasePath, backupDir, ...(backupCopyDir ? [backupCopyDir] : []), ...(tls ? [path.resolve(value.TLS_KEY_PATH)] : [])]) {
    for (const publicDir of [path.resolve('dist/client'), path.resolve('public')]) {
      const relative = path.relative(publicDir, privatePath);
      if (relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
        throw new Error('Database, backups, and TLS private keys must stay outside public folders.');
      }
    }
  }
  return {
    host: value.HOST, port: value.PORT, origin: value.APP_ORIGIN,
    timezone: value.APP_TIMEZONE, databasePath,
    backupDir, backupCopyDir, backupRetentionDays: value.BACKUP_RETENTION_DAYS, sessionHours: value.SESSION_HOURS,
    tls, certPath: path.resolve(value.TLS_CERT_PATH), keyPath: path.resolve(value.TLS_KEY_PATH),
    email: { enabled: value.EMAIL_ENABLED === 'true', apiKey: value.BREVO_API_KEY,
      fromAddress: value.EMAIL_FROM_ADDRESS, fromName: value.EMAIL_FROM_NAME, origin: value.APP_ORIGIN },
  };
}
export type Config = ReturnType<typeof readConfig>;
