// Possible wrong positions (Jose, 2026-12-21): people confirm rack by rack, so a product confirmed in the middle
// of another rack's products is probably there, whatever its sorting says. Pure, tested.
//   * only confirmations made one by one and with units: a list saved on a computer, or a 0, says nothing about the place;
//   * the rack is guessed from the same person's 3 confirmations before and 3 after, 20 minutes away at most:
//     at least 5 of the 6 on that rack in the sorting;
//   * it's suggested only when that happened on 2 different days, on more days than at its own rack, and the
//     last time too. It leaves the list when the sorting is corrected;
//   * the rack next to its own (H-1 and H-2) is too close to say (Jose): it counts as its own.
import type { Normalized } from '../generator/normalize';
import { isBulk, isZero, type ConfRow } from '../../supabase/functions/_shared/seguimiento';

const SIDE = 3;
const NEEDED = 5;
const MINUTES = 20;
const DAYS = 2;

export interface Suggestion {
  sku: string;
  name: string;
  /** Where the sorting has it; [] = no rack. */
  now: string[];
  /** Aisle of a product without estante; null when it has a rack or no position at all. */
  aisle: string | null;
  rack: string;
  days: number;
  /** The last time: who (index into the list of people) and when. */
  who: number;
  day: string;
}

/** 'H-1' and 'H-2', or freezers 'B07' and 'B08'. */
export function nextTo(a: string, b: string): boolean {
  const [x, y] = [a, b].map((k) => /^(.*?)(\d+)$/.exec(k));
  return !!x && !!y && x[1] === y[1] && Math.abs(Number(x[2]) - Number(y[2])) <= 1;
}

const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

export function suggestPositions(a: { rows: readonly ConfRow[]; locations: Pick<Normalized, 'units' | 'unplaced'> }): Suggestion[] {
  const at = new Map<string, Set<string>>(); // SKU → its locations
  const racks = new Set<string>();
  const info = new Map<string, { name: string; aisle: string | null }>();
  for (const u of a.locations.units) {
    if (u.kind === 'shelf' || u.kind === 'freezer') racks.add(u.key);
    for (const k of u.skus) {
      if (k.sku === null) continue;
      info.set(k.sku, { name: k.name, aisle: u.kind === 'aisle_only' ? u.aisle : null });
      const mine = at.get(k.sku) ?? at.set(k.sku, new Set()).get(k.sku)!;
      if (u.kind !== 'aisle_only') mine.add(u.key);
    }
  }
  for (const x of a.locations.unplaced) if (x.sku.sku !== null && x.code !== 'IGNORED_CODE' && !info.has(x.sku.sku)) info.set(x.sku.sku, { name: x.sku.name, aisle: x.aisle });

  // Rows come in the order they were made.
  const walks = new Map<string, ConfRow[]>();
  for (const r of a.rows) {
    if (isBulk(r) || isZero(r)) continue;
    const key = `${r[1]}|${r[2]}`;
    (walks.get(key) ?? walks.set(key, []).get(key)!).push(r);
  }

  interface Seen { days: Set<string>; day: string; hm: string; who: number }
  const seen = new Map<string, { own: Seen | null; other: Map<string, Seen> }>();
  const mark = (s: Seen | null | undefined, [, day, who, hm]: ConfRow): Seen => {
    if (!s) return { days: new Set([day]), day, hm, who };
    s.days.add(day);
    return day > s.day || (day === s.day && hm >= s.hm) ? { days: s.days, day, hm, who } : s;
  };
  for (const walk of walks.values()) walk.forEach((r, i) => {
    if (!info.has(r[0])) return;
    const near = [...walk.slice(Math.max(0, i - SIDE), i), ...walk.slice(i + 1, i + 1 + SIDE)]
      .filter((x) => x[0] !== r[0] && Math.abs(minutes(x[3]) - minutes(r[3])) <= MINUTES);
    const count = new Map<string, number>();
    for (const sku of new Set(near.map((x) => x[0]))) for (const k of at.get(sku) ?? []) if (racks.has(k)) count.set(k, (count.get(k) ?? 0) + 1);
    const top = [...count].filter(([, n]) => n >= NEEDED).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
    if (!top.length) return;
    const s = seen.get(r[0]) ?? seen.set(r[0], { own: null, other: new Map() }).get(r[0])!;
    const mine = [...(at.get(r[0]) ?? [])];
    if (top.some(([k]) => mine.some((m) => m === k || nextTo(m, k)))) s.own = mark(s.own, r);
    else s.other.set(top[0]![0], mark(s.other.get(top[0]![0]), r));
  });

  const after = (x: Seen, y: Seen) => x.day > y.day || (x.day === y.day && x.hm > y.hm);
  const out: Suggestion[] = [];
  for (const [sku, { own, other }] of seen) {
    const [best] = [...other].sort(([ka, x], [kb, y]) => y.days.size - x.days.size || (after(x, y) ? -1 : after(y, x) ? 1 : ka < kb ? -1 : 1));
    if (!best) continue;
    const [rack, s] = best;
    if (s.days.size < DAYS || (own && (own.days.size >= s.days.size || after(own, s)))) continue;
    if ([...other].some(([k, x]) => k !== rack && after(x, s))) continue;
    out.push({ sku, name: info.get(sku)!.name, now: [...(at.get(sku) ?? [])].sort(), aisle: info.get(sku)!.aisle, rack, days: s.days.size, who: s.who, day: s.day });
  }
  return out.sort((x, y) => x.rack.localeCompare(y.rack, 'es', { numeric: true }) || x.name.localeCompare(y.name, 'es'));
}
