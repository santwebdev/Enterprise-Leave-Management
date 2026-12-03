import { createHash, randomBytes } from 'node:crypto';
import argon2 from 'argon2';
export const hashPassword = (password) => argon2.hash(password, { type: argon2.argon2id });
export const verifyPassword = (hash, password) => argon2.verify(hash, password);
export const tokenHash = (token) => createHash('sha256').update(token).digest('hex');
export const randomToken = () => randomBytes(32).toString('hex');
export function newSession(db, employeeId, hours) {
    const token = randomToken();
    const csrf = randomToken();
    db.prepare('INSERT INTO sessions(token_hash, employee_id, csrf_token, expires_at) VALUES (?,?,?,?)')
        .run(tokenHash(token), employeeId, csrf, Date.now() + hours * 3600000);
    return { token, csrf };
}
