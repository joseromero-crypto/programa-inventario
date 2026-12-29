// Histórico: what is saved per day, and the comparison between periods.
import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/lib/supabase', () => ({ supabase: {} }));
import type { DeltaRow } from '../src/lib/desempeno/deltas';
import { historyDays, openCycles } from '../src/lib/historico/save';
import { percentOf, periodsOf, type HistoryRow } from '../src/lib/historico/stats';
import { handleHistory, parseHistory } from '../supabase/functions/_shared/history_handler';

const row = (day: string, assigned: number, done: number, confirmed: number, delta: number | null = 10, start = '2026-12-07', no = 1): HistoryRow => ['h', day, no, start, 4, assigned, done, confirmed, delta];

describe('periods', () => {
  const rows = [row('2026-12-07', 10, 5, 6), row('2026-12-08', 10, 9, 9), row('2026-12-11', 10, 10, 20), row('2026-12-14', 10, 10, 12), row('2026-12-15', 10, 8, 8, null)];
  it('a week that is not over is compared with the same days of the one before', () => {
    const [now, first] = periodsOf(rows, 'semana', '2026-12-16');
    expect(now).toMatchObject({ week: 2, open: true, now: { assigned: 20, done: 18, confirmed: 20, delta: 10 }, before: { assigned: 20, done: 14, confirmed: 15, delta: 20 } });
    expect(first).toMatchObject({ week: 1, open: false, before: null, now: { confirmed: 35 } });
  });
  it('a finished week is compared with the whole one before', () => {
    expect(periodsOf(rows, 'semana', '2026-12-21')[0]).toMatchObject({ open: false, before: { confirmed: 35 } });
  });
  it('cycle over cycle, up to the same day', () => {
    const next = [...rows, row('2027-01-04', 10, 9, 9, 5, '2027-01-04', 2)];
    expect(periodsOf(rows, 'ciclo', '2026-12-16')).toMatchObject([{ cycleNo: 1, week: null, open: true, before: null }]);
    expect(periodsOf(next, 'ciclo', '2027-01-05')).toMatchObject([{ cycleNo: 2, to: '2027-01-31', before: { confirmed: 6 } }, { cycleNo: 1, now: { confirmed: 55 } }]);
    expect(periodsOf(next, 'semana', '2027-01-05')[0]).toMatchObject({ week: 1, cycleNo: 2 });
  });
  it('100 only when nothing is missing', () => {
    expect([percentOf({ assigned: 1000, done: 999 }), percentOf({ assigned: 5, done: 5 }), percentOf({ assigned: 0, done: 0 })]).toEqual([99, 100, null]);
  });
});

describe('what is saved', () => {
  const c = {
    through: '2026-12-08', cycle: { from: '2026-12-07', to: '2027-01-03' },
    people: [{ role: 'aux_inv', days: [{ day: '2026-12-07', confirmed: 6, assigned: 9.996, done: 5, racks: [] }] }],
    others: [{ day: '2026-12-08', confirmed: 3, assigned: 0, done: 0, racks: [] }],
  } as never;
  const d = (day: string, role: string, money: number | null) => ['S', day, role, null, null, 1, 0, money, null] as DeltaRow;
  const priced = [{ role: 'aux_inv', name: null, cat: null, n: 1, expected: 5, expected_qty: 1 }];
  it('each person and day, with the differences in absolute; days without data stay out', () => {
    expect(historyDays(c, { groups: priced, rows: [d('2026-12-07', 'aux_inv', -4), d('2026-12-07', 'aux_inv', 6), d('2026-12-08', 'extra', null), d('2026-12-09', 'aux_inv', 9)] })).toEqual([
      { day: '2026-12-07', role: 'aux_inv', assigned: 10, done: 5, confirmed: 6, delta: 10 }, { day: '2026-12-08', role: 'extra', assigned: 0, done: 0, confirmed: 3, delta: 0 }]);
    expect(historyDays(c, { groups: [], rows: [] }).map((x) => x.delta)).toEqual([null, null]);
  });
  it('the active cycle and the one that just ended, never one replaced over the same days', () => {
    const h = (cycle_start: string) => ({ cycle_start, cycle_weeks: 4 });
    expect(openCycles([h('2027-01-04'), h('2026-12-07'), h('2026-12-14'), h('2026-11-09')], '2027-01-05').map((x) => x.cycle_start)).toEqual(['2027-01-04', '2026-12-07']);
    expect(openCycles([h('2027-01-04'), h('2026-12-07')], '2026-12-30').map((x) => x.cycle_start)).toEqual(['2026-12-07']);
  });
});

describe('ic-history', () => {
  const body = { hub_slug: 'h', cycle_no: 1, cycle_start: '2026-12-07', cycle_weeks: 4, force: false, days: [{ day: '2026-12-07', role: 'aux_inv', assigned: 1, done: 1, confirmed: 1, delta: null }] };
  it('needs the secret and a complete request', async () => {
    const save = vi.fn(async () => ({ ok: true }));
    const call = (raw: string, secret: string | null) => handleHistory(raw, secret, { ingestSecret: 's', save }).then((r) => r.status);
    expect([await call(JSON.stringify(body), null), await call('{}', 's'), await call(JSON.stringify(body), 's')]).toEqual([401, 400, 200]);
    expect(save).toHaveBeenCalledTimes(1);
    expect(parseHistory(JSON.stringify({ ...body, days: [{ ...body.days[0], done: -1 }] }))).toBeNull();
  });
});
