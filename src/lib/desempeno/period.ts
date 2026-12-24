// The period Cumplimiento and Desempeño look at: the whole cycle, one of its weeks, or one day. Pure, tested.
// Today and the days to come can be chosen too: each screen says what it has of them.
import { addDays, daysBetween, mondayOf } from '../time';

export interface Range { from: string; to: string }
export interface Cycle { start: string; weeks: number }
/** by 'ciclo': one week, null = all of it. by 'fecha': today, yesterday, or the day tapped in the calendar. */
export interface Period { by: 'ciclo' | 'fecha'; week: number | null; dates: 'hoy' | 'ayer' | 'cal'; cal: string | null }
export interface Choice { kind: 'ciclo' | 'semana' | 'dia'; range: Range }

export const weekRange = (c: Cycle, week: number): Range => ({ from: addDays(c.start, (week - 1) * 7), to: addDays(c.start, week * 7 - 1) });

/** The week of the cycle a day falls in; before or after the cycle, its first or last one. */
export const weekAt = (c: Cycle, ymd: string) => Math.min(c.weeks, Math.max(1, Math.floor(daysBetween(c.start, ymd) / 7) + 1));

/** What every screen opens on: the current week; without a cycle, today. */
export const firstPeriod = (cycle: Cycle | null, today: string): Period => ({ by: cycle ? 'ciclo' : 'fecha', week: cycle ? weekAt(cycle, today) : null, dates: 'hoy', cal: null });

export function periodChoice(p: Period, cycle: Cycle | null, today: string): Choice {
  if (p.by === 'ciclo' && cycle) {
    return p.week === null ? { kind: 'ciclo', range: { from: cycle.start, to: weekRange(cycle, cycle.weeks).to } } : { kind: 'semana', range: weekRange(cycle, p.week) };
  }
  const day = p.dates === 'cal' && p.cal ? p.cal : p.dates === 'ayer' ? addDays(today, -1) : today;
  return { kind: 'dia', range: { from: day, to: day } };
}

/** The weeks (Monday to Sunday) that cover the month of `ymd`. */
export function monthGrid(ymd: string): string[] {
  const first = `${ymd.slice(0, 7)}-01`;
  const out: string[] = [];
  for (let d = mondayOf(first); d.slice(0, 7) <= ymd.slice(0, 7) || out.length % 7; d = addDays(d, 1)) out.push(d);
  return out;
}
