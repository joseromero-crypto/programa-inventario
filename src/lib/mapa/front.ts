// An estante seen from the front: its levels, what has stock on each, and how the 3D view fills them. Pure, tested.
// The sorting has no left-to-right position and no sizes: the order is the list's, and sizes are estimates.
import type { LayoutItem } from '../../../supabase/functions/_shared/layout';
import type { ProductRow } from '../estructura/tree';
import type { Content } from './contents';

export type Stock = 'in' | 'out' | 'unknown';
export const stockOf = (p: Pick<ProductRow, 'qty'>): Stock => (p.qty === null ? 'unknown' : p.qty > 0 ? 'in' : 'out');

export interface FrontRow {
  title: string;
  /** Short name for the row: '3', or '1.2' in a freezer (estante 1, nivel 2). '' = no level. */
  label: string;
  /** 1 = the bottom one. null for a freezer's, or when the level isn't a number. */
  level: number | null;
  products: ProductRow[];
  inStock: number;
}

/** Rows as they are seen: the highest level on top. A freezer's go in order; products with no level, last. */
export function frontOf(c: Pick<Content, 'levels'>, freezer: boolean): FrontRow[] {
  const rows = c.levels.map((l): FrontRow => {
    const nums = l.title === 'Sin nivel' ? [] : [...l.title.matchAll(/(?:nivel|estante) (\S+?)(?=,|$)/gi)].map((m) => m[1]!);
    const n = Number(nums.at(-1));
    return { title: l.title, label: nums.join('.'), level: !freezer && Number.isInteger(n) && n > 0 ? n : null, products: l.products, inStock: l.products.filter((p) => stockOf(p) === 'in').length };
  });
  if (freezer) return rows;
  return [...rows].sort((a, b) => (a.label === '' ? 1 : 0) - (b.label === '' ? 1 : 0) || (b.level ?? -1) - (a.level ?? -1));
}

/** Estimated height in cm, from the content in the name ('680g', '1.5L'). */
export function heightOf(name: string): number {
  const m = /([\d.,]+)\s*(kg|g|ml|l)\b/i.exec(name);
  const v = m ? parseFloat(m[1]!.replace(',', '.')) * (/^(kg|l)$/i.test(m[2]!) ? 1000 : 1) : NaN;
  return Number.isFinite(v) && v > 0 ? Math.max(6, Math.min(30, 2.6 * Math.cbrt(v))) : 14;
}

export interface Face { x: number; w: number; h: number }
const GAP = 0.6;
export const MAX_FACES = 5;

/** A product's fronts in its share of a level: the photo's shape is kept, and it repeats while it fits, up to 5. */
export function facesOf(x: number, width: number, height: number, shape: number): Face[] {
  const room = width - GAP;
  let h = height;
  let w = h * shape;
  if (w > room) { h = Math.max(4, (h * room) / w); w = room; }
  const n = Math.max(1, Math.min(MAX_FACES, Math.floor(room / (w + GAP))));
  const step = Math.min(w + GAP, width / n);
  return Array.from({ length: n }, (_, k) => ({ x: x + width / 2 + (k - (n - 1) / 2) * step, w, h }));
}

/** The side of an estante with more free floor is its front: +1 = right or bottom of the map, -1 = left or top. free: up to where, cm. */
export function facing(i: LayoutItem, items: readonly LayoutItem[]): { side: 1 | -1; free: number } {
  const up = i.h >= i.w;
  const span = (o: LayoutItem) => (up ? { a: o.y, b: o.y + o.h, p: o.x, q: o.x + o.w } : { a: o.x, b: o.x + o.w, p: o.y, q: o.y + o.h });
  const me = span(i);
  const mid = (me.a + me.b) / 2;
  const free = (side: 1 | -1) => {
    let d = 400;
    const near = (edge: number) => { const g = side > 0 ? edge - me.q : me.p - edge; if (g >= -2) d = Math.min(d, Math.max(0, g)); };
    for (const o of items) {
      if (o === i) continue;
      const s = span(o);
      if (o.k === 'rack' || o.k === 'freezer' || o.k === 'x') { if (s.b > me.a + 2 && s.a < me.b - 2) near(side > 0 ? s.p : s.q); }
      else if (o.k === 'room' && mid > s.a && mid < s.b) { near(s.p); near(s.q); }
    }
    return d;
  };
  const [a, b] = [free(1), free(-1)];
  return a >= b ? { side: 1, free: a } : { side: -1, free: b };
}

/** The stretches of a wall from a to b that no door opens. at: where the wall is, on the other axis. */
export function wallParts(horizontal: boolean, at: number, a: number, b: number, doors: readonly LayoutItem[]): [number, number][] {
  let parts: [number, number][] = [[a, b]];
  for (const d of doors) {
    const [p, q, c0, c1] = horizontal ? [d.x, d.x + d.w, d.y, d.y + d.h] : [d.y, d.y + d.h, d.x, d.x + d.w];
    if (at < c0 - 2 || at > c1 + 2 || q - p < 20) continue;
    parts = parts.flatMap(([m, n]): [number, number][] => [[m, Math.min(n, p)], [Math.max(m, q), n]]).filter(([m, n]) => n - m > 1);
  }
  return parts;
}
