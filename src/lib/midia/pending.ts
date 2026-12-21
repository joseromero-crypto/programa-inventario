// Mi día › Pendientes (app spec, section 6, screen 2): products of a person's earlier racks with stock
// and still not confirmed. Pure, tested. Only Retool's data counts, whoever confirmed it:
//   * only what had stock on the day the rack was due (Jose, 2026-12-21), so a product that arrived later is
//     never owed. That comes from that day's Registro file; without the file nothing on the rack is marked;
//   * and that hasn't run out since. A product flagged "No está ahí" leaves the list until the next visit;
//   * a product is pending until it has a confirmation from the Monday of the rack's latest visit on;
//   * the list needs data up to the hub's last workday ("yesterday"; on Monday, Friday). Without it
//     nothing is marked as missing;
//   * a rack or the cold room confirmed over several days of a week is only judged after the last one;
//   * what had no stock that day and has it now is `arrived` ("¿Nada que hacer?"): optional, apart from the pending;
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

/** A rack's products that had none on its day and have stock now. Extra work, never owed. */
export interface ArrivedRack { key: string; day: string; items: PendingItem[] }

export interface PendingRack {
  key: string;
  /** The person's latest finished visit to it: the day it was supposed to be confirmed. */
  day: string;
  /** Products of the location, and how many of them have been confirmed since that week. */
  products: number;
  confirmed: number;
  items: PendingItem[];
}

/** What was there on each day: ic_stock_on's answer. */
export interface StockThen { days: string[]; had: [string, string][] }

export type Pending =
  | { state: 'ask'; pairs: [string, string][] } // [day, SKU] to look up before anything can be listed
  | { state: 'none_before' } // no earlier racks in this plan
  | { state: 'no_data' } // the hub has no confirmations
  | { state: 'stale'; through: string; expected: string }
  /** noFile: racks with something unconfirmed whose day has no file. */
  | { state: 'ok'; total: number; racks: PendingRack[]; arrived: ArrivedRack[]; noFile: { day: string; racks: string[] }[] };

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
  /** null = not asked yet. */
  then: StockThen | null;
  flags?: readonly { sku: string; rack: string; due_day: string; open: boolean }[];
  conf: { last_local_date: string | null; rows: readonly (readonly [string, string, ...unknown[]])[] };
}): Pending {
  // Every visit of a location in a week is one job, finished on its last day.
  const jobs = new Map<string, { base: string; first: string; last: string; mine: string | null }>();
  for (const s of a.plan.slots) for (const u of s.units) {
    const base = baseKey(u.unitKey);
    const key = `${s.week}|${base}`;
    const j = jobs.get(key) ?? jobs.set(key, { base, first: s.day, last: s.day, mine: null }).get(key)!;
    if (s.day < j.first) j.first = s.day;
    if (s.day > j.last) j.last = s.day;
    if (s.role === a.role && s.day > (j.mine ?? '')) j.mine = s.day;
  }
  const since = new Map<string, { monday: string; day: string }>(); // location → its latest finished week
  for (const j of jobs.values()) {
    if (j.mine === null || j.last >= a.today) continue;
    const monday = mondayOf(j.first);
    if (monday > (since.get(j.base)?.monday ?? '')) since.set(j.base, { monday, day: j.mine });
  }
  if (since.size === 0) return { state: 'none_before' };

  const through = a.conf.last_local_date;
  if (through === null) return { state: 'no_data' };
  const expected = lastWorkday(a.today, a.workdays);
  if (through < expected) return { state: 'stale', through, expected };

  const confirmed = new Map<string, string>(); // SKU → last day confirmed
  for (const [sku, day] of a.conf.rows) if (day > (confirmed.get(sku) ?? '')) confirmed.set(sku, day);

  const racks: PendingRack[] = [];
  const pairs: [string, string][] = [];
  const noFile = new Map<string, string[]>();
  const files = new Set(a.then?.days);
  const had = new Set(a.then?.had.map(([day, sku]) => `${day}|${sku}`));
  const flagged = (rack: string, day: string, sku: string) => a.flags?.some((f) => f.sku === sku && f.rack === rack && (f.open || f.due_day >= day)) ?? false;
  const arrived: ArrivedRack[] = [];
  const listed = new Set<string>();
  const extra = new Set<string>();
  const done = new Set<string>();
  for (const u of a.units) {
    const base = baseKey(u.key);
    const visit = since.get(base);
    if (visit === undefined || done.has(base)) continue;
    const from = visit.monday;
    done.add(base); // both cold room halves list the same products
    const inside = u.kind === 'cold_room' || u.kind === 'freezer';
    const where = (k: Sku) => (inside ? innerPosition(k, u.kind === 'cold_room') : k.pos?.nivel ? `nivel ${k.pos.nivel}` : '');
    const late: PendingItem[] = [];
    const items = u.skus.flatMap((k): PendingItem[] => {
      const qty = k.sku === null ? undefined : a.stock[k.sku];
      if (k.sku === null || qty === undefined || qty <= 0 || listed.has(k.sku) || (confirmed.get(k.sku) ?? '') >= from || flagged(base, visit.day, k.sku)) return [];
      if (a.then === null) {
        pairs.push([visit.day, k.sku]);
        return [];
      }
      if (!files.has(visit.day)) {
        const list = noFile.get(visit.day) ?? noFile.set(visit.day, []).get(visit.day)!;
        if (!list.includes(base)) list.push(base);
        return [];
      }
      const item = { sku: k.sku, name: k.name, where: where(k), qty, unit: k.unit };
      if (!had.has(`${visit.day}|${k.sku}`)) {
        if (!extra.has(k.sku)) late.push(item);
        extra.add(k.sku);
        return [];
      }
      listed.add(k.sku);
      return [item];
    });
    for (const l of [items, late]) l.sort((x, y) => x.where.localeCompare(y.where, 'es', { numeric: true }) || x.name.localeCompare(y.name, 'es'));
    if (late.length) arrived.push({ key: base, day: visit.day, items: late });
    if (items.length === 0) continue;
    const all = new Set(u.skus.flatMap((k) => (k.sku === null ? [] : [k.sku])));
    racks.push({ key: base, day: visit.day, products: all.size, confirmed: [...all].filter((s) => (confirmed.get(s) ?? '') >= from).length, items });
  }
  if (pairs.length) return { state: 'ask', pairs };
  // On two racks: pending on one of them wins.
  const optional = arrived.map((r) => ({ ...r, items: r.items.filter((i) => !listed.has(i.sku)) })).filter((r) => r.items.length);
  return { state: 'ok', total: listed.size, racks, arrived: optional, noFile: [...noFile].sort(([x], [y]) => (x < y ? -1 : 1)).map(([day, r]) => ({ day, racks: r })) };
}
