// Confirmations made in Registro de inventario (a computer) instead of Registro móvil. Pure, tested.
// Registro móvil saves one product at a time; the computer screen saves a whole list at once. ic_conf_for_plan
// marks what was saved less than 1 second from another confirmation of the same login.
// Calidad works on the computer: that's normal for them, so they're never listed (Jose, 2026-12-21).
import { isBulk, isZero, type ConfRow } from '../../../supabase/functions/_shared/seguimiento';

const ON_COMPUTER = ['aux_cal'];

export interface DeskDay { day: string; n: number; zeros: number; from: string; to: string }
/** who: index into the list of people. total = all their confirmations in the window. */
export interface DeskUse { who: number; total: number; n: number; zeros: number; days: DeskDay[] }

/** Only people with something saved together, most first; their days, newest first. */
export function deskUse(rows: readonly ConfRow[], whoList: readonly (readonly [string, string | null])[], from: string, to: string): DeskUse[] {
  const people = new Map<number, DeskUse & { byDay: Map<string, DeskDay> }>();
  for (const r of rows) {
    const [, day, who, hm] = r;
    if (day < from || day > to || ON_COMPUTER.includes(whoList[who]?.[0] ?? '')) continue;
    const p = people.get(who) ?? people.set(who, { who, total: 0, n: 0, zeros: 0, days: [], byDay: new Map() }).get(who)!;
    p.total++;
    if (!isBulk(r)) continue;
    const d = p.byDay.get(day) ?? p.byDay.set(day, { day, n: 0, zeros: 0, from: hm, to: hm }).get(day)!;
    p.n++;
    d.n++;
    if (isZero(r)) {
      p.zeros++;
      d.zeros++;
    }
    if (hm < d.from) d.from = hm;
    if (hm > d.to) d.to = hm;
  }
  return [...people.values()].filter((p) => p.n > 0)
    .map(({ byDay, ...p }) => ({ ...p, days: [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1)) }))
    .sort((a, b) => b.n - a.n || a.who - b.who);
}
