import { useState } from 'react';
import { hours, PersonSelect, query, ResourceMessage, useResource, useWorkspace } from './Workspace';

interface Day { date: string; working_day: boolean; minutes: number; location: string; home_status: string; leave_days: number; wfh_days: number; missing: boolean; open: boolean }
interface Report { employee_id: number; code: string; name: string; month: string; working_days: number; attended_days: number; minutes: number; approved_leave_days: number; approved_wfh_days: number; missing_days: number; open_sessions: number; days: Day[] }
export function ReportsView() {
  const { api, user, revision, config } = useWorkspace();
  const [month, setMonth] = useState(config.today.slice(0, 7));
  const [employee, setEmployee] = useState(user.role === 'EMPLOYEE' ? String(user.id) : '');
  const [detail, setDetail] = useState<number | null>(null);
  const params = { month, employee_id: employee };
  const report = useResource<{ month: string; rows: Report[] }>(api, query('/reports/monthly', params), revision);
  const selected = report.data?.rows.find(r => r.employee_id === detail);
  return <><section className="card"><div className="card-heading"><h2>Monthly attendance and leave</h2><a className="button-link" href={'/api' + query('/reports/monthly.csv', params)}>Download CSV</a></div><div className="filters"><label>Month<input type="month" value={month} onChange={e => { if (e.target.value) setMonth(e.target.value); }} /></label>{user.role !== 'EMPLOYEE' && <PersonSelect value={employee} onChange={setEmployee} all />}</div><p className="muted small">Worked time comes from clock events; running sessions are included as of refresh. WFH is shown separately as approved working days and still requires attendance. Use a name to inspect daily records.</p><ResourceMessage {...report} />
    <div className="table-wrap"><table><thead><tr><th>Employee</th><th>Working days</th><th>Attended days</th><th>Worked time</th><th>Leave days</th><th>WFH days</th><th>Missing</th><th>Open sessions</th></tr></thead><tbody>{report.data?.rows.map(row => <tr key={row.employee_id}><td><button className="text-button" onClick={() => setDetail(row.employee_id)}>{row.name}</button><small>{row.code}</small></td><td>{row.working_days}</td><td>{row.attended_days}</td><td>{hours(row.minutes)}</td><td>{row.approved_leave_days}</td><td>{row.approved_wfh_days}</td><td>{row.missing_days}</td><td>{row.open_sessions}</td></tr>)}</tbody></table></div></section>
    {selected && <section className="card"><h2>Daily records · {selected.name} · {month}</h2><div className="table-wrap"><table><thead><tr><th>Date</th><th>Working day</th><th>Worked time</th><th>Location</th><th>Leave</th><th>WFH</th><th>Exceptions</th></tr></thead><tbody>{selected.days.map(day => <tr key={day.date}><td>{day.date}</td><td>{day.working_day ? 'Yes' : 'No'}</td><td>{hours(day.minutes)}</td><td>{day.location || '—'}<small>{day.home_status.replaceAll('_', ' ')}</small></td><td>{day.leave_days}</td><td>{day.wfh_days}</td><td>{[day.missing ? 'Missing attendance' : '', day.open ? 'Clock session open' : ''].filter(Boolean).join(' · ') || '—'}</td></tr>)}</tbody></table></div></section>}
  </>;
}
