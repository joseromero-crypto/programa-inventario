// Mi día › Pendientes (app spec, section 6, screen 2): products of a person's earlier racks with stock
// and still not confirmed. Pure, tested. Only Retool's data counts, whoever confirmed it:
//   * a product is pending until it has a confirmation from the Monday of the rack's latest visit on;
//   * the list needs data up to the hub's last workday ("yesterday"; on Monday, Friday). Without it
//     nothing is marked as missing;
//   * a rack or the cold room confirmed over several days of a week is only judged after the last one;
//   * products without estante aren't listed: nobody's rack holds them.
import { COLD_HALVES, COLD_ROOM, type Sku, type Unit } from '../../generator';
import type { ViewPlan } from '../plan/model';
import { addDays, isoWeekday, mondayOf } from '../time';
import { innerPosition } from '../estructura/tree';

export interface PendingItem {
  sku: string;
  name: string;
  /** 'nivel 2', or the sorting position inside the cold room and freezers. '' = unknown. */
  where: string;
  qty: number;
  unit: 'kg' | 'pz' | null;
}

export interface PendingRack { key: string; items: PendingItem[] }

export type Pending =
  | { state: 'none_before' } // no earlier racks in this plan
  | { state: 'no_data' } // the hub has no confirmations
  | { state: 'stale'; through: string; expected: string }
  | { state: 'ok'; total: number; racks: PendingRack[] };

/** The hub's last workday before today: the day the latest data has to reach. */
export function lastWorkday(today: string, workdays: number[]): string {
  for (let i = 1; i <= 7; i++) {
    const d = addDays(today, -i);
    if (workdays.includes(isoWeekday(d))) return d;
  }
  return addDays(today, -1);
}

const baseKey = (unitKey: string) => ((COLD_HALVES as readonly string[]).includes(unitKey) ? COLD_ROOM : unitKey);

export function pendingFor(a: {
  plan: Pick<ViewPlan, 'slots'>;
  role: string;
  today: string;
  workdays: number[];
  /** Current locations, in walking order. */
  units: Unit[];
  stock: Record<string, number>;
  conf: { last_local_date: string | null; rows: readonly (readonly [string, string, ...unknown[]])[] };
}): Pending {
  // Every visit of a location in a week is one job, finished on its last day.
  const jobs = new Map<string, { base: string; first: string; last: string; mine: boolean }>();
  for (const s of a.plan.slots) for (const u of s.units) {
    const base = baseKey(u.unitKey);
    const key = `${s.week}|${base}`;
    const j = jobs.get(key) ?? jobs.set(key, { base, first: s.day, last: s.day, mine: false }).get(key)!;
    if (s.day < j.first) j.first = s.day;
    if (s.day > j.last) j.last = s.day;
    if (s.role === a.role) j.mine = true;
  }
  const since = new Map<string, string>(); // location → Monday of its latest finished week
  for (const j of jobs.values()) {
    if (!j.mine || j.last >= a.today) continue;
    const monday = mondayOf(j.first);
    if (monday > (since.get(j.base) ?? '')) since.set(j.base, monday);
  }
  if (since.size === 0) return { state: 'none_before' };

  const through = a.conf.last_local_date;
  if (through === null) return { state: 'no_data' };
  const expected = lastWorkday(a.today, a.workdays);
  if (through < expected) return { state: 'stale', through, expected };

  const confirmed = new Map<string, string>(); // SKU → last day confirmed
  for (const [sku, day] of a.conf.rows) if (day > (confirmed.get(sku) ?? '')) confirmed.set(sku, day);

  const racks: PendingRack[] = [];
  const listed = new Set<string>();
  const done = new Set<string>();
  for (const u of a.units) {
    const base = baseKey(u.key);
    const from = since.get(base);
    if (from === undefined || done.has(base)) continue;
    done.add(base); // both cold room halves list the same products
    const inside = u.kind === 'cold_room' || u.kind === 'freezer';
    const where = (k: Sku) => (inside ? innerPosition(k, u.kind === 'cold_room') : k.pos?.nivel ? `nivel ${k.pos.nivel}` : '');
    const items = u.skus.flatMap((k): PendingItem[] => {
      const qty = k.sku === null ? undefined : a.stock[k.sku];
      if (k.sku === null || qty === undefined || qty <= 0 || listed.has(k.sku) || (confirmed.get(k.sku) ?? '') >= from) return [];
      listed.add(k.sku);
      return [{ sku: k.sku, name: k.name, where: where(k), qty, unit: k.unit }];
    });
    items.sort((x, y) => x.where.localeCompare(y.where, 'es', { numeric: true }) || x.name.localeCompare(y.name, 'es'));
    if (items.length) racks.push({ key: base, items });
  }
  return { state: 'ok', total: listed.size, racks };
}
