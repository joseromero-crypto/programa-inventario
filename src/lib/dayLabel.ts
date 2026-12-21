// How screens name a day. Until launch, days are named by cycle week and weekday
// ("Semana 2 · martes"); at launch they switch to calendar dates. Data, the database and the
// generator always keep real dates ('YYYY-MM-DD'); only the text on screen changes.
//
// LAUNCH: set LABEL_MODE to 'fecha'. Nothing else needs to change.
import { addDays, daysBetween, formatDay, isoWeekday, localDate, localTime } from './time';

export type LabelMode = 'semana' | 'fecha';
export const LABEL_MODE: LabelMode = 'semana';

/** The cycle a label is relative to (a plan's cycle start and length). */
export interface CycleRef {
  cycleStart: string; // Monday, 'YYYY-MM-DD'
  cycleWeeks: number;
}

const WEEKDAYS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];

/** 'martes' for 2 (1 = Monday). */
export const weekdayOf = (dow: number): string => WEEKDAYS[dow - 1] ?? '';

/** 'martes' for a 'YYYY-MM-DD'. */
export const weekdayName = (ymd: string): string => WEEKDAYS[isoWeekday(ymd) - 1]!;

/** Cycle week (1-based) of a date, or null when it falls outside the cycle. */
export function cycleWeekOf(c: CycleRef, ymd: string): number | null {
  const d = daysBetween(c.cycleStart, ymd);
  if (d < 0) return null;
  const w = Math.floor(d / 7) + 1;
  return w <= c.cycleWeeks ? w : null;
}

const cap = (s: string) => s.replace(/^./, (x) => x.toUpperCase());

/**
 * Full day name. 'Semana 2 · martes' (semana) or 'mar 17 nov' (fecha).
 * Outside the cycle, semana mode shows the real date with where it falls: 'jue 6 nov · antes de la Semana 1'.
 */
export function dayName(ymd: string, c: CycleRef, mode: LabelMode = LABEL_MODE): string {
  if (mode === 'fecha') return formatDay(ymd);
  const w = cycleWeekOf(c, ymd);
  if (w !== null) return `Semana ${w} · ${weekdayName(ymd)}`;
  return `${formatDay(ymd)} · ${ymd < c.cycleStart ? 'antes de la Semana 1' : 'después del ciclo'}`;
}

/** Same as dayName, capitalized, with 'Hoy · ' in front for today. */
export function dayTitle(ymd: string, c: CycleRef, today: string, mode: LabelMode = LABEL_MODE): string {
  const n = dayName(ymd, c, mode);
  return ymd === today ? `Hoy · ${n}` : cap(n);
}

/** Column header inside a week that is already named: 'martes' (semana) or 'mar 17 nov' (fecha). */
export function dayInWeek(ymd: string, mode: LabelMode = LABEL_MODE): string {
  return mode === 'fecha' ? formatDay(ymd) : weekdayName(ymd);
}

/** For small notes: 'S1 martes' (semana) or 'mar 17 nov' (fecha). */
export function dayShort(ymd: string, c: CycleRef, mode: LabelMode = LABEL_MODE): string {
  const w = cycleWeekOf(c, ymd);
  return mode === 'fecha' || w === null ? formatDay(ymd) : `S${w} ${weekdayName(ymd)}`;
}

/**
 * The days a person can pick: Monday to Friday of every week of the cycle, plus any other planned day.
 * A hub that doesn't work on Mondays still has its Monday, so today is always there.
 */
export function cycleDays(c: CycleRef, planned: Iterable<string>): string[] {
  const days = new Set(planned);
  for (let w = 0; w < c.cycleWeeks; w++) for (let d = 0; d < 5; d++) days.add(addDays(c.cycleStart, w * 7 + d));
  return [...days].sort();
}

/** A moment: 'Semana 1 · martes, 10:32' (semana) or 'mar 10 nov, 10:32' (fecha). */
export function momentName(d: Date, c: CycleRef, mode: LabelMode = LABEL_MODE): string {
  return `${dayName(localDate(d), c, mode)}, ${localTime(d)}`;
}

/** A day plus a 'HH:MM' time already in Monterrey. */
export function dayTimeName(ymd: string, hm: string | null, c: CycleRef, mode: LabelMode = LABEL_MODE): string {
  return hm ? `${dayName(ymd, c, mode)}, ${hm}` : dayName(ymd, c, mode);
}

/** The cycle as a phrase: 'Semana 1 a 4' (semana) or '4 semanas desde lun 9 nov' (fecha). */
export function cycleName(c: CycleRef, mode: LabelMode = LABEL_MODE): string {
  return mode === 'fecha' ? `${c.cycleWeeks} semanas desde ${formatDay(c.cycleStart)}` : `${c.cycleWeeks} semanas (Semana 1 a ${c.cycleWeeks})`;
}
