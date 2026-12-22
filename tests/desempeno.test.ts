// Desempeño and the recommended capacity. Everything here is made up.
import { describe, expect, it } from 'vitest';
import { deltaLines, deltasBy, deltaShare, totalDeltas, type DeltaGroup } from '../src/lib/desempeno/deltas';
import { confirmedPerDay, perWorkedDay, planStats, recentWindow } from '../src/lib/desempeno/stats';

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
  it('looks at 4 weeks up to yesterday, and never past the data', () => {
    expect(recentWindow('2030-01-29', '2030-01-29')).toEqual({ from: '2030-01-01', to: '2030-01-28' });
    expect(recentWindow('2030-01-29', '2030-01-25')).toEqual({ from: '2030-01-01', to: '2030-01-25' });
    expect(recentWindow('2030-01-29', '2029-12-31')).toBeNull();
    expect(recentWindow('2030-01-29', null)).toBeNull();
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

describe('deltas', () => {
  const g = (o: Partial<DeltaGroup>): DeltaGroup => ({ role: 'aux_inv', name: null, cat: 'fyv', n: 0, diff: 0, more_money: 0, less_money: 0, expected: 0, no_price: 0, ...o });
  it('the % is $ of the differences over the $ expected', () => {
    // Cumbres' FyV on 2026-12-17, as the boss's Sheet shows it: 46.83%.
    expect(deltaShare(g({ more_money: 779.49, less_money: 37148.87, expected: 80983.41 }))).toBeCloseTo(0.4683, 4);
    const t = totalDeltas([g({ n: 60, more_money: 100, less_money: 250, expected: 600 }), g({ n: 40, more_money: 50, expected: 400, no_price: 1 })]);
    expect(deltaLines(t)).toEqual([
      { key: 'more', share: 0.15, money: 150 }, { key: 'less', share: -0.25, money: -250 }, { key: 'all', share: 0.4, money: 400 }, { key: 'net', share: -0.1, money: -100 },
    ]);
    expect(deltaShare(g({ n: 3 }))).toBeNull();
  });
  it('adds up by person or category', () => {
    const list = [g({ n: 1 }), g({ n: 2, cat: 'carnes' }), g({ n: 4, role: 'aux_cal' })];
    expect(deltasBy(list, (x) => x.cat).map((x) => [x.key, x.sum.n])).toEqual([['fyv', 5], ['carnes', 2]]);
    expect(deltasBy(list, (x) => x.role).map((x) => [x.key, x.sum.n])).toEqual([['aux_inv', 3], ['aux_cal', 4]]);
  });
});
