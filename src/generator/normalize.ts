// Sorting rows → plannable locations (units) + exceptions (spec 4.1, hub-rules 2.4). Pure.
import { compileRules, matchCode, normalizeCode, type LocationRule } from '../lib/locationRules';
import { buildMatcher, normalizeName, type MatchedBy } from './match';
import { COLD_ROOM, splitColdRoom } from './layers/coldRoom';
import { unitComparator } from './order';
import type { PlanException, Product, SizingBasis, Sku, SortingRow, TempClass, TierLookup, Unit, UnitKind } from './types';

export interface NormalizeInput {
  rules: LocationRule[];
  sorting: SortingRow[];
  products: Product[];
  tiers: TierLookup;
  stock: Record<string, number>;
  sizingBasis: SizingBasis;
  walkingOrder: string[];
}

export interface Normalized {
  units: Unit[];
  exceptions: PlanException[];
  /** Products with no location of their own: no position, frozen outside a freezer, sin estante, ignored code. */
  unplaced: { sku: Sku; code: PlanException['code']; aisle: string | null }[];
  /** Codes no rule matches: planned as aisles of their own. */
  specialCodes: { codes: string[]; skus: number };
  positiveRatio: number;
  dropped: { fyv: number; ignored: number };
  /** How sorting rows (FyV excluded) were matched to Masterview. */
  matching: Record<MatchedBy | 'none', number>;
}

export const isFrozen = (temp: string) => Number(String(temp).trim()) < 0;

/** Below this (°C) a product is cold. Bread and others are stored as "24": room temperature. */
const COLD_BELOW = 15;

export function tempClass(temp: string): TempClass {
  const t = String(temp ?? '').trim();
  const n = t === '' ? NaN : Number(t);
  if (Number.isNaN(n)) return 'ambient';
  return n < 0 ? 'frozen' : n < COLD_BELOW ? 'cold' : 'ambient';
}

/** Share of distinct SKUs with a stock record whose last quantity was > 0. Used to size unknown SKUs. */
export function positiveRatio(skus: (string | null)[], stock: Record<string, number>): number {
  let pos = 0;
  let known = 0;
  for (const s of new Set(skus)) {
    if (s === null || !(s in stock)) continue;
    known++;
    if (stock[s]! > 0) pos++;
  }
  return known === 0 ? 1 : pos / known;
}

interface Draft {
  key: string;
  kind: UnitKind;
  aisle: string;
  estante: string;
  skus: Sku[];
  ids: Set<string>;
}

export function finishUnit(d: Omit<Draft, 'ids'>, basis: SizingBasis, loose: { count: number; positive: number } = { count: 0, positive: 0 }): Unit {
  const count = d.skus.length;
  const positiveEst = d.skus.reduce((s, k) => s + k.positive, 0) + loose.positive;
  const carnes = d.skus.filter((k) => k.category === 'carnes').length;
  return {
    key: d.key,
    kind: d.kind,
    aisle: d.aisle,
    estante: d.estante,
    skus: d.skus,
    count,
    looseCount: loose.count,
    positiveEst,
    load: basis === 'catalog' ? count + loose.count : positiveEst,
    carnes: carnes * 2 > count,
  };
}

export function normalize(input: NormalizeInput): Normalized {
  const { compiled } = compileRules(input.rules);
  const match = buildMatcher(input.products);

  const rows = input.sorting
    .map((r) => {
      const m = match(r);
      const barcode = String(r.barcode ?? '').trim();
      // Identity in the plan: the Calii SKU; an unmatched row is known by its name (or barcode).
      const id = m.product?.sku ?? `?${normalizeName(r.name) || barcode}`;
      return { r, barcode, id, product: m.product as Product | null, by: m.by };
    })
    .filter((x) => x.id !== '?');
  const kept = rows.filter((x) => x.product?.category !== 'fyv');
  const matching: Normalized['matching'] = { sku: 0, name: 0, barcode: 0, none: 0 };
  for (const x of kept) matching[x.by ?? 'none']++;
  const ratio = positiveRatio(kept.map((x) => x.product?.sku ?? null), input.stock);

  const drafts = new Map<string, Draft>();
  const exceptions: PlanException[] = [];
  const unplaced: Normalized['unplaced'] = [];
  const special = new Map<string, Set<string>>();
  let cold: Draft | null = null;
  const seen = new Set<string>();
  let ignored = 0;

  const toSku = (x: (typeof kept)[number]): Sku => {
    const sku = x.product?.sku ?? null;
    const q = sku !== null ? input.stock[sku] : undefined;
    return {
      barcode: x.barcode,
      sku,
      name: String(x.r.name ?? '').trim(),
      matchedBy: x.by,
      unit: x.product?.unit ?? null,
      category: x.product?.category ?? null,
      temp: tempClass(x.r.temp),
      tier: sku !== null ? input.tiers(sku) : { tier0: false, sales: null, rank: null },
      positive: q === undefined ? ratio : q > 0 ? 1 : 0,
      pos: { aisle: normalizeCode(x.r.pasillo), estante: String(x.r.estante ?? '').trim(), nivel: String(x.r.nivel ?? '').trim() },
    };
  };
  const exc = (code: PlanException['code'], x: (typeof kept)[number], rawPos: string, unitKey: string | null, aisle: string | null = null) =>
    exceptions.push({ code, barcode: x.barcode, sku: x.product?.sku ?? null, name: String(x.r.name ?? '').trim(), rawPos, owner: 'aux_inv', unitKey, aisle });
  // aisle → its sin-estante rows (no stop of their own: they're confirmed with the aisle's shelves)
  const loose = new Map<string, { x: (typeof kept)[number]; rawPos: string }[]>();
  const put = (d: Draft, x: (typeof kept)[number]) => {
    if (d.ids.has(x.id)) return; // same SKU listed twice on one location
    d.ids.add(x.id);
    d.skus.push(toSku(x));
  };
  const place = (x: (typeof kept)[number], key: string, kind: UnitKind, aisle: string, estante: string) => {
    let d = drafts.get(key);
    if (!d) drafts.set(key, (d = { key, kind, aisle, estante, skus: [], ids: new Set() }));
    put(d, x);
  };

  for (const x of kept) {
    const code = normalizeCode(x.r.pasillo);
    const estante = String(x.r.estante ?? '').trim();
    const rawPos = [code, estante].filter(Boolean).join('-');
    const frozen = isFrozen(x.r.temp);

    if (code === '') {
      const c = frozen ? 'FROZEN_NO_FREEZER' : 'NO_POSITION';
      exc(c, x, '', null);
      unplaced.push({ sku: toSku(x), code: c, aisle: null });
      continue;
    }
    const m = matchCode(code, compiled, x.product?.category ?? null, frozen);
    if (m?.kind === 'ignore') {
      ignored++;
      exc('IGNORED_CODE', x, rawPos, null);
      unplaced.push({ sku: toSku(x), code: 'IGNORED_CODE', aisle: null });
      continue;
    }

    // A code with no rule is an aisle like any other: position C2-2-1 = aisle C2, rack 2, level 1.
    const aisle = m?.unit_key ?? code;
    if (m === null) (special.get(code) ?? special.set(code, new Set()).get(code)!).add(x.id);
    let key: string;
    if (m?.kind === 'cold_room') {
      key = COLD_ROOM;
      cold ??= { key, kind: 'cold_room', aisle: key, estante: '', skus: [], ids: new Set() };
      put(cold, x);
    } else if (m?.kind === 'freezer') {
      key = aisle;
      place(x, key, 'freezer', code, '');
    } else if (frozen) {
      exc('FROZEN_NO_FREEZER', x, rawPos, null);
      unplaced.push({ sku: toSku(x), code: 'FROZEN_NO_FREEZER', aisle: null });
      continue;
    } else if (estante === '') {
      const list = loose.get(aisle) ?? [];
      list.push({ x, rawPos });
      loose.set(aisle, list);
      if (!x.product) exc('NOT_IN_MV', x, rawPos, null, aisle);
      continue;
    } else {
      key = `${aisle}-${estante}`;
      place(x, key, 'shelf', aisle, estante);
    }
    if (!x.product) exc('NOT_IN_MV', x, rawPos, key);
    if (seen.has(x.id)) exc('DUP_POSITION', x, rawPos, key);
    seen.add(x.id);
  }

  // Sin-estante SKUs: spread over the aisle's shelves, by how many SKUs each shelf holds. A SKU that
  // also has a full position is already planned there. An aisle with no shelves keeps one stop.
  const placed = new Set([...drafts.values(), ...(cold ? [cold as Draft] : [])].flatMap((d) => [...d.ids]));
  const share = new Map<string, { count: number; positive: number }>();
  for (const [aisle, rows] of [...loose].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const fresh = rows.filter((r, i) => !placed.has(r.x.id) && rows.findIndex((q) => q.x.id === r.x.id) === i);
    if (fresh.length === 0) continue;
    const shelves = [...drafts.values()].filter((d) => d.kind === 'shelf' && d.aisle === aisle);
    if (shelves.length === 0) {
      for (const r of fresh) place(r.x, `${aisle} (sin estante)`, 'aisle_only', aisle, '');
      for (const r of fresh) exc('AISLE_ONLY', r.x, r.rawPos, `${aisle} (sin estante)`, aisle);
      continue;
    }
    for (const r of fresh) {
      exc('AISLE_ONLY', r.x, r.rawPos, null, aisle);
      unplaced.push({ sku: toSku(r.x), code: 'AISLE_ONLY', aisle });
    }
    const total = shelves.reduce((s, d) => s + d.skus.length, 0);
    const pos = fresh.reduce((s, r) => s + toSku(r.x).positive, 0);
    for (const d of shelves) {
      const w = d.skus.length / total;
      share.set(d.key, { count: fresh.length * w, positive: pos * w });
    }
  }

  const units = [...drafts.values()].map((d) => finishUnit(d, input.sizingBasis, share.get(d.key)));
  if (cold) units.push(...splitColdRoom(finishUnit(cold, input.sizingBasis)));
  units.sort(unitComparator(input.walkingOrder));
  const specialCodes = { codes: [...special.keys()].sort(), skus: [...special.values()].reduce((s, v) => s + v.size, 0) };
  exceptions.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0) || (a.rawPos < b.rawPos ? -1 : a.rawPos > b.rawPos ? 1 : 0) || (a.barcode < b.barcode ? -1 : a.barcode > b.barcode ? 1 : 0));
  unplaced.sort((a, b) => ((a.sku.sku ?? a.sku.name) < (b.sku.sku ?? b.sku.name) ? -1 : 1));
  return { units, exceptions, unplaced, specialCodes, positiveRatio: ratio, dropped: { fyv: rows.length - kept.length, ignored }, matching };
}

/** Fewer frozen products than this on a code are taken as wrong positions, not as a freezer. */
const FROZEN_STOP = 3;

/**
 * Frozen products on a code with no freezer type (NESTLE, CARNES) get a freezer stop of their own, "NESTLE (congelados)",
 * so the plan doesn't skip them. For generated plans only: the hubs' sheets name those places their own way (plan/levels.ts).
 */
export function frozenStops(norm: Normalized, basis: SizingBasis, walkingOrder: string[]): Normalized {
  const byCode = new Map<string, Sku[]>();
  for (const { sku, code } of norm.unplaced) {
    const at = sku.pos?.aisle;
    if (code === 'FROZEN_NO_FREEZER' && at) (byCode.get(at) ?? byCode.set(at, []).get(at)!).push(sku);
  }
  const stops = [...byCode].map(([aisle, list]) => ({ aisle, skus: list.filter((k, i) => k.sku === null || list.findIndex((x) => x.sku === k.sku) === i) })).filter((s) => s.skus.length >= FROZEN_STOP);
  if (stops.length === 0) return norm;
  const codes = new Set(stops.map((s) => s.aisle));
  const units = [...norm.units, ...stops.map(({ aisle, skus }) => finishUnit({ key: `${aisle} (congelados)`, kind: 'freezer', aisle, estante: '', skus }, basis))];
  return {
    ...norm,
    units: units.sort(unitComparator(walkingOrder)),
    unplaced: norm.unplaced.filter((x) => x.code !== 'FROZEN_NO_FREEZER' || !codes.has(x.sku.pos?.aisle ?? '')),
    // rawPos is "code-rack", and a code can have a dash itself
    exceptions: norm.exceptions.filter((e) => e.code !== 'FROZEN_NO_FREEZER' || ![...codes].some((c) => e.rawPos === c || e.rawPos.startsWith(`${c}-`))),
  };
}
