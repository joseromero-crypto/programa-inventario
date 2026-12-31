// Floor map: validation, who may save it, what each place holds, and the editor's operations. Made-up racks.
import { describe, expect, it } from 'vitest';
import { configCall, mayRun, parseConfigRequest } from '../supabase/functions/_shared/config_admin';
import { parseLayout, type LayoutItem } from '../supabase/functions/_shared/layout';
import type { ProductRow, Structure } from '../src/lib/estructura/tree';
import { contentOf, contentsOf, pendingPlaces, steps, weekState } from '../src/lib/mapa/contents';
import { drawMap } from '../src/lib/mapa/draw';
import * as edit from '../src/lib/mapa/edit';
import { facesOf, facing, frontOf, heightOf, wallParts } from '../src/lib/mapa/front';
import { productIn } from '../src/lib/mapa/photos';

const rack = (id: string, c: string | undefined, x: number, y: number, more: Partial<LayoutItem> = {}): LayoutItem => ({ id, k: 'rack', x, y, w: 45, h: 90, ...(c ? { c } : {}), ...more });
const row = [rack('1', 'D-1', 0, 180), rack('2', 'D-2', 0, 90), rack('3', 'D-10', 0, 0)];
const at = (l: LayoutItem[], c: string) => { const i = l.find((x) => x.c === c)!; return [i.x, i.y, i.w, i.h]; };
const all = new Set(['1', '2', '3']);

describe('parseLayout', () => {
  it('keeps only known fields', () => {
    expect(parseLayout({ items: [{ ...row[0], hack: 1, s: 'thick', u: false }] })).toEqual({ items: [row[0]] });
  });
  it.each([
    [{}, 'inválido'], [{ items: [] }, 'vacío'], [{ items: [{ ...row[0], k: 'z' }] }, 'inválida'], [{ items: [row[0], row[0]] }, 'repetida'],
    [{ items: [{ ...row[0], x: 1.5 }] }, 'medida'], [{ items: [{ ...row[0], w: 0 }] }, 'medida'], [{ items: [{ ...row[0], l: 'x'.repeat(41) }] }, 'nombres'],
    [{ items: [row[0], { ...row[1], c: 'D-1' }] }, 'D-1 está dos veces'],
  ])('refuses %j', (v, msg) => expect(parseLayout(v)).toContain(msg));
  it('takes a code twice when each place has its part', () => {
    expect(parseLayout({ items: [rack('1', 'A-5', 0, 0, { t: 'seco' }), rack('2', 'A-5', 90, 0, { t: 'frio' })] })).toBeTypeOf('object');
  });
});

describe('save_layout', () => {
  it("runs with the hub's own PIN, only in its hub", () => {
    expect(mayRun({ role: 'coordinator', hub: 'h' }, 'save_layout', 'h')).toBe(true);
    expect(mayRun({ role: 'coordinator', hub: 'h' }, 'save_layout', 'other')).toBe(false);
  });
  it('is validated and calls the SQL function', () => {
    const r = parseConfigRequest({ action: 'save_layout', hub_slug: 'h', base_version: 2, layout: { items: row } });
    if (typeof r === 'string') throw new Error(r);
    expect(configCall(r, 'me')).toEqual({ fn: 'ic_layout_save', args: { p_hub: 'h', p_base: 2, p_layout: { items: row }, p_actor: 'me' } });
    expect(parseConfigRequest({ action: 'save_layout', hub_slug: 'h', layout: { items: row } })).toContain('Versión');
    expect(parseConfigRequest({ action: 'save_layout', hub_slug: 'h', base_version: 1, layout: { items: [] } })).toContain('vacío');
  });
});

const p = (id: string, o: Partial<ProductRow> = {}): ProductRow => ({ id, sku: id, name: id, unit: 'pz', qty: 1, level: null, counts: false, cold: false, confirmedWith: null, ...o });
const node = (key: string, products: ProductRow[], noRack = false) => ({ key, title: key, noRack, totals: {} as never, levels: [{ key: '', title: 'Nivel 1', totals: {} as never, products }] });
const s = { aisles: [
  { key: 'A', title: '', kind: 'aisle', totals: {} as never, racks: [node('A-5', [p('sal', { level: 1, counts: true }), p('helado', { cold: true })]), node('A (sin estante)', [p('x')], true)] },
  { key: 'Frescos', title: '', kind: 'cold_room', totals: {} as never, racks: [node('Frescos A-5', [p('chorizo', { cold: true }), p('yogur')]), node('Frescos Q-3', [p('queso', { cold: true })]), node('Frescos ', [p('y', { cold: true })])] },
  { key: 'F', title: '', kind: 'freezer', totals: {} as never, racks: [node('B07', [p('pollo', { cold: true })])] },
  { key: '', title: '', kind: 'none', totals: {} as never, racks: [node('NO_POSITION', [p('z')])] },
] } as Pick<Structure, 'aisles'>;

describe('what each place holds', () => {
  const c = contentsOf(s);
  it('joins the cold room into its racks, without what has no rack', () => {
    expect([...c.keys()]).toEqual(['A-5', 'Q-3', 'B07']);
    expect(contentOf({ c: 'A-5' }, c)).toMatchObject({ products: 2, level1: 1, level2: 0 });
    expect(contentOf({ c: 'A-5', t: 'frio' }, c)!.levels[0]!.products.map((x) => x.id)).toEqual(['chorizo', 'yogur']); // by category, not by temperature
    expect(contentOf({ c: 'A-5', t: 'seco' }, c)!.levels[0]!.products.map((x) => x.id)).toEqual(['sal', 'helado']);
    expect(contentOf({ c: 'Q-3' }, c)).toMatchObject({ products: 1 }); // nothing else there
    expect(contentOf({ c: 'Z-1' }, c)).toBeNull();
    expect(contentOf({}, c)).toBeNull();
  });
  it('lists the codes, or the half of a code, that are not on the map', () => {
    const cold = { c: 'A-5', t: 'frio', freezer: false, products: 2 };
    const q = { c: 'Q-3', t: 'frio', freezer: false, products: 1 };
    expect(pendingPlaces([], c)).toEqual([{ c: 'A-5', freezer: false, products: 2 }, cold, { c: 'B07', freezer: true, products: 1 }, q]);
    expect(pendingPlaces([rack('1', 'A-5', 0, 0, { t: 'seco' }), rack('2', 'B07', 0, 0)], c)).toEqual([cold, q]);
    expect(pendingPlaces([rack('1', 'A-5', 0, 0), rack('2', 'B07', 0, 0), rack('3', 'Q-3', 0, 0)], c)).toEqual([cold]);
    expect(pendingPlaces([rack('1', 'A-5', 0, 0), rack('4', 'A-5', 0, 0, { t: 'frio' }), rack('2', 'B07', 0, 0), rack('3', 'Q-3', 0, 0, { t: 'frio' })], c)).toEqual([]);
  });
  it('cuts the values in up to four steps', () => {
    expect(steps([0, 1, 2, 3, 4, 5, 6, 7, 8])).toEqual([2, 4, 6, 8]);
    expect(steps([3, 3])).toEqual([3]);
    expect(steps([0])).toEqual([]);
  });
  it('sums up the week', () => {
    const t = { today: '2030-01-09', dataThrough: '2030-01-08' }; // a Wednesday
    const list = (...v: [string, string][]) => [{ unit: { visits: v.map(([day, status]) => ({ slot: { day }, final: { status, doneOn: null } })) } }] as never;
    expect(weekState(list(['2030-01-14', 'pending']), t)).toBe('none');
    expect(weekState(list(['2030-01-07', 'done']), t)).toBe('done');
    expect(weekState(list(['2030-01-07', 'pending']), t)).toBe('missed');
    expect(weekState(list(['2030-01-07', 'pending'], ['2030-01-10', 'pending']), t)).toBe('todo');
  });
});

describe('editing', () => {
  it('selects the row in aisle mode, one piece otherwise, and walls only in their mode', () => {
    const items = [...row, rack('4', 'D-9', 500, 0, { o: true }), { id: 'w', k: 'room', x: 0, y: 0, w: 900, h: 900 } as LayoutItem];
    expect(edit.selectionOf(items, '1', 'aisle')).toEqual(['1', '2', '3']);
    expect(edit.selectionOf(items, '1', 'piece')).toEqual(['1']);
    expect(edit.selectionOf(items, '4', 'aisle')).toEqual(['4']);
    expect(edit.selectionOf(items, 'w', 'piece')).toEqual([]);
    expect(edit.selectionOf(items, 'w', 'building')).toEqual(['w']);
  });
  it('flips the numbering by number, not by text', () => {
    const f = edit.flip(row, all);
    expect([at(f, 'D-1'), at(f, 'D-2'), at(f, 'D-10')]).toEqual([[0, 0, 45, 90], [0, 90, 45, 90], [0, 180, 45, 90]]);
  });
  it('turns a row as one piece, and four turns bring it back', () => {
    const r = edit.rotate(row, all);
    expect(edit.boxOf(r)).toMatchObject({ y: 113 });
    expect(new Set(r.map((i) => i.y)).size).toBe(1);
    const back = [1, 2, 3].reduce((l) => edit.rotate(l, all), r);
    back.forEach((i, n) => { expect(Math.abs(i.x - row[n]!.x)).toBeLessThanOrEqual(2); expect(Math.abs(i.y - row[n]!.y)).toBeLessThanOrEqual(2); });
  });
  it('a new size keeps the row together', () => {
    const r = edit.resize(row, all, 120, 60);
    expect([at(r, 'D-10'), at(r, 'D-2'), at(r, 'D-1')]).toEqual([[0, 0, 60, 120], [0, 120, 60, 120], [0, 240, 60, 120]]);
  });
  it('keeps a move inside the hub', () => {
    expect(edit.clampStep({ x: 10, y: 10, X: 55, Y: 100 }, { x: 0, y: 0, X: 100, Y: 200 }, -50, 500)).toEqual([-10, 100]);
  });
  it('gives a code once, and it replaces the provisional name', () => {
    expect(edit.setCode(row, '1', 'D-2', undefined)).toBe('D-2 ya está en el mapa.');
    expect(edit.setCode([rack('1', 'A-5', 0, 0, { t: 'seco' }), rack('2', undefined, 0, 0)], '2', 'A-5', undefined)).toBeTypeOf('string');
    const r = edit.setCode([rack('1', 'A-5', 0, 0, { t: 'seco' }), rack('2', undefined, 0, 0, { l: 'Q ?' })], '2', ' A-5 ', 'frio') as LayoutItem[];
    expect(r[1]).toEqual(rack('2', 'A-5', 0, 0, { t: 'frio' }));
    expect((edit.setCode(row, '1', '', undefined) as LayoutItem[])[0]).not.toHaveProperty('c');
  });
  it('adds with a free id, and what it adds can be saved', () => {
    const a = edit.add(row, 'room', 100, 100);
    const b = edit.add(a.items, 'rack', 100, 100, { c: 'Z-1', u: true });
    expect([a.id, b.id]).toEqual(['n1', 'n2']);
    expect(parseLayout({ items: b.items })).toEqual({ items: b.items });
  });
  it('draws names safely', () => {
    const svg = drawMap([rack('1', undefined, 0, 0, { l: '<img src=x>' })], { selected: new Set(), mode: null });
    expect(svg).not.toContain('<img');
    expect(svg).toContain('data-id="1"');
  });
});

describe('front of an estante', () => {
  const p = (id: string, qty: number | null) => ({ id, name: id, qty }) as ProductRow;
  it('goes from the top level down, with what has stock; products with no level go last', () => {
    const rows = frontOf({ levels: [{ title: 'Sin nivel', products: [p('d', 1)] }, { title: 'Nivel 1', products: [p('a', 3), p('b', 0)] }, { title: 'Nivel 10', products: [p('c', null)] }, { title: 'Nivel 2', products: [p('e', -1)] }] }, false);
    expect(rows.map((r) => [r.label, r.level, r.inStock, r.products.length])).toEqual([['10', 10, 0, 1], ['2', 2, 0, 1], ['1', 1, 1, 2], ['', null, 1, 1]]);
  });
  it('a freezer keeps its order and says estante and nivel', () => {
    const rows = frontOf({ levels: [{ title: 'Estante 1, nivel 2', products: [p('a', 1)] }, { title: 'Estante 2, nivel 1', products: [p('b', 1)] }] }, true);
    expect(rows.map((r) => [r.label, r.level])).toEqual([['1.2', null], ['2.1', null]]);
  });
  it('estimates the height from the content', () => {
    expect(heightOf('Agua 1.5L')).toBeCloseTo(29.76, 1);
    expect(heightOf('Salsa 680g')).toBeLessThan(heightOf('Salsa 1kg'));
    expect(heightOf('Elote blanco')).toBe(14);
  });
  it('repeats a product while it fits, up to 5, and never leaves its share of the level', () => {
    for (const [w, h, shape, n] of [[7, 20, 0.3, 1], [86, 20, 0.3, 5], [20, 20, 0.3, 2], [5, 20, 3, 1]] as const) {
      const f = facesOf(10, w, h, shape);
      expect(f).toHaveLength(n);
      expect(Math.min(...f.map((x) => x.x - x.w / 2))).toBeGreaterThanOrEqual(10);
      expect(Math.max(...f.map((x) => x.x + x.w / 2))).toBeLessThanOrEqual(10 + w);
    }
  });
  it('faces the side with more free floor', () => {
    const room: LayoutItem = { id: 'r', k: 'room', x: 0, y: 0, w: 1000, h: 500 };
    const a = rack('a', 'D-1', 100, 100);
    expect(facing(a, [room, a, rack('b', 'E-1', 145, 100)])).toEqual({ side: -1, free: 100 });
    expect(facing(a, [room, a, rack('b', 'E-1', 300, 100)])).toEqual({ side: 1, free: 155 });
  });
  it('a door opens its wall', () => {
    const door: LayoutItem = { id: 'd', k: 'door', x: 100, y: -5, w: 90, h: 14 };
    expect(wallParts(true, 0, 0, 500, [door])).toEqual([[0, 100], [190, 500]]);
    expect(wallParts(true, 300, 0, 500, [door])).toEqual([[0, 500]]);
  });
  it('never says rack', () => {
    const m = drawMap([rack('1', 'D-1', 0, 0), { id: 'x', k: 'x', x: 0, y: 0, w: 200, h: 50, l: 'Rack' }], { selected: new Set(), mode: 'piece' });
    expect(m.replace(/ic-map-rack/g, '')).not.toMatch(/rack/i);
    expect(m).toContain('Estante D-1');
  });
});

describe('a photo from Masterview', () => {
  const photo = (w: number, h: number, paint: (x: number, y: number) => number[]) => Uint8ClampedArray.from(Array.from({ length: w * h }, (_, k) => [...paint(k % w, Math.floor(k / w)), 255]).flat());
  it('is cropped to the product, with its color', () => {
    const px = photo(60, 60, (x, y) => (x >= 10 && x < 30 && y >= 5 && y < 55 ? [200, 0, 0] : [255, 255, 255]));
    expect(productIn(px, 60, 60)).toEqual({ x: 10, y: 5, w: 20, h: 50, color: 'c80000' });
  });
  it('stays whole when it is all white', () => {
    expect(productIn(photo(20, 20, () => [255, 255, 255]), 20, 20)).toMatchObject({ x: 0, y: 0, w: 20, h: 20 });
  });
});
