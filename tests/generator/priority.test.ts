// The priority list: rules → SKUs → ranked whole racks → days, and the "muy separados" alert.
import { describe, expect, it } from 'vitest';
import { generate, type PriorityInput, type PriorityRule, type Sku, type Unit } from '../../src/generator';
import { finishUnit } from '../../src/generator/normalize';
import { buildPriority, ruleMatches } from '../../src/generator/layers/priority';
import { contryInput, role } from './helpers';

let n = 0;
const sku = (o: Partial<Sku> & { t0?: boolean; sales?: string } = {}): Sku => {
  const { t0 = false, sales = null, ...rest } = o;
  const id = `S${String(++n).padStart(4, '0')}`;
  return { barcode: id, sku: id, name: id, matchedBy: 'name', unit: 'pz', category: 'abarrotes', temp: 'ambient', tier: { tier0: t0, sales, rank: sales === null ? null : Number(sales) }, positive: 1, ...rest };
};
const rack = (key: string, prio: number, total: number, o: Parameters<typeof sku>[0] = { t0: true }): Unit =>
  finishUnit({ key, kind: 'shelf', aisle: key.split('-')[0]!, estante: key.split('-')[1]!, skus: [...Array.from({ length: prio }, () => sku(o)), ...Array.from({ length: total - prio }, () => sku({ sales: '8' }))] }, 'positive');
const rule = (o: Partial<PriorityRule> = {}): PriorityRule => ({ level: 1, tiers: [], maxDays: null, suppliers: [], ...o });
const TIER0 = rule({ tiers: ['0'] });
const TIER1 = rule({ level: 2, tiers: ['1'] });
const input = (o: Partial<PriorityInput> = {}): PriorityInput => ({ rules: [TIER0], picks: [], supply: [], ...o });
const build = (units: Unit[], p: PriorityInput, ...caps: number[]) => buildPriority({ units, unplaced: [] }, p, caps.map((capacity, i) => ({ dow: i + 1, capacity })));
const placed = (l: ReturnType<typeof build>) => Object.fromEntries(l.racks.map((r) => [r.key, r.status === 'in' ? r.days.map((d) => d.dow) : r.status]));

describe('rules', () => {
  it('need every filter that is set, and an empty rule takes nothing', () => {
    expect(ruleMatches(rule(), ['0'], 'Bimbo', 1)).toBe(false);
    const r = rule({ maxDays: 7, suppliers: ['Guerreros del maíz'] });
    expect(ruleMatches(r, [], 'GUERREROS DEL MAIZ ', 7)).toBe(true);
    expect(ruleMatches(r, [], 'Guerreros del maíz', 8)).toBe(false);
    expect(ruleMatches(r, [], 'Guerreros del maíz', null)).toBe(false); // unknown days never match a limit
    expect(ruleMatches(r, [], null, 3)).toBe(false);
  });
  it('level 1 wins when several rules bring the same SKU; exclusion wins over rules', () => {
    const u = rack('A-1', 2, 2, { t0: true, sales: '1' });
    const [a, b] = u.skus;
    const l = build([u], input({ rules: [TIER1, TIER0], picks: [{ kind: 'sku', key: b!.sku!, mode: 'exclude' }] }), 50);
    expect(l.skus.map((s) => [s.sku, s.level, s.rules])).toEqual([[a!.sku, 1, [0, 1]]]);
  });
});

describe('racks and days', () => {
  it('ranks by priority products² ÷ products with stock, and takes whole racks', () => {
    const l = build([rack('A-1', 2, 10), rack('B-1', 5, 10), rack('C-1', 3, 4)], input(), 15);
    expect(l.racks.map((r) => [r.key, r.weight])).toEqual([['B-1', 2.5], ['C-1', 2.25], ['A-1', 0.4]]);
    expect(placed(l)).toEqual({ 'B-1': [1], 'C-1': [1], 'A-1': 'no_fit' });
    expect(l.days[0]).toEqual({ dow: 1, capacity: 15, used: 14 });
  });
  it('skips a rack that does not fit and tries the next, up to 5% over the day', () => {
    const l = build([rack('A-1', 9, 60), rack('B-1', 8, 46), rack('C-1', 1, 45)], input(), 100);
    expect(placed(l)).toEqual({ 'A-1': 'no_fit', 'B-1': [1], 'C-1': [1] });
    expect(placed(build([rack('A-1', 5, 105)], input(), 100))).toEqual({ 'A-1': [1] });
    expect(placed(build([rack('A-1', 5, 106)], input(), 100))).toEqual({ 'A-1': 'no_fit' });
  });
  it('level 1 racks go before level 2 whatever their weight; hand-picked racks before all', () => {
    const l = build([rack('A-1', 20, 20, { sales: '1' }), rack('B-1', 1, 20), rack('C-1', 0, 20)], input({ rules: [TIER0, TIER1], picks: [{ kind: 'rack', key: 'C-1', mode: 'include' }] }), 100);
    expect(l.racks.map((r) => r.key)).toEqual(['C-1', 'B-1', 'A-1']);
  });
  it('never schedules an excluded rack', () => {
    const l = build([rack('A-1', 5, 5)], input({ picks: [{ kind: 'rack', key: 'A-1', mode: 'exclude' }] }), 100);
    expect(placed(l)).toEqual({ 'A-1': 'excluded' });
    expect(l.levels[0]).toEqual({ level: 1, total: 5, covered: 0 });
  });
  it('splits only a rack bigger than any day, over the priority days', () => {
    const l = build([rack('A-1', 30, 150)], input(), 100, 100);
    expect(l.racks[0]!.days.map((d) => d.dow)).toEqual([1, 2]);
    expect(l.racks[0]!.days.reduce((s, d) => s + d.share, 0)).toBeCloseTo(1, 9);
  });
  it('products without stock, cold or frozen use no slots but stay on the list', () => {
    const u = finishUnit({ key: 'A-1', kind: 'shelf', aisle: 'A', estante: '1', skus: [sku({ t0: true, positive: 0 }), sku({ t0: true, temp: 'cold' })] }, 'positive');
    const l = build([u], input(), 100);
    expect(l.skus.map((s) => s.place).sort()).toEqual(['cold_room', 'rack']);
    expect(l.racks).toEqual([]);
  });
});

describe('alert', () => {
  it('is silent when everything fits well', () => {
    expect(build([rack('A-1', 5, 10)], input(), 100).alert).toBeNull();
  });
  it('names what is left out and suggests at most 10 swaps into racks that have a day', () => {
    const l = build([rack('A-1', 10, 60), ...Array.from({ length: 15 }, (_, i) => rack(`Z-${i + 1}`, 1, 50))], input(), 70);
    expect(l.alert!.reasons[0]).toBe('15 de 25 SKUs de nivel 1 no caben en los días de prioridad.');
    expect(l.alert!.moves).toHaveLength(10);
    expect(l.alert!.moves.every((m) => m.to === 'A-1' && m.from.startsWith('Z-'))).toBe(true);
    expect(new Set(l.alert!.moves.flatMap((m) => [m.sku, m.swapSku])).size).toBe(20);
  });
  it('flags a big rack that enters for a few products', () => {
    expect(build([rack('A-1', 5, 10), rack('B-1', 2, 60)], input(), 100).alert!.reasons).toEqual(['B-1 usa 60 lugares por 2 SKUs con prioridad.']);
  });
});

describe('inside the plan', () => {
  it('is deterministic, and the rules (data) decide what enters', () => {
    const p = generate(contryInput());
    expect(generate(contryInput())).toEqual(p);
    const none = generate(contryInput({ priority: input({ rules: [] }) }));
    expect(none.slots.some((s) => s.items.some((i) => i.layer === 'priority'))).toBe(false);
  });
  it('a split rack adds up to its counts and load each week, and leaves the rotation', () => {
    const base = contryInput();
    const big = generate(base).units.filter((u) => u.kind === 'shelf').sort((a, b) => b.load - a.load)[0]!;
    const cap = big.load * 0.7;
    const p = generate({ ...base, hub: { ...base.hub, priorityDays: [2, 3], coldDays: [4], freezerDays: [5] }, roles: [role('aux_inv', cap * 4, [2, 3, 4, 5]), role('lider_am', 200, [2, 3, 4, 5])], priority: input({ rules: [], picks: [{ kind: 'rack', key: big.key, mode: 'include' }] }) });
    const parts = p.slots.filter((s) => s.week === 1).flatMap((s) => s.items).filter((i) => i.unitKey === big.key);
    expect(parts).toHaveLength(2);
    expect(parts.reduce((s, i) => s + i.load, 0)).toBeCloseTo(big.load, 6);
    expect(parts.reduce((s, i) => s + i.count, 0)).toBe(big.count);
    expect(p.slots.flatMap((s) => s.items).some((i) => i.unitKey === big.key && i.layer === 'rotation')).toBe(false);
  });
});
