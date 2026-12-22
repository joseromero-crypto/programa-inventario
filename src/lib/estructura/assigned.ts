// Guía de estructura: who has each rack in the current cycle, when, and the last time it was really gone through.
// Pure, tested. Uses Seguimiento's tracking, so done or not is the same answer on both screens.
import { indexBySku, isZero, targetFor, type ConfRow } from '../../../supabase/functions/_shared/seguimiento';
import { levelKey, restKey } from '../plan/levels';
import { GROUP_COLD, outcomeOf, type TrackedUnit, type TrackedVisit, type Tracking } from '../seguimiento/data';

/** Half of the location's goal in one day. Most racks get one or two loose products confirmed on any day
 *  (a sale, a reception): that isn't going through the rack, and the real rounds are far above this. */
const ROUND_SHARE = 0.5;

export interface Round { day: string; skus: number; of: number; who: number }

/** The last day a location was gone through, with who confirmed most of it. null = not in these rows. */
export function lastRound(u: Pick<TrackedUnit, 'skus'>, bySku: Map<string, ConfRow[]>, doneRatio: number): Round | null {
  const skus = [...new Set(u.skus.flatMap((k) => (k.sku === null ? [] : [k.sku])))];
  if (!skus.length) return null;
  const days = new Map<string, { skus: Set<string>; who: Map<number, Set<string>> }>();
  for (const sku of skus) {
    for (const r of bySku.get(sku) ?? []) {
      if (isZero(r)) continue;
      const d = days.get(r[1]) ?? days.set(r[1], { skus: new Set(), who: new Map() }).get(r[1])!;
      d.skus.add(sku);
      (d.who.get(r[2]) ?? d.who.set(r[2], new Set()).get(r[2])!).add(sku);
    }
  }
  const min = ROUND_SHARE * targetFor(u.skus.reduce((s, k) => s + k.positive, 0), skus.length, doneRatio);
  const day = [...days.keys()].filter((d) => days.get(d)!.skus.size >= min).sort().pop();
  if (day === undefined) return null;
  const d = days.get(day)!;
  return { day, skus: d.skus.size, of: skus.length, who: [...d.who].sort((a, b) => b[1].size - a[1].size || a[0] - b[0])[0]![0] };
}

/** One location of the plan inside a rack: the whole rack (part ''), or one of its levels. */
export interface Assigned { part: string; unit: TrackedUnit; last: Round | null }

export interface Assignments {
  /** A rack of the guide, by its key. Empty when the plan has no such place. */
  rack: (key: string) => Assigned[];
  /** The cold room's two halves: the plan never says which rack is in which. */
  coldRoom: () => Assigned[];
}

export function assignments(t: Tracking, rows: ConfRow[]): Assignments {
  const bySku = indexBySku(rows);
  const ratio = Number(t.thresholds.done_ratio);
  const of = (unit: TrackedUnit, part: string): Assigned => ({ part, unit, last: lastRound(unit, bySku, ratio) });
  return {
    rack: (key) => t.units.flatMap((u) => {
      if (u.key === key) return [of(u, '')];
      if (u.key === restKey(key)) return [of(u, 'Sin nivel')];
      const prefix = levelKey(key, '');
      return u.key.startsWith(prefix) ? [of(u, `Nivel ${u.key.slice(prefix.length)}`)] : [];
    }),
    coldRoom: () => t.units.filter((u) => u.group === GROUP_COLD).map((u) => of(u, u.key)),
  };
}

/** The visit a closed row names: the first one still to come, or the last one when all have passed. */
export function shownVisit(list: Assigned[], t: Tracking): { visit: TrackedVisit; next: boolean; total: number } | null {
  const visits = list.flatMap((a) => a.unit.visits).sort((a, b) => (a.slot.day < b.slot.day ? -1 : a.slot.day > b.slot.day ? 1 : 0));
  if (!visits.length) return null;
  const next = visits.find((v) => v.slot.day >= t.today && outcomeOf(v, t) !== 'done');
  return { visit: next ?? visits[visits.length - 1]!, next: next !== undefined, total: visits.length };
}
