import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { z, ZodError } from 'zod';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { audit, publicColumns } from './database.js';
import { hashPassword, newSession, tokenHash, verifyPassword } from './security.js';
class HttpError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
const idSchema = z.coerce.number().int().positive();
const passwordSchema = z.string().min(12).max(128);
const employeeFields = {
    code: z.string().trim().min(1).max(40), name: z.string().trim().min(1).max(120),
    email: z.email().max(254).transform(v => v.toLowerCase()),
    role: z.enum(['EMPLOYEE', 'MANAGER', 'HR']),
    department_id: z.number().int().positive().nullable(),
    manager_id: z.number().int().positive().nullable(),
};
const createEmployee = z.object({ ...employeeFields, temporary_password: passwordSchema }).strict();
const updateEmployee = z.object({ ...employeeFields, active: z.boolean() }).partial().strict()
    .refine(v => Object.keys(v).length > 0, 'Provide a field to update.');
function checkHierarchy(db, user, ownId) {
    if (user.department_id && !db.prepare('SELECT id FROM departments WHERE id=?').get(user.department_id)) {
        throw new HttpError(400, 'Department does not exist.');
    }
    if (user.manager_id) {
        const manager = db.prepare("SELECT id FROM employees WHERE id=? AND active=1 AND role IN ('MANAGER','HR')").get(user.manager_id);
        if (!manager)
            throw new HttpError(400, 'Select an active Manager or HR reporting manager.');
        const seen = new Set(ownId ? [ownId] : []);
        let next = user.manager_id;
        while (next !== null) {
            if (seen.has(next))
                throw new HttpError(400, 'Reporting hierarchy cannot contain a cycle.');
            seen.add(next);
            next = db.prepare('SELECT manager_id FROM employees WHERE id=?').get(next).manager_id;
        }
    }
}
export function createApp(db, config, development = false) {
    const app = express();
    const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: config.tls, path: '/' };
    const identity = (res) => res.locals.identity;
    function requireCurrentHr(res) {
        const who = identity(res);
        if (!db.prepare(`SELECT e.id FROM employees e JOIN sessions s ON s.employee_id=e.id
      WHERE e.id=? AND e.active=1 AND e.role='HR' AND e.must_change_password=0
      AND s.token_hash=? AND s.expires_at>?`).get(who.user.id, who.tokenHash, Date.now())) {
            throw new HttpError(403, 'HR access or session changed. Sign in again.');
        }
    }
    app.disable('x-powered-by');
    app.use(helmet({ strictTransportSecurity: config.tls ? undefined : false,
        contentSecurityPolicy: { directives: { 'upgrade-insecure-requests': config.tls ? [] : null } } }));
    app.use(express.json({ limit: '32kb' }));
    app.use(cookieParser());
    app.use('/api', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
    app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
    app.use('/api', (req, _res, next) => {
        const allowed = [config.origin];
        if (development)
            allowed.push('http://127.0.0.1:5173', 'http://localhost:5173');
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
            ((req.headers.origin && !allowed.includes(req.headers.origin)) || req.headers['sec-fetch-site'] === 'cross-site')) {
            return next(new HttpError(403, 'Request origin is not allowed.'));
        }
        next();
    });
    const loginLimit = rateLimit({ windowMs: 15 * 60000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false,
        message: { error: 'Too many login attempts. Try again in 15 minutes.' } });
    // A valid dummy hash ensures unknown accounts still perform Argon2 verification.
    const dummyHash = hashPassword('unused-account-verification-value');
    app.post('/api/auth/login', loginLimit, async (req, res) => {
        const input = z.object({ email: z.email().max(254), password: z.string().min(1).max(128) }).strict().parse(req.body);
        const account = db.prepare('SELECT * FROM employees WHERE email=?').get(input.email.toLowerCase());
        const valid = await verifyPassword(account?.password_hash ?? await dummyHash, input.password);
        if (!account?.active || !valid)
            throw new HttpError(401, 'Email or password is incorrect.');
        const result = db.transaction(() => {
            const current = db.prepare('SELECT active, password_hash FROM employees WHERE id=?').get(account.id);
            if (!current.active || current.password_hash !== account.password_hash)
                throw new HttpError(401, 'Account changed. Sign in again.');
            if (req.cookies.session)
                db.prepare('DELETE FROM sessions WHERE token_hash=?').run(tokenHash(req.cookies.session));
            const session = newSession(db, account.id, config.sessionHours);
            audit(db, account.id, 'LOGIN', 'employees', account.id);
            return session;
        })();
        res.cookie('session', result.token, { ...cookieOptions, maxAge: config.sessionHours * 3600000 });
        res.json({ csrf: result.csrf });
    });
    app.use('/api', (req, res, next) => {
        const token = typeof req.cookies.session === 'string' ? tokenHash(req.cookies.session) : '';
        const session = db.prepare('SELECT employee_id, csrf_token FROM sessions WHERE token_hash=? AND expires_at>?').get(token, Date.now());
        const user = session && db.prepare(`SELECT ${publicColumns} FROM employees e WHERE e.id=? AND e.active=1`).get(session.employee_id);
        if (!session || !user)
            return next(new HttpError(401, 'Please sign in.'));
        res.locals.identity = { user, tokenHash: token, csrf: session.csrf_token };
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
            const provided = req.headers['x-csrf-token'];
            if (typeof provided !== 'string' || Buffer.byteLength(provided) !== Buffer.byteLength(session.csrf_token) ||
                !timingSafeEqual(Buffer.from(provided), Buffer.from(session.csrf_token))) {
                return next(new HttpError(403, 'Security token is missing or expired. Reload the page.'));
            }
        }
        if (user.must_change_password && !['/auth/me', '/auth/password', '/auth/logout'].includes(req.path)) {
            return next(new HttpError(403, 'Change your temporary password before continuing.'));
        }
        next();
    });
    app.get('/api/auth/me', (_req, res) => {
        const { user, csrf } = identity(res);
        res.json({ user, csrf, timezone: config.timezone });
    });
    app.post('/api/auth/logout', (_req, res) => {
        db.prepare('DELETE FROM sessions WHERE token_hash=?').run(identity(res).tokenHash);
        res.clearCookie('session', cookieOptions).json({ ok: true });
    });
    app.post('/api/auth/password', async (req, res) => {
        const input = z.object({ current_password: z.string().min(1).max(128), new_password: passwordSchema }).strict().parse(req.body);
        if (input.current_password === input.new_password)
            throw new HttpError(400, 'Choose a different password.');
        const { user } = identity(res);
        const old = db.prepare('SELECT password_hash FROM employees WHERE id=?').get(user.id);
        if (!await verifyPassword(old.password_hash, input.current_password))
            throw new HttpError(400, 'Current password is incorrect.');
        const hash = await hashPassword(input.new_password);
        const session = db.transaction(() => {
            const result = db.prepare('UPDATE employees SET password_hash=?, must_change_password=0 WHERE id=? AND password_hash=? AND active=1').run(hash, user.id, old.password_hash);
            if (!result.changes)
                throw new HttpError(409, 'Account changed. Sign in again.');
            db.prepare('DELETE FROM sessions WHERE employee_id=?').run(user.id);
            audit(db, user.id, 'PASSWORD_CHANGED', 'employees', user.id);
            return newSession(db, user.id, config.sessionHours);
        })();
        res.cookie('session', session.token, { ...cookieOptions, maxAge: config.sessionHours * 3600000 }).json({ csrf: session.csrf });
    });
    app.get('/api/employees', (_req, res) => {
        const { user } = identity(res);
        const clause = user.role === 'HR' ? '' : user.role === 'MANAGER' ? 'WHERE e.id=@id OR e.manager_id=@id' : 'WHERE e.id=@id';
        const query = db.prepare(`SELECT ${publicColumns}, d.name department_name, m.name manager_name FROM employees e
      LEFT JOIN departments d ON d.id=e.department_id LEFT JOIN employees m ON m.id=e.manager_id ${clause} ORDER BY e.name`);
        res.json(user.role === 'HR' ? query.all() : query.all({ id: user.id }));
    });
    app.get('/api/departments', (_req, res) => res.json(db.prepare('SELECT id, name FROM departments ORDER BY name').all()));
    app.get('/api/notifications', (_req, res) => res.json(db.prepare('SELECT * FROM notifications WHERE employee_id=? ORDER BY id DESC LIMIT 100').all(identity(res).user.id)));
    app.post('/api/notifications/:id/read', (req, res) => {
        const result = db.prepare("UPDATE notifications SET read_at=COALESCE(read_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE id=? AND employee_id=?").run(idSchema.parse(req.params.id), identity(res).user.id);
        if (!result.changes)
            throw new HttpError(404, 'Notification not found.');
        res.json({ ok: true });
    });
    app.use('/api/admin', (_req, res, next) => identity(res).user.role === 'HR' ? next() : next(new HttpError(403, 'HR access is required.')));
    app.post('/api/admin/departments', (req, res) => {
        const input = z.object({ name: z.string().trim().min(1).max(100) }).strict().parse(req.body);
        const id = db.transaction(() => {
            const id = Number(db.prepare('INSERT INTO departments(name) VALUES (?)').run(input.name).lastInsertRowid);
            audit(db, identity(res).user.id, 'DEPARTMENT_CREATED', 'departments', id, input);
            return id;
        })();
        res.status(201).json({ id, ...input });
    });
    app.post('/api/admin/employees', async (req, res) => {
        const { temporary_password, ...input } = createEmployee.parse(req.body);
        const hash = await hashPassword(temporary_password);
        const id = db.transaction(() => {
            // Recheck the actor after asynchronous hashing.
            requireCurrentHr(res);
            checkHierarchy(db, input);
            const id = Number(db.prepare(`INSERT INTO employees(code,name,email,role,department_id,manager_id,password_hash)
        VALUES (@code,@name,@email,@role,@department_id,@manager_id,@hash)`).run({ ...input, hash }).lastInsertRowid);
            db.prepare('INSERT INTO notifications(employee_id,message) VALUES (?,?)').run(id, 'Welcome. Your account is ready.');
            audit(db, identity(res).user.id, 'EMPLOYEE_CREATED', 'employees', id, input);
            return id;
        })();
        res.status(201).json({ id });
    });
    app.patch('/api/admin/employees/:id', (req, res) => {
        const id = idSchema.parse(req.params.id);
        const input = updateEmployee.parse(req.body);
        db.transaction(() => {
            const old = db.prepare(`SELECT ${publicColumns} FROM employees e WHERE id=?`).get(id);
            if (!old)
                throw new HttpError(404, 'Employee not found.');
            const next = { ...old, ...input, active: input.active === undefined ? old.active : Number(input.active) };
            if (old.role === 'HR' && old.active && (next.role !== 'HR' || !next.active)) {
                const count = db.prepare("SELECT COUNT(*) count FROM employees WHERE active=1 AND role='HR'").get();
                if (count.count <= 1)
                    throw new HttpError(409, 'Keep at least one active HR account.');
            }
            if ((!next.active || next.role === 'EMPLOYEE') && db.prepare('SELECT id FROM employees WHERE manager_id=? AND active=1').get(id)) {
                throw new HttpError(409, 'Reassign active direct reports before deactivating or changing this manager to Employee.');
            }
            checkHierarchy(db, next, id);
            db.prepare(`UPDATE employees SET code=@code,name=@name,email=@email,role=@role,
        department_id=@department_id,manager_id=@manager_id,active=@active WHERE id=@id`).run(next);
            if (!next.active || next.role !== old.role)
                db.prepare('DELETE FROM sessions WHERE employee_id=?').run(id);
            audit(db, identity(res).user.id, 'EMPLOYEE_UPDATED', 'employees', id, input);
        })();
        res.json({ ok: true });
    });
    app.post('/api/admin/employees/:id/reset-password', async (req, res) => {
        const id = idSchema.parse(req.params.id);
        const { temporary_password } = z.object({ temporary_password: passwordSchema }).strict().parse(req.body);
        const hash = await hashPassword(temporary_password);
        db.transaction(() => {
            requireCurrentHr(res);
            if (!db.prepare('UPDATE employees SET password_hash=?,must_change_password=1 WHERE id=?').run(hash, id).changes)
                throw new HttpError(404, 'Employee not found.');
            db.prepare('DELETE FROM sessions WHERE employee_id=?').run(id);
            audit(db, identity(res).user.id, 'PASSWORD_RESET', 'employees', id);
        })();
        res.json({ ok: true });
    });
    app.get('/api/admin/audit', (_req, res) => res.json(db.prepare(`SELECT a.*, e.name actor_name FROM audit_logs a
    LEFT JOIN employees e ON e.id=a.actor_id ORDER BY a.id DESC LIMIT 200`).all()));
    app.use('/api', (_req, _res, next) => next(new HttpError(404, 'API endpoint not found.')));
    const client = path.resolve('dist/client');
    app.use(express.static(client));
    app.get('/{*path}', (_req, res, next) => res.sendFile(path.join(client, 'index.html'), err => { if (err)
        next(err); }));
    app.use((err, _req, res, _next) => {
        if (err instanceof HttpError) {
            res.status(err.status).json({ error: err.message });
            return;
        }
        if (err instanceof ZodError) {
            res.status(400).json({ error: err.issues.map(i => `${i.path.join('.') || 'Input'}: ${i.message}`).join('; ') });
            return;
        }
        const error = err;
        if (error.code?.startsWith('SQLITE_CONSTRAINT')) {
            res.status(409).json({ error: 'This record conflicts with existing data. Check unique email, employee code, or department name.' });
            return;
        }
        if (error.status === 400 || error.status === 413) {
            res.status(error.status).json({ error: 'Invalid or oversized JSON request.' });
            return;
        }
        console.error(err);
        res.status(500).json({ error: 'An unexpected error occurred.' });
    });
    return app;
}
