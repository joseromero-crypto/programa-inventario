// The dates Desempeño looks at: weeks of the cycle, or plain dates. Pure, tested. Always past days: today's file arrives tomorrow.
// Cumplimiento uses the same filter with one week or one day at a time, and also today and the days to come (periodChoice).
import { addDays, daysBetween, mondayOf } from '../time';

export const MAX_DAYS = 70; // the database's limit per question

export interface Range { from: string; to: string }
export interface Cycle { start: string; weeks: number }
/** by 'ciclo': the weeks chosen, none = all of it. by 'fecha': yesterday, the last 7 days, or the dates tapped in the calendar ('hoy' only in Cumplimiento). */
export interface Period { by: 'ciclo' | 'fecha'; weeks: number[]; dates: 'hoy' | 'ayer' | '7d' | 'cal'; cal: Range | null }

export const weekRange = (c: Cycle, week: number): Range => ({ from: addDays(c.start, (week - 1) * 7), to: addDays(c.start, week * 7 - 1) });
export const weekStarted = (c: Cycle, week: number, today: string) => weekRange(c, week).from < today;

/** The stretches of days to look at, in order; weeks in a row are one. Empty = nothing chosen or nothing has passed yet. */
export function periodRanges(p: Period, cycle: Cycle | null, today: string): Range[] {
  const yesterday = addDays(today, -1);
  let out: Range[];
  if (p.by === 'ciclo') {
    if (!cycle) return [];
    out = [];
    for (const w of p.weeks.length ? [...p.weeks].sort((a, b) => a - b) : Array.from({ length: cycle.weeks }, (_, i) => i + 1)) {
      const r = weekRange(cycle, w);
      const last = out[out.length - 1];
      if (last && addDays(last.to, 1) === r.from) last.to = r.to;
      else out.push(r);
    }
  } else if (p.dates === 'cal') out = p.cal ? [p.cal] : [];
  else if (p.dates === 'hoy') out = [];
  else out = [{ from: p.dates === 'ayer' ? yesterday : addDays(today, -7), to: yesterday }];
  return out.filter((r) => r.from <= yesterday).map((r) => ({ from: r.from, to: r.to < yesterday ? r.to : yesterday }));
}

/** What Cumplimiento shows: the whole cycle, one week or one day. */
export type Choice = { kind: 'ciclo' } | { kind: 'semana' | 'dia'; range: Range };
export function periodChoice(p: Period, cycle: Cycle | null, today: string): Choice {
  if (p.by === 'ciclo' && cycle) return p.weeks.length ? { kind: 'semana', range: weekRange(cycle, p.weeks[0]!) } : { kind: 'ciclo' };
  const day = p.dates === 'cal' && p.cal ? p.cal.from : p.dates === 'ayer' ? addDays(today, -1) : today;
  return { kind: 'dia', range: { from: day, to: day } };
}

/** The week of the cycle a day falls in; before or after the cycle, its first or last one. */
export const weekAt = (c: Cycle, ymd: string) => Math.min(c.weeks, Math.max(1, Math.floor(daysBetween(c.start, ymd) / 7) + 1));

/** Tapping a week turns it on or off; all of them, or none, is the whole cycle. */
export function toggleWeek(weeks: number[], w: number, started: number): number[] {
  const next = weeks.includes(w) ? weeks.filter((x) => x !== w) : [...weeks, w].sort((a, b) => a - b);
  return next.length === started && started > 1 ? [] : next;
}

/** Two taps in the calendar, in any order; the same day twice is one day. null = too long. */
export function tappedRange(a: string, b: string): Range | null {
  const r = a <= b ? { from: a, to: b } : { from: b, to: a };
  return daysBetween(r.from, r.to) > MAX_DAYS ? null : r;
}

/** The weeks (Monday to Sunday) that cover the month of `ymd`. */
export function monthGrid(ymd: string): string[] {
  const first = `${ymd.slice(0, 7)}-01`;
  const out: string[] = [];
  for (let d = mondayOf(first); d.slice(0, 7) <= ymd.slice(0, 7) || out.length % 7; d = addDays(d, 1)) out.push(d);
  return out;
}
