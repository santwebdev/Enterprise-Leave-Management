import { createContext, useContext, useEffect, useState, type FormEvent } from 'react';
import type { Department, Employee } from '../types';
import { LeaveView } from './LeaveView';
import { AttendanceView } from './AttendanceView';
import { ScheduleView } from './ScheduleView';
import { PolicyView } from './PolicyView';
import { ReportsView } from './ReportsView';

export type Api = <T>(url: string, method?: string, body?: unknown) => Promise<T>;
export const types = ['ANNUAL', 'SICK', 'CASUAL', 'WFH'] as const;
export const typeNames = { ANNUAL: 'Annual leave', SICK: 'Sick leave', CASUAL: 'Casual leave', WFH: 'Work from home' };
export type LeaveType = typeof types[number];
export interface Configuration {
  today: string; effective_policy_id: number;
  policies: { id: number; department_id: number | null; calendar_id: number; weekdays: number[]; configured: number; allowances: Record<LeaveType, number> }[];
  calendars: { id: number; name: string }[];
  holidays: { id: number; calendar_id: number; date: string; name: string }[];
  templates: { id: number; name: string; start_time: string; end_time: string }[];
}
interface Props {
  page: string; user: Employee; employees: Employee[]; departments: Department[]; timezone: string;
  api: Api; busy: boolean; refreshToken: number; run: (work: () => Promise<void>) => Promise<void>;
  afterChange: () => Promise<void>; navigate: (page: string) => void;
}
interface Context extends Props { revision: string; config: Configuration; mutate: (work: () => Promise<unknown>) => void }
const WorkspaceContext = createContext<Context | null>(null);
export const useWorkspace = () => useContext(WorkspaceContext)!;

export function useResource<T>(api: Api, url: string, revision: string) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError('');
    api<T>(url).then(value => { if (!cancelled) setData(value); })
      .catch(e => { if (!cancelled) { setError(e.message); setData(null); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [api, url, revision]);
  return { data, loading, error };
}
export function ResourceMessage({ loading, error }: { loading: boolean; error: string }) {
  return <>{loading && <p className="muted" role="status">Loading…</p>}{error && <p className="notice error" role="alert">{error}</p>}</>;
}
export function readForm(event: FormEvent<HTMLFormElement>) { event.preventDefault(); return new FormData(event.currentTarget); }
export function query(path: string, values: Record<string, string | number | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== '') params.set(key, String(value));
  return path + '?' + params.toString();
}
export function plusDays(date: string, days: number) { return new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10); }
export function hours(minutes: number) { return `${Math.floor(minutes / 60)}h ${Math.round(minutes % 60)}m`; }
export function PersonSelect({ value, onChange, all = false }: { value: string; onChange: (value: string) => void; all?: boolean }) {
  const { employees } = useWorkspace();
  return <label>Employee<select value={value} onChange={e => onChange(e.target.value)}>{all && <option value="">All permitted employees</option>}{employees.map(e => <option key={e.id} value={e.id}>{e.name}{e.active ? '' : ' (inactive)'}</option>)}</select></label>;
}
export function Workspace(props: Props) {
  const [localRevision, setRevision] = useState(0);
  const revision = `${props.refreshToken}:${localRevision}`;
  const configuration = useResource<Configuration>(props.api, '/configuration', revision);
  const mutate = (work: () => Promise<unknown>) => {
    void props.run(async () => { await work(); setRevision(r => r + 1); await props.afterChange(); });
  };
  return <><ResourceMessage {...configuration} />{configuration.data && <WorkspaceContext.Provider value={{ ...props, revision, config: configuration.data, mutate }}>
    {(props.page === 'Leave & WFH' || props.page === 'Approvals') && <LeaveView approvals={props.page === 'Approvals'} />}
    {props.page === 'Attendance' && <AttendanceView />}
    {props.page === 'Schedule' && <ScheduleView />}
    {props.page === 'Policies' && props.user.role === 'HR' && <PolicyView />}
    {props.page === 'Reports' && <ReportsView />}
  </WorkspaceContext.Provider>}</>;
}
