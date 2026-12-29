// Histórico: how each hub changed from one cycle (or week) to the next, from the days saved in ic_history. Pure, tested.
import { addDays, daysBetween, mondayOf } from '../time';

/** [hub, day, cycle_no, cycle_start, cycle_weeks, assigned, done, confirmed, delta in money (null = no prices)] */
export type HistoryRow = [string, string, number, string, number, number, number, number, number | null];
export type By = 'ciclo' | 'semana';
export interface Totals { assigned: number; done: number; confirmed: number; delta: number | null }
export interface HistoryPeriod {
  from: string;
  to: string;
  cycleNo: number;
  /** Week of its cycle; null when the period is the whole cycle. */
  week: number | null;
  /** Not over yet. */
  open: boolean;
  now: Totals;
  /** The period before it, up to the same day when this one isn't over. null = nothing saved to compare with. */
  before: Totals | null;
}

const add = (rows: HistoryRow[]): Totals => rows.reduce<Totals>((t, r) => ({
  assigned: t.assigned + Number(r[5]), done: t.done + Number(r[6]), confirmed: t.confirmed + Number(r[7]),
  delta: r[8] === null ? t.delta : (t.delta ?? 0) + Number(r[8]),
}), { assigned: 0, done: 0, confirmed: 0, delta: null });

/** A hub's periods, newest first. rows: only that hub's. */
export function periodsOf(rows: HistoryRow[], by: By, today: string): HistoryPeriod[] {
  const groups = new Map<string, HistoryRow[]>();
  for (const r of rows) {
    const from = by === 'ciclo' ? r[3] : mondayOf(r[1]);
    (groups.get(from) ?? groups.set(from, []).get(from)!).push(r);
  }
  const list = [...groups].sort(([a], [b]) => (a < b ? 1 : -1));
  return list.map(([from, mine], i) => {
    const [, , cycleNo, start, weeks] = mine[0]!;
    const to = addDays(from, by === 'ciclo' ? weeks * 7 - 1 : 6);
    const last = mine.reduce((d, r) => (r[1] > d ? r[1] : d), from);
    const open = today <= to;
    const prev = list[i + 1];
    const upTo = prev && open ? addDays(prev[0], daysBetween(from, last)) : null;
    const old = prev ? prev[1].filter((r) => upTo === null || r[1] <= upTo) : [];
    return { from, to, cycleNo, week: by === 'ciclo' ? null : Math.floor(daysBetween(start, from) / 7) + 1, open, now: add(mine), before: old.length ? add(old) : null };
  });
}

/** Whole %, 100 only when nothing is missing, as in Cumplimiento. null = nothing assigned. */
export const percentOf = (t: Pick<Totals, 'assigned' | 'done'>): number | null =>
  t.assigned <= 0 ? null : t.done >= t.assigned ? 100 : Math.min(99, Math.round((t.done / t.assigned) * 100));
