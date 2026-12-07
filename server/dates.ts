import { z } from 'zod';
import { HttpError } from './errors.js';

export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value && value >= '2000-01-01' && value <= '2100-12-31';
}, 'Use a valid date between 2000 and 2100.');
export const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export function dateInZone(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = (name: string) => parts.find(p => p.type === name)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
export function addDays(date: string, count: number) {
  return new Date(Date.parse(date + 'T00:00:00Z') + count * 86400000).toISOString().slice(0, 10);
}
export function datesBetween(start: string, end: string) {
  if (start > end || Date.parse(end) - Date.parse(start) > 366 * 86400000) throw new HttpError(400, 'Choose an ordered date range of at most 367 days.');
  const dates: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) dates.push(d);
  return dates;
}
export function weekday(date: string) { return new Date(date + 'T00:00:00Z').getUTCDay(); }

// Resolve a wall-clock time without using the host operating system's timezone.
export function localInstant(date: string, time: string, timezone: string) {
  const desired = Date.parse(`${date}T${time}:00Z`);
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  function wall(ms: number) {
    const parts = format.formatToParts(new Date(ms));
    const p = (name: string) => parts.find(v => v.type === name)!.value;
    return Date.parse(`${p('year')}-${p('month')}-${p('day')}T${p('hour')}:${p('minute')}:${p('second')}Z`);
  }
  let guess = desired;
  for (let i = 0; i < 5; i++) {
    const difference = desired - wall(guess);
    if (difference === 0) return new Date(guess).toISOString();
    guess += difference;
  }
  throw new HttpError(400, 'This local shift time does not exist because of a timezone clock change.');
}
