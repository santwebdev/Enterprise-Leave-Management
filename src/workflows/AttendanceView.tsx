import { useState } from 'react';
import { hours, PersonSelect, plusDays, query, ResourceMessage, useResource, useWorkspace } from './Workspace';

interface Event { id: number; clock_in: string; clock_out: string | null }
interface AttendanceData {
  rows: { id: number; date: string; location: string; home_status: string | null; minutes: number; open: boolean; events: Event[] }[];
  open: { clock_in: string; date: string; location: string } | null; missing: string[];
}
export function AttendanceView() {
  const { api, user, revision, busy, mutate, config, timezone, navigate } = useWorkspace();
  const [employee, setEmployee] = useState(String(user.id));
  const [anchor, setAnchor] = useState(config.today);
  const [period, setPeriod] = useState('week');
  const [location, setLocation] = useState('OFFICE');
  const start = period === 'month' ? anchor.slice(0, 7) + '-01' : anchor;
  const end = period === 'month' ? new Date(Date.UTC(Number(anchor.slice(0, 4)), Number(anchor.slice(5, 7)), 0)).toISOString().slice(0, 10) : plusDays(start, period === 'week' ? 6 : 0);
  const attendance = useResource<AttendanceData>(api, query('/attendance', { employee_id: employee, start, end }), revision);
  const own = Number(employee) === user.id;
  const time = (value: string) => new Date(value).toLocaleString('en-IN', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' });
  return <>
    <section className="card"><div className="card-heading"><h2>{own ? 'Your workday' : 'Team attendance'}</h2><span className="pill">{timezone}</span></div>
      <div className="filters">{user.role !== 'EMPLOYEE' && <PersonSelect value={employee} onChange={setEmployee} />}<label>Period<select value={period} onChange={e => setPeriod(e.target.value)}><option value="day">Daily</option><option value="week">Weekly (7 days)</option><option value="month">Monthly</option></select></label><label>{period === 'month' ? 'Date in month' : 'Starting date'}<input type="date" value={anchor} required onChange={e => { if (e.target.value) setAnchor(e.target.value); }} /></label></div>
      {own && <div className="clock-panel"><div><h3>{attendance.data?.open ? 'You are clocked in' : 'Ready for your workday?'}</h3><p className="muted">{attendance.data?.open ? `${attendance.data.open.location} · ${time(attendance.data.open.clock_in)} · work date ${attendance.data.open.date}` : 'Clock events are recorded using the server’s current time.'}</p></div><div className="clock-actions"><label>Work location<select value={location} disabled={!!attendance.data?.open} onChange={e => setLocation(e.target.value)}><option value="OFFICE">Office</option><option value="HOME">Home (WFH approval required)</option></select></label><button disabled={busy || attendance.loading || !!attendance.error} onClick={() => mutate(() => api(attendance.data?.open ? '/attendance/clock-out' : '/attendance/clock-in', 'POST', attendance.data?.open ? undefined : { location }))}>{attendance.data?.open ? 'Clock out' : 'Clock in'}</button></div></div>}
      {own && <p className="muted small">For Home, first submit a <button className="text-button" onClick={() => navigate('Leave & WFH')}>WFH request</button> for the work date. You may clock in while it is pending; Home becomes approved only after a manager’s decision. Overnight shifts use their starting date.</p>}
    </section>
    <section className="card"><div className="card-heading"><h2>Timesheet · {start} to {end}</h2><strong>{hours((attendance.data?.rows ?? []).reduce((sum, row) => sum + row.minutes, 0))}</strong></div><ResourceMessage {...attendance} />
      {attendance.data && <><div className="table-wrap"><table><thead><tr><th>Work date</th><th>Location</th><th>Sessions</th><th>Worked time</th></tr></thead><tbody>{attendance.data.rows.map(row => <tr key={row.id}><td>{row.date}{row.open && <small>Clock session open</small>}</td><td>{row.location}<small>{row.home_status?.replaceAll('_', ' ')}</small></td><td>{row.events.map(event => <small key={event.id}>{time(event.clock_in)} → {event.clock_out ? time(event.clock_out) : 'Still clocked in'}</small>)}</td><td><strong>{hours(row.minutes)}</strong>{row.open && <small>Includes running session</small>}</td></tr>)}</tbody></table></div>{!attendance.data.rows.length && <p className="empty">No clock events in this period.</p>}<h3 className="section-label">Missing attendance</h3><p className="muted small">Checks exclude holidays, nonworking weekdays and approved full-day leave. Approved WFH still requires clocking. Assigned shifts are checked one hour after they end.</p>{attendance.data.missing.length ? <div className="date-chips">{attendance.data.missing.map(date => <span className="pill status-rejected" key={date}>{date}</span>)}</div> : <p className="muted">No missing attendance in this period.</p>}</>}
    </section>
  </>;
}
