import { useState } from 'react';
import { PersonSelect, ResourceMessage, query, readForm, types, typeNames, useResource, useWorkspace, type LeaveType } from './Workspace';

interface Balance { type: LeaveType; year: number; allocation: number; adjustments: number; approved: number; pending: number; available: number; configured: boolean }
interface Request {
  id: number; employee_id: number; employee_name: string; type: LeaveType; start_date: string; end_date: string;
  portion: string; reason: string; status: string; created_at: string; approval_due_at: string;
  decision_comment: string | null; cancellation_reason: string | null; can_decide: boolean;
  days: { date: string; units: number }[];
}
interface Adjustment { id: number; type: LeaveType; year: number; days: number; reason: string; actor_name: string; created_at: string }
export function LeaveView({ approvals }: { approvals: boolean }) {
  const { api, user, config, busy, mutate, revision, timezone } = useWorkspace();
  const [year, setYear] = useState(config.today.slice(0, 4));
  const [person, setPerson] = useState(String(user.id));
  const [showAll, setShowAll] = useState(false);
  const [applicationType, setApplicationType] = useState<LeaveType>('ANNUAL');
  const [operation, setOperation] = useState<{ request: Request; kind: 'APPROVE' | 'REJECT' | 'CANCEL' | 'CORRECT' } | null>(null);
  const balances = useResource<Balance[]>(api, query('/leave/balances', { year, employee_id: approvals ? person : user.id }), revision);
  const requests = useResource<Request[]>(api, query('/leave/requests', { employee_id: approvals ? undefined : user.id }), revision);
  const adjustments = useResource<Adjustment[]>(api, query('/leave/adjustments', { employee_id: approvals ? person : user.id }), revision);
  const visible = (requests.data ?? []).filter(r => !approvals || showAll || r.can_decide);
  function timestamp(value: string) { return new Date(value).toLocaleString('en-IN', { timeZone: timezone }); }
  return <>
    <section className="card"><div className="card-heading"><h2>{approvals ? 'Review balances' : 'Your leave balances'}</h2><div className="filters">{approvals && <PersonSelect value={person} onChange={setPerson} />}<label>Year<input type="number" min="2000" max="2100" value={year} onChange={e => setYear(e.target.value)} /></label></div></div>
      <ResourceMessage {...balances} />{balances.data && <><div className="balance-grid">{balances.data.map(b => <article className="balance" key={b.type}><span>{typeNames[b.type]}</span><strong>{b.available}<small>days available</small></strong><p>{b.allocation} allocated · {b.adjustments >= 0 ? '+' : ''}{b.adjustments} adjusted</p><p>{b.approved} approved · {b.pending} reserved</p></article>)}</div>{balances.data.some(b => !b.configured) && <p className="notice error">HR must save the company or department policy before requests can be submitted.</p>}<p className="muted small">Pending requests reserve days. Approved cancellation requests keep their charge until cancellation is approved. Existing annual allocations are changed through HR balance adjustments.</p></>}
    </section>
    {!approvals && <section className="card"><h2>Apply for leave or work from home</h2><form onSubmit={e => {
      const data = readForm(e); const element = e.currentTarget;
      mutate(async () => { await api('/leave/requests', 'POST', { type: applicationType, start_date: data.get('start_date'), end_date: data.get('end_date'), portion: data.get('portion'), reason: data.get('reason') }); element.reset(); });
    }}><div className="form-grid"><label>Request type<select value={applicationType} onChange={e => setApplicationType(e.target.value as LeaveType)}>{types.map(type => <option key={type} value={type}>{typeNames[type]}</option>)}</select></label><label>Duration<select name="portion"><option value="FULL">Full day(s)</option><option value="AM">Half day — morning</option><option value="PM">Half day — afternoon</option></select></label><label>Start date<input name="start_date" type="date" min={config.today} defaultValue={config.today} required /></label><label>End date<input name="end_date" type="date" min={config.today} defaultValue={config.today} required /></label></div><label>Reason<textarea name="reason" maxLength={1000} required rows={2} /></label><p className="muted small">Half-day requests cover one date. Holidays and nonworking weekdays are excluded. WFH always requires manual approval; other valid leave is automatically approved after more than 168 hours.</p><button disabled={busy || balances.data?.some(b => !b.configured)}>Submit request</button></form></section>}
    <section className="card"><div className="card-heading"><h2>{approvals ? 'Team requests and decisions' : 'Your request history'}</h2>{approvals && <label className="check-label"><input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} />Show all permitted history</label>}</div><ResourceMessage {...requests} />
      {operation && <form className="editor" key={`${operation.kind}-${operation.request.id}`} onSubmit={e => {
        const data = readForm(e), item = operation;
        mutate(async () => {
          const comment = String(data.get('comment') ?? '');
          if (item.kind === 'APPROVE' || item.kind === 'REJECT') await api(`/leave/requests/${item.request.id}/decision`, 'POST', { decision: item.kind, comment });
          else await api(item.kind === 'CORRECT' ? `/admin/requests/${item.request.id}/correct` : `/leave/requests/${item.request.id}/cancel`, 'POST', { reason: comment });
          setOperation(null);
        });
      }}><h3>{operation.kind === 'CORRECT' ? 'HR correction: cancel the whole request' : operation.kind.toLowerCase()} request #{operation.request.id}</h3><p>{operation.request.employee_name}: {operation.request.start_date} to {operation.request.end_date}</p><label>Comment / reason<textarea name="comment" rows={2} maxLength={1000} required={operation.kind !== 'APPROVE'} /></label><div className="actions"><button disabled={busy}>Confirm {operation.kind.toLowerCase()}</button><button type="button" className="secondary" onClick={() => setOperation(null)}>Close</button></div></form>}
      {!requests.loading && !visible.length && <p className="empty">{approvals ? 'No requests need your decision.' : 'Your submitted requests will appear here.'}</p>}
      {!!visible.length && <div className="table-wrap"><table><thead><tr><th>Request</th><th>Dates / days</th><th>Status</th><th>Reason / decision</th><th>Actions</th></tr></thead><tbody>{visible.map(r => <tr key={r.id}><td><strong>#{r.id} · {typeNames[r.type]}</strong><small>{r.employee_name}</small><small>Submitted {timestamp(r.created_at)}</small></td><td>{r.start_date} → {r.end_date}<small>{r.days.reduce((sum, d) => sum + d.units, 0)} charged days · {r.portion}</small><details><summary>Charged dates</summary>{r.days.map(d => <small key={d.date}>{d.date}: {d.units} day</small>)}</details></td><td><span className={`pill status-${r.status.toLowerCase()}`}>{r.status.replaceAll('_', ' ')}</span>{r.status === 'PENDING' && <small>{r.type === 'WFH' ? 'Manual approval required' : `Auto-approval after ${timestamp(r.approval_due_at)}`}</small>}</td><td className="reason-cell">{r.reason}{r.decision_comment && <small>Decision: {r.decision_comment}</small>}{r.cancellation_reason && <small>Cancellation: {r.cancellation_reason}</small>}</td><td><div className="row-actions">{r.can_decide && <><button className="text-button" disabled={busy} onClick={() => setOperation({ request: r, kind: 'APPROVE' })}>{r.status === 'CANCEL_PENDING' ? 'Approve cancellation' : 'Approve'}</button><button className="text-button" disabled={busy} onClick={() => setOperation({ request: r, kind: 'REJECT' })}>{r.status === 'CANCEL_PENDING' ? 'Keep leave' : 'Reject'}</button></>}{r.employee_id === user.id && ['PENDING', 'APPROVED'].includes(r.status) && (r.status === 'PENDING' || r.start_date > config.today) && <button className="text-button" disabled={busy} onClick={() => setOperation({ request: r, kind: 'CANCEL' })}>Cancel request</button>}{user.role === 'HR' && r.employee_id !== user.id && ['APPROVED', 'CANCEL_PENDING'].includes(r.status) && <button className="text-button" disabled={busy} onClick={() => setOperation({ request: r, kind: 'CORRECT' })}>HR correction</button>}</div></td></tr>)}</tbody></table></div>}
    </section>
    {!!adjustments.data?.length && <section className="card"><h2>Balance adjustment history</h2>{adjustments.data.map(a => <div className="list-row" key={a.id}><div><strong>{typeNames[a.type]} · {a.year} · {a.days > 0 ? '+' : ''}{a.days} days</strong><small>{a.reason}</small></div><small>{a.actor_name} · {timestamp(a.created_at)}</small></div>)}</section>}
  </>;
}
