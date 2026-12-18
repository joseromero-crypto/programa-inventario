// What the priority list screen shows, computed from the hub's data and the rules being edited. Pure,
// tested: the screen calls evaluate() on every change and only draws the result.
import { normalize, priorityList, tierSource, tierTags, type GeneratorInput, type Normalized, type PriorityList, type PriorityPick, type PriorityRule, type SupplyRow } from '../../generator';
import { compareTiers } from '../../generator/tiers';
import { normalizeName } from '../../generator/match';
import { weekdayOf } from '../dayLabel';

/** Everything read once per visit; the rules and picks are what changes. */
export interface PriorityBase {
  input: GeneratorInput;
  norm: Normalized;
  supply: SupplyRow[];
  /** Options of the selectors, from the products the hub has (FyV excluded). */
  tiers: string[];
  suppliers: { name: string; skus: number }[];
  products: { sku: string; name: string }[];
  racks: string[];
}

export function priorityBase(input: GeneratorInput): PriorityBase {
  const tiers = tierSource(input.hub, input.tierRows);
  const norm = normalize({ rules: input.rules, sorting: input.sorting, products: input.products, tiers, stock: input.stock, sizingBasis: input.hub.sizingBasis, walkingOrder: input.hub.walkingOrder });
  const supply = input.priority?.supply ?? [];
  const bySku = new Map(supply.map((s) => [s.sku, s]));
  const products = new Map<string, string>();
  const tags = new Set<string>();
  const suppliers = new Map<string, { name: string; skus: number }>();
  for (const k of [...norm.units.flatMap((u) => u.skus), ...norm.unplaced.map((x) => x.sku)]) {
    if (k.sku === null || products.has(k.sku)) continue;
    products.set(k.sku, k.name);
    for (const t of tierTags(k)) tags.add(t);
    const name = bySku.get(k.sku)?.supplier;
    if (!name) continue;
    const key = normalizeName(name);
    const s = suppliers.get(key) ?? suppliers.set(key, { name, skus: 0 }).get(key)!;
    s.skus++;
  }
  return {
    input,
    norm,
    supply,
    tiers: [...tags].sort((a, b) => (a === '0' ? -1 : b === '0' ? 1 : compareTiers(a, b))),
    suppliers: [...suppliers.values()].sort((a, b) => a.name.localeCompare(b.name, 'es')),
    products: [...products].map(([sku, name]) => ({ sku, name })).sort((a, b) => a.name.localeCompare(b.name, 'es')),
    racks: norm.units.filter((u) => u.kind === 'shelf' || u.kind === 'aisle_only').map((u) => u.key),
  };
}

export function evaluate(b: PriorityBase, rules: PriorityRule[], picks: PriorityPick[]): PriorityList {
  return priorityList(b.norm, b.input.hub, b.input.roles, { rules, picks, supply: b.supply });
}

/** 'Tier 0 · hasta 7 días · Bimbo, Marinela y 8 más' */
export function ruleText(r: PriorityRule): string {
  const parts: string[] = [];
  if (r.tiers.length) parts.push(`${r.tiers.length === 1 ? 'Tier' : 'Tiers'} ${r.tiers.join(', ')}`);
  if (r.suppliers.length) parts.push(r.suppliers.length <= 2 ? r.suppliers.join(' y ') : `${r.suppliers.slice(0, 2).join(', ')} y ${r.suppliers.length - 2} más`);
  if (r.maxDays !== null) parts.push(`vida mínima hasta ${r.maxDays} ${r.maxDays === 1 ? 'día' : 'días'}`);
  return parts.length ? parts.join(' · ').replace(/^./, (c) => c.toUpperCase()) : 'Sin filtros: elige al menos uno';
}

/** Products or racks matching what was typed: SKU or rack code first, then name. */
export function search(b: PriorityBase, text: string, max = 8): { kind: 'sku' | 'rack'; key: string; label: string }[] {
  const q = normalizeName(text);
  if (q.length < 2) return [];
  const racks = b.racks.filter((k) => normalizeName(k).startsWith(q)).slice(0, max).map((key) => ({ kind: 'rack' as const, key, label: `Estante ${key}` }));
  const words = q.split(' ');
  const hits = b.products.filter((p) => p.sku.toLowerCase().startsWith(q) || words.every((w) => normalizeName(p.name).includes(w)));
  return [...racks, ...hits.slice(0, max).map((p) => ({ kind: 'sku' as const, key: p.sku, label: p.name }))].slice(0, max + 4);
}

/** 'lunes' / 'lunes y martes' */
export const daysText = (days: number[]): string => {
  const names = days.map(weekdayOf);
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
};

/** When each listed SKU is confirmed, in the words the screen uses. */
export function whenText(b: PriorityBase, list: PriorityList): (s: PriorityList['skus'][number]) => string {
  const racks = new Map(list.racks.map((r) => [r.key, r]));
  const { coldDays, freezerDays } = b.input.hub;
  return (s) => {
    if (s.place === 'cold_room') return `se confirma ${daysText(coldDays) || 'con frescos'}`;
    if (s.place === 'freezer') return `se confirma ${daysText(freezerDays) || 'con congeladores'}`;
    if (s.place === 'none') return s.aisle ? `con el pasillo ${s.aisle}` : 'sin posición';
    const r = racks.get(s.unitKey ?? '');
    if (r?.status === 'in') return daysText(r.days.map((d) => d.dow));
    if (r?.status === 'excluded') return 'estante excluido';
    return s.positive > 0 ? 'una vez por ciclo' : 'sin stock';
  };
}

/** A stable text of rules and picks, to tell whether there is something to save. */
export function signature(rules: PriorityRule[], picks: PriorityPick[]): string {
  return JSON.stringify([
    rules.map((r) => [r.level, [...r.tiers].sort(), r.maxDays, [...r.suppliers].sort()]),
    picks.map((p) => `${p.kind}|${p.key}|${p.mode}`).sort(),
  ]);
}
