// What each place of the floor map holds, from the same tree as the Guía de estructura. Pure, tested.
import { placeKey, type LayoutItem } from '../../../supabase/functions/_shared/layout';
import { COLD_ROOM } from '../../generator';
import type { ProductRow, Structure } from '../estructura/tree';
import { outcomeOf, type TrackedVisit, type Tracking } from '../seguimiento/data';
import { addDays, mondayOf } from '../time';
import type { Assigned } from '../estructura/assigned';

export interface LevelProducts { title: string; products: ProductRow[] }
export interface Content { products: number; level1: number; level2: number; levels: LevelProducts[] }
/** Sorting code → its levels, with everything the sorting has there. */
export type Contents = Map<string, { freezer: boolean; levels: LevelProducts[] }>;

export function contentsOf(s: Pick<Structure, 'aisles'>): Contents {
  const out: Contents = new Map();
  for (const a of s.aisles) {
    if (a.kind === 'none') continue;
    for (const r of a.racks) {
      // The plan takes the cold room as one place; here each product is where the sorting has it.
      const code = a.kind === 'cold_room' ? r.key.slice(COLD_ROOM.length + 1) : r.key;
      if (r.noRack || code === '') continue;
      const c = out.get(code) ?? out.set(code, { freezer: a.kind === 'freezer', levels: [] }).get(code)!;
      for (const l of r.levels) {
        const same = c.levels.find((x) => x.title === l.title);
        if (same) same.products.push(...l.products);
        else c.levels.push({ title: l.title, products: [...l.products] });
      }
    }
  }
  return out;
}

const fits = (t: LayoutItem['t'], p: ProductRow) => t === undefined || (t === 'frio') === p.cold;

/** null = its code isn't known, or isn't in the sorting. */
export function contentOf(i: Pick<LayoutItem, 'c' | 't'>, all: Contents): Content | null {
  const c = i.c === undefined ? undefined : all.get(i.c);
  if (!c) return null;
  const levels = c.levels.map((l) => ({ title: l.title, products: l.products.filter((p) => fits(i.t, p)) })).filter((l) => l.products.length > 0);
  const ps = new Map<string, ProductRow>();
  for (const p of levels.flatMap((l) => l.products)) if (!ps.get(p.id)?.counts) ps.set(p.id, p);
  const n = (level: 1 | 2) => [...ps.values()].filter((p) => p.counts && p.level === level).length;
  return { products: ps.size, level1: n(1), level2: n(2), levels };
}

export interface Pending { c: string; t?: 'frio' | 'seco'; freezer: boolean; products: number }

/** Codes with products in the sorting that no place of the map covers, in order. */
export function pendingPlaces(items: readonly LayoutItem[], all: Contents): Pending[] {
  const placed = new Set(items.filter((i) => i.c !== undefined).map(placeKey));
  const out: Pending[] = [];
  for (const [c, { freezer }] of all) {
    if (placed.has(placeKey({ c }))) continue;
    const half = (['seco', 'frio'] as const).filter((t) => placed.has(placeKey({ c, t })));
    const missing: (LayoutItem['t'])[] = half.length === 0 ? [undefined] : (['seco', 'frio'] as const).filter((t) => !half.includes(t));
    for (const t of missing) {
      const products = contentOf({ c, t }, all)!.products;
      if (products > 0) out.push({ c, ...(t ? { t } : {}), freezer, products });
    }
  }
  return out.sort((a, b) => a.c.localeCompare(b.c, 'es', { numeric: true }));
}

/** Up to four steps with about as many places each. Returns the top of each step. */
export function steps(values: number[]): number[] {
  const v = values.filter((n) => n > 0).sort((a, b) => a - b);
  return v.length === 0 ? [] : [...new Set([0.25, 0.5, 0.75, 1].map((q) => v[Math.ceil(q * v.length) - 1]!))];
}

export type WeekState = 'done' | 'todo' | 'missed' | 'none';

/** A place this week. Done only when all its visits of the week are done; a visit still to come goes before one missed. */
export function weekState(list: readonly Assigned[], t: Pick<Tracking, 'today' | 'dataThrough'>): WeekState {
  const from = mondayOf(t.today);
  const to = addDays(from, 6);
  const visits = list.flatMap((a) => a.unit.visits).filter((v: TrackedVisit) => v.slot.day >= from && v.slot.day <= to).map((v) => outcomeOf(v, t)).filter((o) => o !== 'gone');
  if (visits.length === 0) return 'none';
  if (visits.includes('todo')) return 'todo';
  return visits.includes('missed') ? 'missed' : 'done';
}
