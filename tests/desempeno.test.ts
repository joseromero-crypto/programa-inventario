// Desempeño and the recommended capacity. Everything here is made up.
import { describe, expect, it } from 'vitest';
import { countDeltas, deltaLines, splitDeltas, topDeltas, type DeltaGroup, type DeltaRow } from '../src/lib/desempeno/deltas';
import { periodRange, startedWeeks, type Period } from '../src/lib/desempeno/period';
import { confirmedPerDay, perWorkedDay, planStats, cutAtData } from '../src/lib/desempeno/stats';

const who: [string, string | null][] = [['aux_inv', null], ['lider_am', null], ['extra', 'Alguien']];
const rows = (n: number, day: string, w = 0, from = 0) => Array.from({ length: n }, (_, i) => [`S${from + i}`, day, w, '10:00'] as [string, string, number, string]);

describe('confirmed per day', () => {
  // 2030-01-07 is a Monday.
  const a = { who, roles: ['aux_inv', 'lider_am'], workdays: [1, 2, 3, 4, 5], from: '2030-01-07', to: '2030-01-13' };
  it('counts different SKUs per person and day, and keeps a Saturday only when someone worked it', () => {
    const d = confirmedPerDay({ ...a, rows: [...rows(5, '2030-01-07'), ...rows(3, '2030-01-07'), ...rows(2, '2030-01-12'), ...rows(9, '2030-01-08', 1), ...rows(9, '2030-01-09', 2), ...rows(9, '2030-01-14')] });
    expect(d.get('aux_inv')!.map((x) => [x.day.slice(8), x.n])).toEqual([['07', 5], ['08', 0], ['09', 0], ['10', 0], ['11', 0], ['12', 2]]);
    expect(d.get('lider_am')!.map((x) => x.n)).toEqual([0, 9, 0, 0, 0]);
    expect(d.has('extra')).toBe(false);
  });
  it('the recommendation is the median of worked days only', () => {
    const of = (...ns: number[]) => perWorkedDay(ns.map((n) => ({ day: 'x', n })));
    expect(of(100, 0, 150, 0, 900)).toEqual({ perDay: 150, worked: 3 });
    expect(of(100, 151)).toEqual({ perDay: 126, worked: 2 });
    expect(of(0, 0)).toBeNull();
  });
  it('never looks past the data', () => {
    const r = { from: '2030-01-01', to: '2030-01-28' };
    expect(cutAtData(r, '2030-01-29')).toEqual(r);
    expect(cutAtData(r, '2030-01-25')).toEqual({ from: '2030-01-01', to: '2030-01-25' });
    expect(cutAtData(r, '2029-12-31')).toBeNull();
    expect(cutAtData(r, null)).toBeNull();
  });
});

describe('planned vs confirmed', () => {
  type V = Parameters<typeof planStats>[0][number];
  const v = (day: string, status: string, o: { role?: string; key?: string; est?: number; byRole?: number; extra?: boolean; removed?: boolean } = {}) => ({
    slot: { day, week: 1, role: o.role ?? 'aux_inv', extra: o.extra ?? false },
    unit: { unitKey: o.key ?? `R-${day}-${status}`, positiveEst: o.est ?? 10 },
    result: { status, byRole: o.byRole ?? 0, removed: o.removed ?? false },
  }) as unknown as V;
  it('adds up per person and for the hub; a late rack nobody confirmed is pending', () => {
    const s = planStats([
      v('2030-01-07', 'done', { byRole: 12 }), v('2030-01-07', 'late', { byRole: 8 }), v('2030-01-08', 'overdue', { byRole: 1 }), v('2030-01-08', 'pending'),
      v('2030-01-08', 'other', { role: 'lider_am', byRole: 2 }),
    ], '2030-01-10', '2030-01-09');
    expect(s.byRole.get('aux_inv')).toEqual({ racks: 4, onTime: 1, late: 1, other: 0, pending: 2, products: 40, confirmed: 19 }); // 12 of 10 expected = 10
    expect(s.total).toEqual({ racks: 5, onTime: 1, late: 1, other: 1, pending: 2, products: 50, confirmed: 21 });
  });
  it('leaves out today, days without data, the extra block and racks no longer in the sorting', () => {
    const vs = [v('2030-01-09', 'pending'), v('2030-01-10', 'pending'), v('2030-01-07', 'pending', { extra: true }), v('2030-01-07', 'pending', { removed: true })];
    expect(planStats(vs, '2030-01-10', '2030-01-08').total.racks).toBe(0);
    expect(planStats(vs, '2030-01-10', '2030-01-10').total.racks).toBe(1);
    expect(planStats(vs, '2030-01-10', null).total.racks).toBe(0);
  });
  it("counts the cold room's products once, though both halves list them all", () => {
    const s = planStats([v('2030-01-09', 'done', { key: 'Frescos parte 1', est: 50, byRole: 90 }), v('2030-01-10', 'done', { key: 'Frescos parte 2', est: 50, byRole: 90 })], '2030-01-11', '2030-01-10');
    expect(s.total).toMatchObject({ racks: 2, products: 100, confirmed: 90 });
  });
});

describe('period', () => {
  const p = (o: Partial<Period>): Period => ({ kind: '4s', day: '', from: '', to: '', ...o });
  const c = { start: '2030-01-07', weeks: 4 };
  const t = '2030-01-16'; // Wednesday of week 2
  it('4 weeks, the cycle, a week, a day or a range; never today or later', () => {
    expect(periodRange(p({}), c, t)).toEqual({ from: '2029-12-19', to: '2030-01-15' });
    expect(periodRange(p({ kind: 'ciclo' }), c, t)).toEqual({ from: '2030-01-07', to: '2030-01-15' });
    expect(periodRange(p({ kind: 'ciclo' }), c, '2030-03-01')).toEqual({ from: '2030-01-07', to: '2030-02-03' });
    expect(periodRange(p({ kind: '1' }), c, t)).toEqual({ from: '2030-01-07', to: '2030-01-13' });
    expect(periodRange(p({ kind: '2' }), c, t)).toEqual({ from: '2030-01-14', to: '2030-01-15' });
    expect(periodRange(p({ kind: 'dia', day: '2030-01-08' }), null, t)).toEqual({ from: '2030-01-08', to: '2030-01-08' });
    expect(periodRange(p({ kind: 'rango', from: '2030-01-08', to: '2030-01-20' }), c, t)).toEqual({ from: '2030-01-08', to: '2030-01-15' });
    expect(startedWeeks(c, t)).toEqual([1, 2]);
    expect(startedWeeks(c, '2030-01-14')).toEqual([1]); // its first day has no data yet
  });
  it('says what is wrong with the dates', () => {
    for (const x of [{ kind: 'dia' }, { kind: 'rango', from: '2030-01-08' }, { kind: 'rango', from: '2030-01-09', to: '2030-01-08' }, { kind: 'rango', from: '2029-09-01', to: '2030-01-08' }]) expect(periodRange(p(x), c, t)).toHaveProperty('error');
  });
});

describe('deltas', () => {
  const g = (o: Partial<DeltaGroup>): DeltaGroup => ({ role: 'aux_inv', name: null, cat: 'fyv', n: 0, expected: 0, expected_qty: 0, ...o });
  const row = (sku: string, delta: number, cash: number | null, o: { kg?: boolean; role?: string; cat?: DeltaRow[4] } = {}): DeltaRow => [sku, '2030-01-08', o.role ?? 'aux_inv', null, o.cat ?? 'fyv', delta, o.kg ? 1 : 0, cash, null];
  const d = {
    groups: [g({ n: 60, expected: 600, expected_qty: 150 }), g({ n: 40, cat: 'carnes', expected: 400, expected_qty: 50, role: 'aux_cal' })],
    rows: [row('A', 10, 100), row('B', -5, -250), row('C', -30, -30, { kg: true }), row('D', 5, 50, { cat: 'carnes', role: 'aux_cal' }), row('E', 50, null), row('F', 0.05, 1, { kg: true })],
  };
  it('the % is the difference over what was expected, in $ or in pieces', () => {
    // Cumbres' FyV on 2026-12-17, as the boss's Sheet shows it: 46.83%.
    const boss = { groups: [g({ expected: 80983.41 })], rows: [row('A', 1, 779.49), row('B', -1, -37148.87)] };
    expect(deltaLines(boss, 'money')[2]!.share).toBeCloseTo(0.4683, 4);
    expect(deltaLines(d, 'money').map((l) => [l.key, l.share, l.money])).toEqual([['more', 0.151, 151], ['less', -0.28, -280], ['all', 0.431, 431], ['net', -0.129, -129]]);
    expect(deltaLines(d, 'qty').map((l) => [l.pz, l.kg])).toEqual([[65, 0.05], [-5, -30], [70, 30.05], [60, -29.95]]);
    expect(deltaLines(d, 'qty')[1]!.share).toBeCloseTo(-35 / 200);
    expect(deltaLines({ groups: [g({ n: 3 })], rows: [] }, 'money')[2]).toMatchObject({ share: null, money: 0 });
  });
  it('counts differences, without weighing noise', () => expect(countDeltas(d)).toEqual({ n: 100, diff: 5, noPrice: 1 }));
  it('the top of each line, in the chosen unit', () => {
    const top = (...a: Parameters<typeof topDeltas>) => topDeltas(...a).map((r) => r[0]);
    expect(top(d, 'all', 'money')).toEqual(['B', 'A', 'D', 'C', 'F']);
    expect(top(d, 'less', 'money')).toEqual(['B', 'C']);
    expect(top(d, 'more', 'qty', 2)).toEqual(['E', 'A']);
  });
  it('splits by person or category', () => {
    expect(splitDeltas(d, 'cat').map((x) => [x.cat, countDeltas(x.part).n, x.part.rows.length])).toEqual([['fyv', 60, 5], ['carnes', 40, 1]]);
    expect(splitDeltas(d, 'person').map((x) => [x.role, x.part.rows.length])).toEqual([['aux_inv', 5], ['aux_cal', 1]]);
  });
});
