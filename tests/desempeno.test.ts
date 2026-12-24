// Desempeño and the recommended capacity. Everything here is made up.
import { describe, expect, it } from 'vitest';
import { countDeltas, deltaLines, mergeDeltas, splitDeltas, topDeltas, type DeltaGroup, type DeltaRow } from '../src/lib/desempeno/deltas';
import { monthGrid, periodChoice, periodRanges, tappedRange, toggleWeek, weekAt, type Period } from '../src/lib/desempeno/period';
import { onlyRole, pooled, ranked, sumDays } from '../src/lib/desempeno/compare';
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
  const p = (o: Partial<Period>): Period => ({ by: 'ciclo', weeks: [], dates: '7d', cal: null, ...o });
  const c = { start: '2030-01-07', weeks: 4 };
  const t = '2030-01-23'; // Wednesday of week 3
  it('the cycle or some of its weeks; weeks in a row are one stretch; never today or later', () => {
    expect(periodRanges(p({}), c, t)).toEqual([{ from: '2030-01-07', to: '2030-01-22' }]);
    expect(periodRanges(p({}), c, '2030-03-01')).toEqual([{ from: '2030-01-07', to: '2030-02-03' }]);
    expect(periodRanges(p({ weeks: [2] }), c, t)).toEqual([{ from: '2030-01-14', to: '2030-01-20' }]);
    expect(periodRanges(p({ weeks: [2, 1] }), c, t)).toEqual([{ from: '2030-01-07', to: '2030-01-20' }]);
    expect(periodRanges(p({ weeks: [1, 3] }), c, t)).toEqual([{ from: '2030-01-07', to: '2030-01-13' }, { from: '2030-01-21', to: '2030-01-22' }]);
    expect(periodRanges(p({ weeks: [4] }), c, t)).toEqual([]);
    expect(periodRanges(p({}), null, t)).toEqual([]);
  });
  it('yesterday, 7 days or the calendar', () => {
    expect(periodRanges(p({ by: 'fecha', dates: 'ayer' }), c, t)).toEqual([{ from: '2030-01-22', to: '2030-01-22' }]);
    expect(periodRanges(p({ by: 'fecha' }), null, t)).toEqual([{ from: '2030-01-16', to: '2030-01-22' }]);
    expect(periodRanges(p({ by: 'fecha', dates: 'cal', cal: { from: '2029-12-01', to: '2029-12-05' } }), c, t)).toEqual([{ from: '2029-12-01', to: '2029-12-05' }]);
    expect(periodRanges(p({ by: 'fecha', dates: 'cal' }), c, t)).toEqual([]);
  });
  it('taps: weeks turn on and off, two days in any order', () => {
    expect(toggleWeek([], 2, 3)).toEqual([2]);
    expect(toggleWeek([2], 1, 3)).toEqual([1, 2]);
    expect(toggleWeek([1, 2], 3, 3)).toEqual([]); // all = the whole cycle
    expect(toggleWeek([2], 2, 3)).toEqual([]);
    expect(toggleWeek([], 1, 1)).toEqual([1]);
    expect(tappedRange('2030-01-09', '2030-01-08')).toEqual({ from: '2030-01-08', to: '2030-01-09' });
    expect(tappedRange('2030-01-09', '2030-01-09')).toEqual({ from: '2030-01-09', to: '2030-01-09' });
    expect(tappedRange('2029-09-01', '2030-01-09')).toBeNull();
  });
  it('the calendar has whole weeks from Monday', () => {
    const g = monthGrid('2030-01-22');
    expect([g[0], g[g.length - 1], g.length]).toEqual(['2029-12-31', '2030-02-03', 35]);
    expect(monthGrid('2029-12-15').slice(-1)).toEqual(['2030-01-06']);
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
  it('puts separate weeks together', () => {
    const w = (day: string) => ({ ...d, days: 1, first: day, names: { [day]: 'x' }, fixed: [] });
    const m = mergeDeltas([w('2030-01-08'), w('2030-01-22')]);
    expect([m.days, m.first, countDeltas(m).n, Object.keys(m.names).length]).toEqual([2, '2030-01-08', 200, 2]);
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

describe('compare hubs', () => {
  it('adds up the days of everyone or of one position', () => {
    const days = new Map([['aux_inv', [{ day: '2030-01-07', n: 5 }, { day: '2030-01-08', n: 0 }]], ['lider_am', [{ day: '2030-01-07', n: 3 }]], ['extra', [{ day: '2030-01-06', n: 1 }]]]);
    expect(sumDays(days, '')).toEqual([{ day: '2030-01-06', n: 1 }, { day: '2030-01-07', n: 8 }, { day: '2030-01-08', n: 0 }]);
    expect(sumDays(days, 'aux_inv').map((d) => d.n)).toEqual([5, 0]);
    expect(sumDays(days, 'aux_rec')).toEqual([]);
  });
  it('keeps only one position of the deltas', () => {
    const g = (role: string): DeltaGroup => ({ role, name: null, cat: null, n: 10, expected: 100, expected_qty: 10 });
    const row = (role: string): DeltaRow => ['A', '2030-01-08', role, null, null, 1, 0, 10, null];
    const d = { groups: [g('aux_inv'), g('extra')], rows: [row('aux_inv'), row('extra'), row('extra')], days: 2 };
    expect(onlyRole(d, '')).toBe(d);
    const one = onlyRole(d, 'extra');
    expect([one.days, one.rows.length, countDeltas(one).n]).toEqual([2, 2, 10]);
  });
  it('largest first whatever the sign, no number last', () => {
    expect(ranked([null, 1, -5, 3, null, 0], (x) => x)).toEqual([-5, 3, 1, 0, null, null]);
  });
  it('runs a few at a time and keeps each error in its place', async () => {
    let now = 0, most = 0;
    const out = await pooled([1, 2, 3, 4, 5], 2, async (x) => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 2));
      now--;
      if (x === 3) throw new Error('no');
      return x * 2;
    });
    expect(out.map((x) => (x instanceof Error ? x.message : x))).toEqual([2, 4, 'no', 8, 10]);
    expect(most).toBe(2);
  });
});

describe('the period of Cumplimiento', () => {
  const cycle = { start: '2026-12-07', weeks: 4 };
  const at = (x: Partial<Period>) => periodChoice({ by: 'ciclo', weeks: [], dates: 'hoy', cal: null, ...x }, cycle, '2026-12-23');
  it('is the cycle, one week or one day', () => {
    expect(at({})).toEqual({ kind: 'ciclo' });
    expect(at({ weeks: [3] })).toEqual({ kind: 'semana', range: { from: '2026-12-21', to: '2026-12-27' } });
    expect(at({ by: 'fecha' })).toEqual({ kind: 'dia', range: { from: '2026-12-23', to: '2026-12-23' } });
    expect(at({ by: 'fecha', dates: 'ayer' })).toMatchObject({ range: { from: '2026-12-22' } });
    expect(at({ by: 'fecha', dates: 'cal', cal: { from: '2026-12-30', to: '2026-12-30' } })).toMatchObject({ range: { from: '2026-12-30' } });
  });
  it('opens on the current week, within the cycle', () => {
    expect(['2026-12-01', '2026-12-07', '2026-12-23', '2027-02-01'].map((d) => weekAt(cycle, d))).toEqual([1, 1, 3, 4]);
  });
});
