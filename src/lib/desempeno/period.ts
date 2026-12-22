// The dates Desempeño looks at. Pure, tested. Always past days: today's file arrives tomorrow.
import { addDays, daysBetween } from '../time';
import { WINDOW_DAYS } from './stats';

export const MAX_DAYS = 70; // the database's limit per question

/** What the selector holds: '4s' last 4 weeks, 'ciclo', '1'… a week of the plan, 'dia', 'rango'. */
export interface Period { kind: string; day: string; from: string; to: string }
export interface Cycle { start: string; weeks: number }

export const weekRange = (c: Cycle, week: number) => ({ from: addDays(c.start, (week - 1) * 7), to: addDays(c.start, week * 7 - 1) });

/** The plan's weeks that already started before today. */
export const startedWeeks = (c: Cycle, today: string): number[] =>
  Array.from({ length: c.weeks }, (_, i) => i + 1).filter((w) => weekRange(c, w).from < today);

export function periodRange(p: Period, cycle: Cycle | null, today: string): { from: string; to: string } | { error: string } {
  const yesterday = addDays(today, -1);
  const cut = (r: { from: string; to: string }) => ({ from: r.from, to: r.to < yesterday ? r.to : yesterday });
  if (cycle && p.kind === 'ciclo') return cut({ from: cycle.start, to: addDays(cycle.start, cycle.weeks * 7 - 1) });
  if (cycle && /^\d+$/.test(p.kind)) return cut(weekRange(cycle, Number(p.kind)));
  if (p.kind === 'dia') return p.day ? cut({ from: p.day, to: p.day }) : { error: 'Elige el día.' };
  if (p.kind === 'rango') {
    if (!p.from || !p.to) return { error: 'Elige las dos fechas.' };
    if (p.from > p.to) return { error: 'La primera fecha debe ser anterior a la segunda.' };
    if (daysBetween(p.from, p.to) > MAX_DAYS) return { error: 'El rango puede ser de 10 semanas como máximo.' };
    return cut(p);
  }
  return { from: addDays(today, -WINDOW_DAYS), to: yesterday };
}
