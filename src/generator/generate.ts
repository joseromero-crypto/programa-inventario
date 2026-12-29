// The plan generator: one pure, deterministic function. Same input → same plan.
// aux_inv's week is fixed (spec section 2): priority racks, the cold room in two halves, half the
// freezers. Everything else is covered once per cycle by the monthly rotation, which also fills
// aux_inv's free slots. Layer 4 (weekly tiers) stays an option, off by default.
import { addItem, buildSlots, dayCapacity, packSequential, planRoles, roleWeekSlots, slack, taskDays, workdaysOf } from './calendar';
import { freezerHalfFor, splitFreezers } from './layers/freezers';
import { selectHighRotation } from './layers/highRotation';
import { buildPriority, priorityReport, type PriorityList } from './layers/priority';
import { rotatePhysical, rotateTierOrder, type Section } from './layers/rotation';
import { frozenStops, normalize, type Normalized } from './normalize';
import { unitComparator } from './order';
import { buildReport } from './report';
import { tierSource } from './tiers';
import { isoWeekday } from '../lib/time';
import { catalogueReport } from './catalogue';
import type { GeneratorInput, HubConfig, Plan, PriorityInput, Role, RoleKey, Slot, Unit } from './types';

export const GENERATOR_VERSION = 'v2.2.0';

/** The role that does the weekly work: aux_inv, or the hub's first role when it has none. */
function weeklyOwner(roles: Role[]): Role | null {
  return roles.find((r) => r.key === 'aux_inv') ?? roles[0] ?? null;
}

/** aux_inv's priority days and what fits on each. */
export function priorityDays(hub: HubConfig, roles: Role[]): { dow: number; capacity: number }[] {
  const owner = weeklyOwner(planRoles(roles, hub));
  if (!owner) return [];
  const work = workdaysOf(owner, hub);
  return work.filter((d) => hub.priorityDays.includes(d)).map((dow) => ({ dow, capacity: dayCapacity(owner, dow, work.length) }));
}

/** The hub's priority list, exactly as generate() plans it. The screen calls it on every change. */
export function priorityList(norm: Pick<Normalized, 'units' | 'unplaced'>, hub: HubConfig, roles: Role[], priority: PriorityInput): PriorityList {
  return buildPriority(norm, priority, priorityDays(hub, roles));
}

export function generate(input: GeneratorInput): Plan {
  const { hub } = input;
  const W = hub.cycleWeeks;
  if (!Number.isInteger(W) || W < 1) throw new Error(`cycle_weeks must be a positive integer, got ${W}`);
  const basis = hub.sizingBasis;
  const cmp = unitComparator(hub.walkingOrder);

  // Locations
  const tiers = tierSource(hub, input.tierRows);
  const norm = frozenStops(normalize({ rules: input.rules, sorting: input.sorting, products: input.products, tiers, stock: input.stock, sizingBasis: basis, walkingOrder: hub.walkingOrder }), basis, hub.walkingOrder);
  const units = norm.units;

  // Slots
  const roles = planRoles(input.roles, hub);
  const roleKeys = roles.map((r) => r.key);
  const ownerRole = weeklyOwner(roles);
  const owner: RoleKey | null = ownerRole?.key ?? null;
  const slots = buildSlots(hub, input.roles, input.cycleStart, input.anchorMonday);

  // The weekly work, the same every week, on aux_inv's fixed days.
  const freezers = splitFreezers(units.filter((u) => u.kind === 'freezer'));
  const cold = units.filter((u) => u.kind === 'cold_room');
  const priority = priorityList(norm, hub, input.roles, input.priority ?? { rules: [], picks: [], supply: [] });
  const work = ownerRole ? workdaysOf(ownerRole, hub) : [];
  const coldDays = taskDays(hub.coldDays, work, [...hub.priorityDays, ...hub.freezerDays]);
  const freezerDays = taskDays(hub.freezerDays, work, [...hub.priorityDays, ...coldDays]);
  const byKey = new Map(units.map((u) => [u.key, u]));
  const frozenLoose = norm.exceptions.filter((e) => e.code === 'FROZEN_NO_FREEZER').length;
  if (owner) {
    for (let w = 1; w <= W; w++) {
      const days = roleWeekSlots(slots, owner, w);
      if (days.length === 0) continue;
      const on = (dow: number) => days.find((s) => isoWeekday(s.day) === dow)!;
      for (const r of priority.racks) {
        let counted = 0;
        let acc = 0;
        for (const { dow, share } of r.days) {
          const u = byKey.get(r.key)!;
          if (share === 1) {
            addItem(on(dow), u, 'priority');
            continue;
          }
          acc += share;
          const count = Math.round(u.count * acc) - counted;
          counted += count;
          on(dow).items.push({ unitKey: u.key, layer: 'priority', load: u.load * share, count, looseCount: u.looseCount * share, positiveEst: u.positiveEst * share });
        }
      }
      // Racks were added by rank; each day is walked in aisle order.
      for (const s of days) s.items.sort((a, b) => cmp(byKey.get(a.unitKey)!, byKey.get(b.unitKey)!));
      cold.forEach((u, i) => addItem(on(coldDays[Math.min(i, coldDays.length - 1)]!), u, 'cold_room'));
      const half = freezers[freezerHalfFor(days[0]!.globalWeek)];
      packSequential(half, freezerDays.map(on), 'freezer');
      if (w === 1 && frozenLoose > 0) {
        const s = days.find((d) => d.items.some((i) => i.layer === 'freezer')) ?? days[0]!;
        s.notes.push(`Ubicar en congelador: ${frozenLoose} SKUs congelados sin congelador asignado`);
      }
    }
  }

  // The rotation: every rack not already visited weekly (all of it when the hub has no weekly owner).
  const weekly = new Set(owner ? [...priority.racks.filter((r) => r.status === 'in').map((r) => r.key), ...cold.map((u) => u.key)] : []);
  const route = units.filter((u) => weekly.has(u.key) && u.kind !== 'cold_room');
  const candidates = units.filter((u) => u.kind !== 'freezer' && !weekly.has(u.key));
  const planSlots = slots.filter((s) => !s.extra);
  const spare = slack(planSlots) - candidates.reduce((s, u) => s + u.load, 0);

  // Layer 4: high-rotation shelves, only with spare capacity. Placed before the rotation is laid
  // out so the rotation then sizes itself to what's left.
  // Off unless the hub turns it on; then aux_inv only, as its own block (never in the leads' runs).
  const weeklyRoles = owner ? [owner] : [];
  const ownerSpare = owner ? Math.min(...Array.from({ length: W }, (_, i) => slack(roleWeekSlots(slots, owner, i + 1)))) * W : 0;
  const high = hub.weeklyTiers && owner
    ? selectHighRotation(candidates, route, Math.max(0, Math.min(spare, ownerSpare)), W, basis)
    : selectHighRotation([], route, 0, W, basis);
  placeWeekly(high.units, slots, weeklyRoles, W);

  // Layer 3: the monthly rotation.
  const inHigh = new Set(high.units.map((u) => u.key));
  const seq = candidates.filter((u) => !inHigh.has(u.key));
  let sections: Section[] = [];
  if (hub.rotationMode === 'tier_order') rotateTierOrder(seq, planSlots, roleKeys, W, cmp);
  else sections = rotatePhysical(seq, planSlots, roleKeys, cmp, new Set(input.pending));

  const report = buildReport({ hub, roles, slots, units, exceptions: norm.exceptions, matching: norm.matching, specialCodes: norm.specialCodes, weekly: [...route, ...cold], priority: priorityReport(priority), catalogue: catalogueReport(norm, slots), freezers, high, spare, candidates, sections });

  return {
    generatorVersion: GENERATOR_VERSION,
    hubSlug: hub.hubSlug,
    cycleStart: input.cycleStart,
    cycleWeeks: W,
    rotationMode: hub.rotationMode,
    units,
    slots,
    exceptions: norm.exceptions,
    report,
  };
}

/**
 * Layer 4 placement: the same shelves every week, for the given roles (aux_inv only today). Shelves
 * (physical order) fill the first role's smallest weekly free capacity, then the next role's.
 */
function placeWeekly(units: Unit[], slots: Slot[], roleKeys: RoleKey[], W: number): void {
  if (units.length === 0) return;
  const order = roleKeys;
  const budget = order.map((r) => {
    let min = Number.POSITIVE_INFINITY;
    for (let w = 1; w <= W; w++) min = Math.min(min, slack(roleWeekSlots(slots, r, w)));
    return Number.isFinite(min) ? Math.max(0, min) : 0;
  });
  const byRole: Unit[][] = order.map(() => []);
  let r = 0;
  let usedR = 0;
  for (const u of units) {
    while (r < order.length - 1 && usedR + u.load > budget[r]! + 1e-9) {
      r++;
      usedR = 0;
    }
    byRole[r]!.push(u);
    usedR += u.load;
  }
  order.forEach((role, i) => {
    if (byRole[i]!.length === 0) return;
    for (let w = 1; w <= W; w++) packSequential(byRole[i]!, roleWeekSlots(slots, role, w), 'tier_weekly');
  });
}
