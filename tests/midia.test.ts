// Guía de estructura, Mi día's Pendientes and its check marks. Everything here is made up: no real racks.
import { describe, expect, it } from 'vitest';
import { generate, normalize, priorityList, tierSource, type GeneratorInput, type Product, type SortingRow } from '../src/generator';
import { buildStructure } from '../src/lib/estructura/tree';
import { readChecks, writeChecks } from '../src/lib/midia/checks';
import { lastWorkday, pendingFor, type StockThen } from '../src/lib/midia/pending';
import { rule, role } from './generator/helpers';

const products: Product[] = [];
const sorting: SortingRow[] = [];
const stock: Record<string, number> = {};
const put = (sku: string, pos: string, o: { temp?: string; category?: Product['category']; qty?: number | null } = {}) => {
  if (!products.some((p) => p.sku === sku)) products.push({ sku, name: `Producto ${sku}`, barcode: null, unit: 'pz', category: o.category ?? 'abarrotes' });
  const [pasillo = '', estante = '', nivel = ''] = pos.split('/');
  sorting.push({ name: `Producto ${sku}`, barcode: '', pasillo, estante, nivel, temp: o.temp ?? 'Ambiente' });
  if (o.qty !== null) stock[sku] = o.qty ?? 5;
};
put('AAA001', 'XX/1/1');
put('AAA002', 'XX/1/2', { qty: 0 });
put('AAA003', 'XX/1/2', { qty: null }); // never confirmed: quantity unknown
put('AAA004', 'XX/2/10');
put('AAA005', 'XX/2/9');
put('AAA001', 'XX/2/9'); // the same product on two racks
put('AAA006', 'XX'); // only the aisle
put('AAA007', 'YY/1'); // no level
put('AAA008', 'YY/1/1', { temp: '3' }); // a cold product left on a rack
put('AAA009', ''); // no position
put('AAA001', ''); // also without position, but it has a place above
put('AAA010', 'YY/1/1', { temp: '-18' }); // frozen, not in a freezer
put('AAA011', 'NADA/1/1');
put('AAA012', 'FRZ/1/2', { temp: '-18' });
put('AAA013', 'QQ/4/1', { category: 'carnes', temp: '1' });
put('AAA014', 'QQ/4/2', { category: 'carnes', temp: '1' });
put('AAA015', 'YY/1/1', { category: 'fyv' });

const input: GeneratorInput = {
  hub: { hubSlug: 'h', city: 'x', workdays: [1, 2, 3, 4, 5], cycleWeeks: 4, rotationMode: 'physical', walkingOrder: ['YY', 'XX'], sizingBasis: 'positive', priorityDays: [1, 2], coldDays: [3, 4], freezerDays: [5] },
  roles: [role('aux_inv', 100, [1, 2, 3, 4, 5]), role('lider_am', 100, [1, 2, 3, 4, 5])],
  rules: [{ ...rule(1, '^.+$', 'Frescos', 'cold_room'), category: 'carnes' }, rule(2, '^FRZ$', null, 'freezer'), rule(3, '^NADA$', null, 'ignore')],
  sorting, products, stock, cycleStart: '2030-01-07', anchorMonday: '2030-01-07',
  tierRows: ['AAA001', 'AAA002', 'AAA006', 'AAA008', 'AAA009', 'AAA013'].map((sku) => ({ sku, city: 'x', tiers: '0' })).concat([{ sku: 'AAA004', city: 'x', tiers: '1' }]),
  priority: { rules: [{ level: 1, tiers: ['0'], maxDays: null, suppliers: [] }, { level: 2, tiers: ['1'], maxDays: null, suppliers: [] }], picks: [], supply: [] },
};
const norm = normalize({ rules: input.rules, sorting, products, tiers: tierSource(input.hub, input.tierRows), stock, sizingBasis: 'positive', walkingOrder: input.hub.walkingOrder });
const list = priorityList(norm, input.hub, input.roles, input.priority!);
const tree = buildStructure(norm, list, stock);
const aisle = (title: string) => tree.aisles.find((a) => a.title === title)!;

describe('Guía de estructura', () => {
  it('goes aisle → rack → level, in walking order, then the cold room, freezers and what has no place', () => {
    expect(tree.aisles.map((a) => [a.title, a.racks.map((r) => r.title)])).toEqual([
      ['Pasillo YY', ['YY-1']], ['Pasillo XX', ['XX-1', 'XX-2', 'Sin estante']], ['Cuarto frío', ['QQ-4']], ['Congeladores', ['FRZ']],
      ['Sin posición', ['Sin posición en el sorting', 'Congelado sin congelador', 'Código marcado como ignorar']],
    ]);
    expect(aisle('Pasillo XX').racks[1]!.levels.map((l) => [l.title, l.products.map((p) => p.sku)])).toEqual([['Nivel 9', ['AAA001', 'AAA005']], ['Nivel 10', ['AAA004']]]);
    expect(aisle('Pasillo YY').racks[0]!.levels.map((l) => l.title)).toEqual(['Nivel 1', 'Sin nivel']);
    expect(aisle('Congeladores').racks[0]!.levels[0]!.title).toBe('Estante 1, nivel 2');
  });
  it('counts a product once per step, and the cold room once for both halves', () => {
    expect(aisle('Pasillo XX').totals.products).toBe(6);
    expect(aisle('Pasillo XX').racks.map((r) => r.totals.products)).toEqual([3, 3, 1]);
    expect(aisle('Cuarto frío').totals.products).toBe(2);
    expect(tree.totals).toMatchObject({ products: 14, noRack: 1, noPosition: 3 }); // FyV is not here
  });
  it('matches Plan: the catalogue, what has no day, and every location', () => {
    const plan = generate(input);
    const c = plan.report.catalogue!;
    expect(tree.totals.products).toBe(c.total);
    expect(tree.totals.noPosition).toBe(c.total - c.scheduled);
    expect(Object.fromEntries(aisle('Sin posición').racks.map((r) => [r.key, r.totals.products]))).toEqual(Object.fromEntries(c.missing.map((m) => [m.code, m.skus])));
    const racks = new Map(tree.aisles.flatMap((a) => a.racks.map((r) => [r.key, r.totals.products])));
    for (const u of plan.units.filter((x) => x.kind === 'shelf' || x.kind === 'freezer')) expect(racks.get(u.key)).toBe(u.count);
  });
  it('matches the priority racks: level 1 and 2 with stock, cold products told apart', () => {
    const racks = new Map(tree.aisles.flatMap((a) => a.racks.map((r) => [r.key, r.totals])));
    expect(list.racks.length).toBeGreaterThan(0);
    for (const r of list.racks) expect(racks.get(r.key)).toMatchObject({ level1: r.level1, level2: r.level2 });
    expect(tree.onRacks).toEqual({ level1: 1, level2: 1 }); // AAA001 twice = once; AAA002 has no stock
    const cold = aisle('Pasillo YY').racks[0]!.levels.flatMap((l) => l.products).find((p) => p.sku === 'AAA008');
    expect(cold).toMatchObject({ level: 1, confirmedWith: 'frescos' });
  });
  it('says when no stock is known', () => {
    expect(tree.stockKnown).toBe(true);
    expect(buildStructure(norm, list, {}).stockKnown).toBe(false);
  });
});

// Week 1 = Jan 7–11, week 2 = Jan 14–18 (2030, both start on a Monday).
type Slots = Parameters<typeof pendingFor>[0]['plan']['slots'];
const slot = (day: string, r: string, ...keys: string[]) => ({
  day, week: day < '2030-01-14' ? 1 : 2, globalWeek: 1, role: r, capacity: 1, extra: false, notes: [],
  units: keys.map((unitKey) => ({ unitKey })),
}) as unknown as Slots[number];
const ALL_DAYS = Array.from({ length: 14 }, (_, i) => `2030-01-${String(i + 7).padStart(2, '0')}`);
// Unless a test says otherwise, every day has its file and everything had stock.
const everything: StockThen = { days: ALL_DAYS, had: ALL_DAYS.flatMap((d) => products.map((p): [string, string] => [d, p.sku])) };
const ask = (o: { then?: StockThen | null; flags?: Parameters<typeof pendingFor>[0]['flags']; slots: Slots; today: string; through?: string | null; rows?: [string, string][]; role?: string }) => pendingFor({
  plan: { slots: o.slots }, role: o.role ?? 'aux_inv', today: o.today, workdays: [1, 2, 3, 4, 5], units: norm.units, stock, then: o.then === undefined ? everything : o.then, flags: o.flags,
  conf: { last_local_date: o.through === undefined ? lastWorkday(o.today, [1, 2, 3, 4, 5]) : o.through, rows: o.rows ?? [] },
});
const skus = (p: ReturnType<typeof pendingFor>) => (p.state === 'ok' ? p.racks.map((r) => [r.key, r.items.map((i) => i.sku)]) : p.state);

describe('Pendientes', () => {
  const monday = [slot('2030-01-07', 'aux_inv', 'XX-1', 'XX-2'), slot('2030-01-07', 'lider_am', 'YY-1')];
  it('lists products with known stock of earlier racks, once each, with level and quantity', () => {
    const p = ask({ slots: monday, today: '2030-01-08' });
    expect(skus(p)).toEqual([['XX-1', ['AAA001']], ['XX-2', ['AAA005', 'AAA004']]]);
    expect(p).toMatchObject({ total: 3, racks: [{ items: [{ where: 'nivel 1', qty: 5, unit: 'pz' }] }, {}] });
  });
  it('lists only what had stock the day the rack was due, and nothing without that day\'s file', () => {
    const today = '2030-01-08';
    expect(ask({ slots: monday, today, then: null })).toEqual({ state: 'ask', pairs: ['AAA001', 'AAA004', 'AAA005', 'AAA001'].map((s) => ['2030-01-07', s]) });
    const arrivedLater = ask({ slots: monday, today, then: { days: ['2030-01-07'], had: [['2030-01-07', 'AAA005'], ['2030-01-08', 'AAA001']] } });
    expect(skus(arrivedLater)).toEqual([['XX-2', ['AAA005']]]);
    expect(arrivedLater).toMatchObject({ total: 1, noFile: [], arrived: [{ key: 'XX-1', day: '2030-01-07', items: [{ sku: 'AAA001' }] }, { key: 'XX-2', items: [{ sku: 'AAA004' }] }] });
    // Confirmed since: nothing to do there either.
    expect(ask({ slots: monday, today, then: { days: ['2030-01-07'], had: [] }, rows: [['AAA001', '2030-01-07'], ['AAA004', '2030-01-07']] })).toMatchObject({ total: 0, arrived: [{ key: 'XX-2', items: [{ sku: 'AAA005' }] }] });
    expect(ask({ slots: monday, today, then: { days: [], had: [] } })).toEqual({ state: 'ok', total: 0, racks: [], arrived: [], noFile: [{ day: '2030-01-07', racks: ['XX-1', 'XX-2'] }] });
  });
  it('a flagged product leaves that rack, and is asked for again on the next visit once solved', () => {
    const flag = (open: boolean) => [{ sku: 'AAA005', rack: 'XX-2', due_day: '2030-01-07', open }];
    expect(skus(ask({ slots: monday, today: '2030-01-08', flags: flag(true) }))).toEqual([['XX-1', ['AAA001']], ['XX-2', ['AAA004']]]);
    expect(skus(ask({ slots: monday, today: '2030-01-08', flags: flag(false) }))).toEqual([['XX-1', ['AAA001']], ['XX-2', ['AAA004']]]);
    const again = [...monday, slot('2030-01-15', 'aux_inv', 'XX-2')];
    expect(skus(ask({ slots: again, today: '2030-01-16', flags: flag(false) }))).toEqual([['XX-1', ['AAA001']], ['XX-2', ['AAA005', 'AAA004']]]);
    expect(skus(ask({ slots: again, today: '2030-01-16', flags: flag(true) }))).toEqual([['XX-1', ['AAA001']], ['XX-2', ['AAA004']]]);
  });
  it('says which day each rack was due, and how many of its products are confirmed since that week', () => {
    const slots = [...monday, slot('2030-01-15', 'aux_inv', 'XX-2')];
    const rows: [string, string][] = [['AAA001', '2030-01-14'], ['AAA005', '2030-01-08']];
    expect(ask({ slots, today: '2030-01-16', rows })).toMatchObject({ racks: [{ key: 'XX-2', day: '2030-01-15', products: 3, confirmed: 1 }] });
  });
  it("only that person's racks, and never today's", () => {
    expect(skus(ask({ slots: monday, today: '2030-01-08', role: 'lider_am' }))).toEqual([['YY-1', ['AAA007', 'AAA008']]]);
    expect(skus(ask({ slots: monday, today: '2030-01-07' }))).toBe('none_before');
    expect(skus(ask({ slots: monday, today: '2030-01-08', role: 'aux_rec' }))).toBe('none_before');
  });
  it('leave the list when anyone confirms them, also weeks later; a confirmation before that week does not count', () => {
    const rows: [string, string][] = [['AAA001', '2030-01-07'], ['AAA004', '2030-01-16'], ['AAA005', '2030-01-04']];
    expect(skus(ask({ slots: monday, today: '2030-01-17', rows }))).toEqual([['XX-2', ['AAA005']]]);
  });
  it('a rack visited every week is judged on its latest visit', () => {
    const slots = [slot('2030-01-07', 'aux_inv', 'XX-1'), slot('2030-01-14', 'aux_inv', 'XX-1')];
    const rows: [string, string][] = [['AAA001', '2030-01-07']];
    expect(skus(ask({ slots, today: '2030-01-14', rows }))).toEqual([]);
    expect(skus(ask({ slots, today: '2030-01-15', rows }))).toEqual([['XX-1', ['AAA001']]]);
  });
  it('the cold room waits for its second half, and shows the sorting position', () => {
    const slots = [slot('2030-01-09', 'aux_inv', 'Frescos parte 1'), slot('2030-01-10', 'aux_inv', 'Frescos parte 2')];
    expect(skus(ask({ slots, today: '2030-01-10' }))).toBe('none_before');
    const p = ask({ slots, today: '2030-01-11', rows: [['AAA013', '2030-01-09']] });
    expect(skus(p)).toEqual([['Frescos', ['AAA014']]]);
    expect(p).toMatchObject({ racks: [{ items: [{ where: 'QQ-4, nivel 2' }] }] });
  });
  it('marks nothing as missing without the data of the last workday', () => {
    expect(ask({ slots: monday, today: '2030-01-09', through: '2030-01-07' })).toEqual({ state: 'stale', through: '2030-01-07', expected: '2030-01-08' });
    expect(ask({ slots: monday, today: '2030-01-09', through: null })).toEqual({ state: 'no_data' });
    expect(ask({ slots: monday, today: '2030-01-14', through: '2030-01-11' }).state).toBe('ok'); // Monday: Friday's data is the latest there can be
    expect(lastWorkday('2030-01-15', [2, 3, 4, 5])).toBe('2030-01-11'); // a hub without Mondays
  });
});

describe('check marks', () => {
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };
  it('are kept per hub and start clean with a new plan', () => {
    const s = store();
    expect(writeChecks(s, 'a', 1, new Set([10, 11]))).toBe(true);
    expect([...readChecks(s, 'a', 1)]).toEqual([10, 11]);
    expect(readChecks(s, 'b', 1).size).toBe(0);
    expect(readChecks(s, 'a', 2).size).toBe(0);
  });
  it('survive broken or blocked storage', () => {
    const bad = { getItem: () => '{oops', setItem: () => { throw new Error('full'); } };
    expect(readChecks(bad, 'a', 1).size).toBe(0);
    expect(writeChecks(bad, 'a', 1, new Set([1]))).toBe(false);
  });
});
