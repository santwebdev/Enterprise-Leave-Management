import { StrictMode, useCallback, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { Workspace } from './workflows/Workspace';
import type { Employee, Department } from './types';

type Notice = { id: number; message: string; created_at: string; read_at: string | null };
type Audit = { id: number; action: string; actor_name: string | null; created_at: string; entity: string; entity_id: number | null };
let csrf = '';
class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }
async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`/api${url}`, { method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new ApiError(response.status, result.error || 'Request failed.');
  return result as T;
}
const label = (role: Employee['role']) => ({ EMPLOYEE: 'Employee', MANAGER: 'Manager', HR: 'HR' })[role];

function App() {
  const [user, setUser] = useState<Employee | null>(null);
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState('Overview');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [editing, setEditing] = useState<Employee | 'new' | null>(null);
  const [resetting, setResetting] = useState<Employee | null>(null);
  const [workflowRefresh, setWorkflowRefresh] = useState(0);
  const refreshIdentity = useCallback(async () => {
    const result = await api<{ user: Employee; csrf: string; timezone: string }>('/auth/me');
    csrf = result.csrf; setUser(result.user); setTimezone(result.timezone);
    return result.user;
  }, []);
  useEffect(() => { refreshIdentity().catch(() => setUser(null)).finally(() => setLoading(false)); }, [refreshIdentity]);
  const refreshData = useCallback(async () => {
    const [people, teams, notifications] = await Promise.all([
      api<Employee[]>('/employees'), api<Department[]>('/departments'), api<Notice[]>('/notifications'),
    ]);
    setEmployees(people); setDepartments(teams); setNotices(notifications);
    if (user?.role === 'HR') setAudit(await api<Audit[]>('/admin/audit'));
    setWorkflowRefresh(value => value + 1);
  }, [user?.role]);
  useEffect(() => {
    if (user && !user.must_change_password) refreshData().catch(e => setError(e.message));
  }, [user, refreshData]);
  async function action(work: () => Promise<void>) {
    setBusy(true); setError(''); setMessage('');
    try { await work(); } catch (e) {
      if (e instanceof ApiError && e.status === 401) { csrf = ''; setUser(null); setEmployees([]); setNotices([]); setAudit([]); }
      setError(e instanceof Error ? e.message : 'Request failed.');
    }
    finally { setBusy(false); }
  }
  const date = (value: string) => new Intl.DateTimeFormat('en-IN', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
  function form(event: FormEvent<HTMLFormElement>) { event.preventDefault(); return new FormData(event.currentTarget); }
  const feedback = <>{error && <div className="notice error" role="alert">{error}</div>}{message && <div className="notice success" role="status">{message}</div>}</>;
  const passwordForm = <form onSubmit={e => {
    const data = form(e);
    void action(async () => {
      if (data.get('new_password') !== data.get('confirm')) throw new Error('New passwords must match.');
      const result = await api<{ csrf: string }>('/auth/password', 'POST', { current_password: data.get('current_password'), new_password: data.get('new_password') });
      csrf = result.csrf; await refreshIdentity(); setPage('Overview'); setMessage('Password changed. Other sessions were signed out.');
    });
  }}><label>Current password<input name="current_password" type="password" autoComplete="current-password" required maxLength={128} /></label>
    <label>New password<input name="new_password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></label>
    <label>Confirm new password<input name="confirm" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></label>
    <p className="muted">Use at least 12 characters. Your other sessions will be signed out.</p><button disabled={busy}>Change password</button></form>;
  if (loading) return <main className="auth"><p role="status">Loading your workspace…</p></main>;
  if (!user) return <main className="auth"><section className="auth-intro"><span className="brand-mark">L</span><p className="eyebrow">PEOPLE & WORK</p><h1>A little less admin.<br />More room for people.</h1><p>Your organization’s leave management workspace, running on your own computer.</p><div className="intro-foot">Local hosting · Private records · One workspace</div></section>
    <section className="auth-panel"><p className="eyebrow">WELCOME BACK</p><h2>Sign in to your workspace</h2><p className="muted">Use the account provided by your HR team.</p>{feedback}
      <form onSubmit={e => { const data = form(e); void action(async () => {
        const result = await api<{ csrf: string }>('/auth/login', 'POST', { email: data.get('email'), password: data.get('password') });
        csrf = result.csrf; await refreshIdentity(); setPage('Overview');
      }); }}><label>Work email<input name="email" type="email" autoComplete="username" placeholder="you@company.com" maxLength={254} required /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" maxLength={128} required /></label><button disabled={busy}>{busy ? 'Signing in…' : 'Sign in →'}</button></form>
      <p className="muted small">Need an account or a password reset? Contact your HR administrator.</p></section></main>;
  if (user.must_change_password) return <main className="password-gate"><span className="brand-mark">L</span><h1>Make this account yours</h1><p>Change your temporary password to continue, {user.name}.</p>{feedback}{passwordForm}<button className="text-button" disabled={busy} onClick={() => void action(async () => { await api('/auth/logout', 'POST'); csrf = ''; setUser(null); })}>Sign out</button></main>;
  const sections = ['Overview', 'Leave & WFH', ...(user.role !== 'EMPLOYEE' ? ['Approvals'] : []), 'Attendance', 'Schedule', 'Reports', user.role === 'EMPLOYEE' ? 'My profile' : 'People', 'Notifications', ...(user.role === 'HR' ? ['Policies', 'Departments', 'Audit log'] : []), 'Security'];
  const selected = editing && editing !== 'new' ? editing : null;
  return <div className="app-shell"><aside className="sidebar"><a className="brand" href="/" aria-label="Leave Management home"><span className="brand-mark">L</span><span>Leave<br /><strong>Management</strong></span></a><p className="nav-caption">WORKSPACE</p><nav>{sections.map((item, i) => <button key={item} className={page === item ? 'nav-item selected' : 'nav-item'} onClick={() => { setPage(item); setEditing(null); setResetting(null); setError(''); setMessage(''); }}><span aria-hidden="true">{['◫', '▦', '✓', '◷', '▤', '≡', '♙', '◉', '◇', '▥', '≡', '◇'][i]}</span>{item}{item === 'Notifications' && notices.some(n => !n.read_at) && <b className="count">{notices.filter(n => !n.read_at).length}</b>}</button>)}</nav><div className="sidebar-bottom"><span className="status-dot" /> Hosted on your computer<p>{timezone}</p></div></aside>
    <div className="workspace"><header className="topbar"><span>Workspace <span className="crumb">/ {page}</span></span><div className="account"><span className="avatar">{user.name.slice(0, 1).toUpperCase()}</span><span>{user.name}<small>{label(user.role)}</small></span><button className="text-button" disabled={busy} onClick={() => void action(async () => { await api('/auth/logout', 'POST'); csrf = ''; setUser(null); setEmployees([]); setNotices([]); setAudit([]); })}>Sign out</button></div></header>
      <main className="content"><div className="page-heading"><div><p className="eyebrow">YOUR WORKSPACE</p><h1>{page === 'Overview' ? `Hello, ${user.name.split(' ')[0]}` : page}</h1><p className="muted">{page === 'Overview' ? 'Your people and account information, in one place.' : page === 'People' ? 'Manage the people who make your organization.' : 'Keep your workspace up to date.'}</p></div><button className="secondary" disabled={busy} onClick={() => void action(async () => { await refreshIdentity(); await refreshData(); })}>↻ Refresh</button></div>{feedback}
      {page === 'Overview' && <><div className="stats"><article className="stat"><span>Your role</span><strong>{label(user.role)}</strong><small>Employee self-service included</small></article><article className="stat"><span>{user.role === 'HR' ? 'Active people' : user.role === 'MANAGER' ? 'Active direct reports' : 'Employee code'}</span><strong>{user.role === 'EMPLOYEE' ? user.code : employees.filter(e => e.active && (user.role === 'HR' || e.manager_id === user.id)).length}</strong><small>{user.role === 'MANAGER' ? 'In your reporting team' : 'In your workspace'}</small></article><article className="stat"><span>Unread notifications</span><strong>{notices.filter(n => !n.read_at).length}</strong><small>Updates for your account</small></article></div><div className="overview-grid"><section className="card"><div className="card-heading"><h2>Your profile</h2><span className="pill">Active</span></div><dl><dt>Work email</dt><dd>{user.email}</dd><dt>Employee code</dt><dd>{user.code}</dd><dt>Department</dt><dd>{departments.find(d => d.id === user.department_id)?.name ?? 'Unassigned'}</dd><dt>Reporting manager</dt><dd>{employees.find(e => e.id === user.id)?.manager_name ?? 'Unassigned'}</dd></dl></section><section className="card rollout"><p className="eyebrow">YOUR WORKDAY</p><h2>Plan your time. Keep your team in sync.</h2><p>Apply for leave or WFH, clock your workday, and review your schedule.</p><div className="actions"><button onClick={() => setPage('Leave & WFH')}>Apply for leave</button><button className="secondary" onClick={() => setPage('Attendance')}>Clock in / out</button></div></section></div></>}
      {(page === 'People' || page === 'My profile') && <section className="card"><div className="card-heading"><h2>{user.role === 'MANAGER' ? 'You and your direct team' : user.role === 'HR' ? 'Employee directory' : 'Your employee record'}</h2>{user.role === 'HR' && <button disabled={busy} onClick={() => { setEditing('new'); setResetting(null); }}>+ Add employee</button>}</div>
        {editing && user.role === 'HR' && <form key={selected?.id ?? 'new'} className="editor" onSubmit={e => { const data = form(e); void action(async () => {
          const payload = { code: data.get('code'), name: data.get('name'), email: data.get('email'), role: data.get('role'), department_id: data.get('department_id') ? Number(data.get('department_id')) : null, manager_id: data.get('manager_id') ? Number(data.get('manager_id')) : null };
          await api(selected ? `/admin/employees/${selected.id}` : '/admin/employees', selected ? 'PATCH' : 'POST', selected ? payload : { ...payload, temporary_password: data.get('temporary_password') });
          setEditing(null); await refreshIdentity(); await refreshData(); setMessage('Employee saved.');
        }); }}><h3>{selected ? 'Edit employee' : 'Create employee account'}</h3><div className="form-grid"><label>Full name<input name="name" defaultValue={selected?.name} maxLength={120} required /></label><label>Employee code<input name="code" defaultValue={selected?.code} maxLength={40} required /></label><label>Work email<input name="email" type="email" defaultValue={selected?.email} maxLength={254} required /></label><label>Role<select name="role" defaultValue={selected?.role ?? 'EMPLOYEE'}><option value="EMPLOYEE">Employee</option><option value="MANAGER">Manager</option><option value="HR">HR</option></select></label><label>Department<select name="department_id" defaultValue={selected?.department_id ?? ''}><option value="">Unassigned</option>{departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label><label>Reporting manager<select name="manager_id" defaultValue={selected?.manager_id ?? ''}><option value="">Unassigned</option>{employees.filter(e => e.active && e.role !== 'EMPLOYEE' && e.id !== selected?.id).map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>{!selected && <label>Temporary password<input name="temporary_password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></label>}</div><div className="actions"><button disabled={busy}>Save employee</button><button type="button" className="secondary" onClick={() => setEditing(null)}>Cancel</button></div></form>}
        {resetting && <form className="editor" onSubmit={e => { const data = form(e); void action(async () => { await api(`/admin/employees/${resetting.id}/reset-password`, 'POST', { temporary_password: data.get('temporary_password') }); const own = resetting.id === user.id; setResetting(null); if (own) { csrf = ''; setUser(null); } else { await refreshData(); setMessage('Password reset. Share the temporary password with the employee privately.'); } }); }}><h3>Reset password for {resetting.name}</h3><label>New temporary password<input name="temporary_password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></label><div className="actions"><button disabled={busy}>Reset password</button><button type="button" className="secondary" onClick={() => setResetting(null)}>Cancel</button></div></form>}
        <div className="table-wrap"><table><thead><tr><th>Employee</th><th>Department</th><th>Role</th><th>Reports to</th><th>Status</th>{user.role === 'HR' && <th>Actions</th>}</tr></thead><tbody>{employees.map(e => <tr key={e.id}><td><strong>{e.name}</strong><small>{e.code} · {e.email}</small></td><td>{e.department_name ?? 'Unassigned'}</td><td>{label(e.role)}</td><td>{e.manager_name ?? 'Unassigned'}</td><td><span className={`pill ${e.active ? '' : 'inactive'}`}>{e.active ? 'Active' : 'Inactive'}</span></td>{user.role === 'HR' && <td><div className="row-actions"><button disabled={busy} className="text-button" onClick={() => { setEditing(e); setResetting(null); }}>Edit</button><button disabled={busy} className="text-button" onClick={() => { setResetting(e); setEditing(null); }}>Reset password</button><button disabled={busy} className="text-button" onClick={() => void action(async () => { await api(`/admin/employees/${e.id}`, 'PATCH', { active: !e.active }); if (e.id === user.id) { csrf = ''; setUser(null); } else { await refreshData(); setMessage(e.active ? 'Employee deactivated. History preserved.' : 'Employee reactivated.'); } })}>{e.active ? 'Deactivate' : 'Reactivate'}</button></div></td>}</tr>)}</tbody></table></div></section>}
      {page === 'Departments' && user.role === 'HR' && <section className="card"><h2>Organization departments</h2><form className="inline-form" onSubmit={e => { const data = form(e); const element = e.currentTarget; void action(async () => { await api('/admin/departments', 'POST', { name: data.get('name') }); element.reset(); await refreshData(); setMessage('Department added.'); }); }}><label>Department name<input name="name" placeholder="e.g. Operations" maxLength={100} required /></label><button disabled={busy}>Add department</button></form>{departments.length ? departments.map(d => <div className="list-row" key={d.id}><strong>{d.name}</strong><span className="muted">{employees.filter(e => e.department_id === d.id && e.active).length} active employees</span></div>) : <p className="empty">Add your first department to get started.</p>}</section>}
      {page === 'Notifications' && <section className="card"><h2>Your notifications</h2>{notices.length ? notices.map(n => <article className="list-row" key={n.id}><div><strong>{n.message}</strong><small>{date(n.created_at)}</small></div>{!n.read_at ? <button disabled={busy} className="secondary" onClick={() => void action(async () => { await api(`/notifications/${n.id}/read`, 'POST'); await refreshData(); })}>Mark read</button> : <span className="muted">Read</span>}</article>) : <p className="empty">You’re all caught up. Account updates will appear here.</p>}</section>}
      {page === 'Audit log' && user.role === 'HR' && <section className="card"><h2>Recent activity</h2><p className="muted">The latest 200 recorded changes and sign-ins.</p><div className="table-wrap"><table><thead><tr><th>Time</th><th>Action</th><th>Actor</th><th>Record</th></tr></thead><tbody>{audit.map(a => <tr key={a.id}><td>{date(a.created_at)}</td><td>{a.action.toLowerCase().replaceAll('_', ' ')}</td><td>{a.actor_name ?? 'System'}</td><td>{a.entity} {a.entity_id ?? ''}</td></tr>)}</tbody></table></div></section>}
      {page === 'Security' && <section className="card narrow"><h2>Change your password</h2>{passwordForm}</section>}
      {['Leave & WFH', 'Approvals', 'Attendance', 'Schedule', 'Policies', 'Reports'].includes(page) && <Workspace page={page} user={user} employees={employees} departments={departments} timezone={timezone} api={api} busy={busy} refreshToken={workflowRefresh} run={action} afterChange={refreshData} navigate={setPage} />}
      <footer>Leave Management <span>Local workspace · v1.0</span></footer></main></div></div>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
