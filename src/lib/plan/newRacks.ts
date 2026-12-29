// Racks that appear in the sorting while a cycle is running (Jose, 2026-12-29): the morning script compares the hub's
// structure with its active plan every day and gives each new rack a visit. Pure, tested; scripts/registros.mjs saves it.
//   * new = it has products with stock and no visit anywhere in the cycle, past days included;
//   * it goes to the chillest day left: the person and day that stay furthest below their guide with the rack added.
//     Never today (the route has started) or a day that passed. Ties: who already walks that aisle that day, then the first day;
//   * freezers, the cold room and Carnes stay with aux_inv, as in the generator;
//   * a rack this check added that is gone from the sorting before its day (a wrong upload) loses its visit;
//   * programs from a sheet are left alone: they split racks by level and never had every rack.
import { unitComparator } from '../../generator/order';
import type { RoleKey, Unit, UnitKind } from '../../generator/types';
import { isSheetPlan, type ViewPlan } from './model';

/** More than this in one day is a sorting with its names changed, not new racks: a person looks first. */
export const MAX_NEW = 20;

export interface AddedRack { day: string; role: RoleKey; unit_key: string; unit_kind: UnitKind; layer: 'rotation' | 'freezer'; load: number; sku_count: number; loose_count: number; positive_est: number; walk_rank: number }
export interface RackChanges { add: AddedRack[]; remove: string[]; noDay: string[] }

const r2 = (n: number) => Math.round(n * 100) / 100;

export function rackChanges(plan: Pick<ViewPlan, 'slots' | 'generatorVersion'>, units: Unit[], walkingOrder: string[], today: string): RackChanges {
  if (isSheetPlan(plan)) return { add: [], remove: [], noDay: [] };
  const slots = plan.slots.filter((s) => !s.extra);
  const planned = new Set(slots.flatMap((s) => s.units.map((u) => u.unitKey)));
  const current = new Map(units.map((u) => [u.key, u]));
  const remove = [...new Set(slots.filter((s) => s.day > today).flatMap((s) => s.units.filter((u) => u.auto && !current.has(u.unitKey)).map((u) => u.unitKey)))].sort();

  const gone = new Set(remove);
  const left = slots.filter((s) => s.day > today && s.capacity > 0).map((s) => {
    const on = s.units.filter((u) => !gone.has(u.unitKey));
    return { day: s.day, role: s.role, capacity: s.capacity, load: on.reduce((t, u) => t + u.load, 0), aisles: new Set(on.flatMap((u) => current.get(u.unitKey)?.aisle ?? [])) };
  }).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const rank = new Map([...units].sort(unitComparator(walkingOrder)).map((u, i) => [u.key, i]));

  const add: AddedRack[] = [];
  const noDay: string[] = [];
  // The biggest first: it has the fewest days it fits on.
  for (const u of units.filter((x) => !planned.has(x.key) && x.positiveEst > 0).sort((a, b) => b.load - a.load || rank.get(a.key)! - rank.get(b.key)!)) {
    const own = u.kind === 'freezer' || u.kind === 'cold_room' || u.carnes ? left.filter((s) => s.role === 'aux_inv') : [];
    let best: (typeof left)[number] | null = null;
    const score = (s: (typeof left)[number]) => (s.load + u.load) / s.capacity;
    for (const s of own.length ? own : left) {
      const d = best ? score(s) - score(best) : -1;
      if (d < -1e-9 || (Math.abs(d) <= 1e-9 && s.aisles.has(u.aisle) && !best!.aisles.has(u.aisle))) best = s;
    }
    if (!best) {
      noDay.push(u.key);
      continue;
    }
    best.load += u.load;
    best.aisles.add(u.aisle);
    add.push({ day: best.day, role: best.role, unit_key: u.key, unit_kind: u.kind, layer: u.kind === 'freezer' ? 'freezer' : 'rotation', load: r2(u.load), sku_count: u.count, loose_count: r2(u.looseCount), positive_est: r2(u.positiveEst), walk_rank: rank.get(u.key)! });
  }
  return { add, remove, noDay };
}
