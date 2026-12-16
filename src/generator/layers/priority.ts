// Layer 1: the hub's priority list (spec section 3). The admin's rules and picks (data, never written
// here) → priority SKUs → ranked whole racks → aux_inv's priority days. Pure and deterministic; the
// priority list screen runs it on every click and the generator uses the same result.
//   * Only Abarrotes at room temperature on a rack use slots. Cold and dairy products are confirmed
//     with the cold room, frozen ones with the freezers, and FyV never gets here (normalize drops it).
//   * Rack weight = priority products² ÷ products with stock on the rack. Racks picked by hand go first,
//     then racks with any level 1, then level 2, by weight inside each group (the group's own products).
//   * A rack that doesn't fit is skipped and the next one is tried, up to 5% over the day.
import { normalizeName } from '../match';
import type { Normalized } from '../normalize';
import { compareTiers } from '../tiers';
import type { PriorityInput, PriorityMove, PriorityReport, PriorityRule, Sku, SupplyRow, Unit } from '../types';
import { COLD_ROOM } from './coldRoom';

const OVER = 1.05; // a day may go 5% over
const MAX_MOVES = 10;
/** "A big rack enters for a few products": at least half a day's slots, under 10% of them priority. */
const BIG_RACK = 0.5;
const FEW = 0.1;
const EPS = 1e-9;

/** Where a priority product is confirmed. Only 'rack' uses priority slots. */
export type PriorityPlace = 'rack' | 'cold_room' | 'freezer' | 'none';

export interface PrioritySku {
  sku: string;
  name: string;
  supplier: string | null;
  tiers: string[]; // '0' and/or the sales tier
  minDays: number | null;
  level: 1 | 2;
  /** Which selections brought it in: indexes into rules, and/or picked by hand. */
  rules: number[];
  byHand: boolean;
  place: PriorityPlace;
  /** Rack key, 'Frescos' or the freezer. null = no location of its own (see `note`). */
  unitKey: string | null;
  /** Aisle of a product without estante: it's confirmed with the aisle's racks, not on fixed days. */
  aisle: string | null;
  /** 1 = has stock, 0 = none, in between = unknown. */
  positive: number;
}

export interface PriorityRack {
  key: string;
  aisle: string;
  load: number;
  level1: number; // priority products with stock (or unknown stock)
  level2: number;
  weight: number;
  byHand: boolean;
  status: 'in' | 'no_fit' | 'excluded';
  /** Days it lands on, with the share of the rack confirmed each day (1 unless it had to be split). */
  days: { dow: number; share: number }[];
}

export interface PriorityList {
  skus: PrioritySku[];
  racks: PriorityRack[]; // hand-picked and priority racks, in rank order
  days: { dow: number; capacity: number; used: number }[];
  levels: PriorityReport['levels'];
  alert: PriorityReport['alert'];
}

/** Tier tags a product answers to in the selector: '0' and its sales tier ('1'…'8.2'). */
export function tierTags(k: Pick<Sku, 'tier'>): string[] {
  return [...(k.tier.tier0 ? ['0'] : []), ...(k.tier.sales !== null ? [k.tier.sales] : [])];
}

export const ruleIsEmpty = (r: PriorityRule) => r.tiers.length === 0 && r.suppliers.length === 0 && r.maxDays === null;

/** Every filter that is set must match. A rule with no filters matches nothing. */
export function ruleMatches(r: PriorityRule, tiers: string[], supplier: string | null, minDays: number | null): boolean {
  if (ruleIsEmpty(r)) return false;
  if (r.tiers.length && !tiers.some((t) => r.tiers.includes(t))) return false;
  if (r.maxDays !== null && (minDays === null || minDays > r.maxDays)) return false;
  if (r.suppliers.length) {
    const s = normalizeName(supplier);
    if (s === '' || !r.suppliers.some((x) => normalizeName(x) === s)) return false;
  }
  return true;
}

const placeOf = (k: Sku, unit: Unit | null): PriorityPlace => {
  if (unit?.kind === 'cold_room') return 'cold_room';
  if (unit?.kind === 'freezer') return 'freezer';
  if (k.temp === 'frozen') return 'freezer';
  if (k.temp === 'cold' || k.category === 'carnes') return 'cold_room';
  return unit ? 'rack' : 'none';
};

const isRack = (u: Unit) => u.kind === 'shelf' || u.kind === 'aisle_only';
const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * norm: the hub's locations (walking order). days: aux_inv's priority days with their capacity.
 */
export function buildPriority(norm: Pick<Normalized, 'units' | 'unplaced'>, input: PriorityInput, days: { dow: number; capacity: number }[]): PriorityList {
  const supply = new Map<string, SupplyRow>(input.supply.map((s) => [s.sku, s]));
  const picked = (kind: 'sku' | 'rack', mode: 'include' | 'exclude') => new Set(input.picks.filter((p) => p.kind === kind && p.mode === mode).map((p) => p.key));
  const skuIn = picked('sku', 'include');
  const skuOut = picked('sku', 'exclude');
  const rackIn = picked('rack', 'include');
  const rackOut = picked('rack', 'exclude');

  // ── rules → SKUs ──
  const skus: PrioritySku[] = [];
  const consider = (k: Sku, unit: Unit | null, aisle: string | null): PrioritySku | null => {
    if (k.sku === null || skuOut.has(k.sku)) return null;
    const s = supply.get(k.sku);
    const tiers = tierTags(k);
    const rules = input.rules.flatMap((r, i) => (ruleMatches(r, tiers, s?.supplier ?? null, s?.minDays ?? null) ? [i] : []));
    const byHand = skuIn.has(k.sku);
    if (!byHand && rules.length === 0) return null;
    const level = byHand || rules.some((i) => input.rules[i]!.level === 1) ? 1 : 2;
    return {
      sku: k.sku, name: k.name, supplier: s?.supplier ?? null, tiers, minDays: s?.minDays ?? null, level, rules, byHand,
      place: placeOf(k, unit), unitKey: unit ? (unit.kind === 'cold_room' ? COLD_ROOM : unit.key) : null, aisle, positive: k.positive,
    };
  };
  const onRack = new Map<string, PrioritySku[]>();
  let coldSeen = false;
  for (const u of norm.units) {
    if (u.kind === 'cold_room') {
      if (coldSeen) continue; // both halves list the same SKUs
      coldSeen = true;
    }
    for (const k of u.skus) {
      const p = consider(k, u, null);
      if (!p) continue;
      skus.push(p);
      if (p.place === 'rack' && isRack(u)) (onRack.get(u.key) ?? onRack.set(u.key, []).get(u.key)!).push(p);
    }
  }
  for (const x of norm.unplaced) {
    const p = consider(x.sku, null, x.aisle);
    if (p) skus.push(p);
  }
  const rankOf = (p: PrioritySku) => (p.tiers.length ? p.tiers.reduce((m, t) => (compareTiers(t, m) < 0 ? t : m)) : '9');
  const PLACES: PriorityPlace[] = ['rack', 'cold_room', 'freezer', 'none']; // the ones that use slots first
  skus.sort((a, b) => a.level - b.level || PLACES.indexOf(a.place) - PLACES.indexOf(b.place) || cmpStr(a.unitKey ?? '￿', b.unitKey ?? '￿') || compareTiers(rankOf(a), rankOf(b)) || cmpStr(a.sku, b.sku));

  // ── SKUs → ranked racks ──
  const pos = new Map(norm.units.map((u, i) => [u.key, i]));
  const byKey = new Map(norm.units.map((u) => [u.key, u]));
  const withStock = (list: PrioritySku[], level?: 1 | 2) => list.filter((p) => p.positive > 0 && (level === undefined || p.level === level));
  const group = (r: PriorityRack) => (r.byHand ? 0 : r.level1 > 0 ? 1 : 2);
  const racks: PriorityRack[] = norm.units
    .filter((u) => isRack(u) && (rackIn.has(u.key) || withStock(onRack.get(u.key) ?? []).length > 0))
    .map((u): PriorityRack => {
      const list = onRack.get(u.key) ?? [];
      const level1 = withStock(list, 1).length;
      const level2 = withStock(list, 2).length;
      const own = level1 > 0 ? level1 : level2;
      return {
        key: u.key, aisle: u.aisle, load: u.load, level1, level2, weight: u.load > 0 ? (own * own) / u.load : 0,
        byHand: rackIn.has(u.key) && !rackOut.has(u.key), status: rackOut.has(u.key) ? 'excluded' : 'no_fit', days: [],
      };
    })
    .sort((a, b) => Number(a.status === 'excluded') - Number(b.status === 'excluded') || group(a) - group(b) || b.weight - a.weight || pos.get(a.key)! - pos.get(b.key)!);

  // ── racks → days ──
  const board = days.map((d) => ({ dow: d.dow, capacity: d.capacity, used: 0, aisles: new Set<string>() }));
  const room = (b: (typeof board)[number]) => b.capacity * OVER - b.used;
  for (const r of racks) {
    if (r.status === 'excluded') continue;
    const fits = board.filter((b) => b.capacity > 0 && r.load <= room(b) + EPS);
    const day = fits.find((b) => b.aisles.has(r.aisle)) ?? fits[0];
    if (day) r.days = [{ dow: day.dow, share: 1 }];
    else if (board.every((b) => r.load > b.capacity * OVER + EPS) && board.reduce((s, b) => s + Math.max(0, room(b)), 0) >= r.load - EPS) {
      // Bigger than any single day: the same person takes it over several days.
      let left = r.load;
      for (const b of board) {
        const part = Math.min(left, Math.max(0, room(b)));
        if (part <= EPS) continue;
        r.days.push({ dow: b.dow, share: part / r.load });
        left -= part;
      }
    }
    if (r.days.length === 0) continue;
    r.status = 'in';
    for (const d of r.days) {
      const b = board.find((x) => x.dow === d.dow)!;
      b.used += r.load * d.share;
      b.aisles.add(r.aisle);
    }
  }

  const status = new Map(racks.map((r) => [r.key, r.status]));
  const levels = ([1, 2] as const).map((level) => {
    const all = new Set<string>();
    const covered = new Set<string>();
    for (const [key, list] of onRack) for (const p of withStock(list, level)) {
      all.add(p.sku);
      if (status.get(key) === 'in') covered.add(p.sku);
    }
    return { level, total: all.size, covered: covered.size };
  });

  return {
    skus,
    racks,
    days: board.map(({ dow, capacity, used }) => ({ dow, capacity, used })),
    levels,
    alert: spreadAlert(racks, levels, onRack, byKey, pos, Math.max(0, ...days.map((d) => d.capacity))),
  };
}

/** "SKUs con prioridad muy separados": why, and at most 10 moves towards racks that already got a day. */
function spreadAlert(racks: PriorityRack[], levels: PriorityList['levels'], onRack: Map<string, PrioritySku[]>, units: Map<string, Unit>, pos: Map<string, number>, dayCapacity: number): PriorityReport['alert'] {
  const l1 = levels.find((l) => l.level === 1)!;
  const missing = l1.total - l1.covered;
  const total = (r: PriorityRack) => r.level1 + r.level2;
  const wasteful = racks.filter((r) => r.status === 'in' && !r.byHand && r.load >= BIG_RACK * dayCapacity && total(r) < FEW * r.load);
  const reasons: string[] = [];
  if (missing > 0) reasons.push(`${missing} de ${l1.total} SKUs de nivel 1 no caben en los días de prioridad.`);
  for (const r of wasteful) reasons.push(`${r.key} usa ${Math.round(r.load)} lugares por ${total(r)} SKUs con prioridad.`);
  if (reasons.length === 0) return null;

  const isWasteful = new Set(wasteful.map((r) => r.key));
  const targets = racks.filter((r) => r.status === 'in' && !isWasteful.has(r.key) && total(r) > 0);
  // First the level 1 products left out (racks with fewer of them first: fewer moves settle the rack),
  // then the ones that make a big rack enter.
  const left = racks.filter((r) => r.status !== 'in' && r.level1 > 0).sort((a, b) => a.level1 - b.level1 || pos.get(a.key)! - pos.get(b.key)!);
  const coveredSkus = new Set(racks.filter((r) => r.status === 'in').flatMap((r) => onRack.get(r.key) ?? []).map((p) => p.sku));
  const sources = [
    ...left.flatMap((r) => (onRack.get(r.key) ?? []).filter((p) => p.level === 1 && p.positive > 0 && !coveredSkus.has(p.sku)).map((p) => ({ r, p }))),
    ...wasteful.flatMap((r) => (onRack.get(r.key) ?? []).filter((p) => p.positive > 0).map((p) => ({ r, p }))),
  ];

  const moves: PriorityMove[] = [];
  const used = new Set<string>();
  const share = (r: PriorityRack) => total(r) / Math.max(1, r.load);
  for (const { r, p } of sources) {
    if (moves.length >= MAX_MOVES) break;
    if (used.has(p.sku)) continue;
    const from = units.get(r.key)!.skus.find((k) => k.sku === p.sku)!;
    const order = targets.filter((t) => t.key !== r.key).sort((a, b) => Number(b.aisle === r.aisle) - Number(a.aisle === r.aisle) || share(b) - share(a) || pos.get(a.key)! - pos.get(b.key)!);
    for (const t of order) {
      const prio = new Set((onRack.get(t.key) ?? []).map((x) => x.sku));
      const swap = units.get(t.key)!.skus
        .filter((k) => k.sku !== null && !prio.has(k.sku) && !used.has(k.sku) && k.temp === from.temp && k.category === from.category)
        .sort((a, b) => (b.tier.rank ?? 99) - (a.tier.rank ?? 99) || cmpStr(a.sku!, b.sku!))[0];
      if (!swap) continue;
      used.add(p.sku);
      used.add(swap.sku!);
      moves.push({ sku: p.sku, name: p.name, from: r.key, to: t.key, swapSku: swap.sku!, swapName: swap.name });
      break;
    }
  }
  return { reasons, moves };
}

export function priorityReport(p: PriorityList): PriorityReport {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    days: p.days.map((d) => ({ ...d, used: r2(d.used) })),
    levels: p.levels,
    racks: p.racks.filter((r) => r.status === 'in').map((r) => ({ key: r.key, days: r.days.map((d) => d.dow), level1: r.level1, level2: r.level2, load: r2(r.load), byHand: r.byHand })),
    alert: p.alert,
  };
}
