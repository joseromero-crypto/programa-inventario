// Cumplimiento: products confirmed and assigned per person, by day, week and cycle.
import { describe, expect, it } from 'vitest';
import type { Unit } from '../src/generator/types';
import { addSums, completionOf, sumOf, verdictOf } from '../src/lib/cumplimiento/stats';
import type { RoleRow } from '../src/lib/plan/inputs';
import type { ViewPlan } from '../src/lib/plan/model';
import { buildTracking } from '../src/lib/seguimiento/data';
import type { ConfRow } from '../supabase/functions/_shared/seguimiento';

const S = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${i}`);
const unit = (key: string, skus: string[], kind: Unit['kind'] = 'shelf') =>
  ({ key, kind, aisle: key.split('-')[0], estante: '', skus: skus.map((sku) => ({ sku, name: sku, positive: 1 })), positiveEst: skus.length }) as unknown as Unit;
const units = [unit('A-1', S('a', 10)), unit('B-1', S('b', 10)), unit('Frescos parte 1', S('c', 20), 'cold_room'), unit('Frescos parte 2', S('c', 20), 'cold_room')];
const slot = (day: string, week: number, role: string, keys: string[], extra = false) =>
  ({ week, day, role, extra, notes: [], units: keys.map((unitKey, i) => ({ id: null, unitKey, unitKind: unitKey.startsWith('F') ? 'cold_room' : 'shelf', positiveEst: 10, walkRank: i })) });
const plan = {
  status: 'active', cycleStart: '2026-12-07', cycleWeeks: 4, generatorVersion: 'hoja-1',
  slots: [
    slot('2026-12-08', 1, 'aux_inv', ['A-1']), slot('2026-12-09', 1, 'aux_inv', ['Frescos parte 1']), slot('2026-12-10', 1, 'aux_inv', ['Frescos parte 2']),
    slot('2026-12-15', 2, 'aux_inv', ['A-1', 'GONE-1']), slot('2026-12-15', 2, 'lider_am', ['B-1']), slot('2026-12-15', 2, 'lider_am', ['A-1'], true), slot('2026-12-22', 3, 'aux_inv', ['A-1']),
  ],
} as unknown as ViewPlan;
const roles = [{ role_key: 'aux_inv', label: 'Auxiliar' }, { role_key: 'lider_am', label: 'Líder' }, { role_key: 'aux_cal', label: 'Calidad' }] as RoleRow[];
const on = (day: string, skus: string[], who = 0): ConfRow[] => skus.map((s) => [s, day, who, '09:00']);
const run = (rows: ConfRow[], through: string | null = '2026-12-16', today = '2026-12-17') => completionOf(buildTracking({
  plan, roles, units, walkingOrder: [], today,
  conf: { last_event_ts: null, last_local_date: through, last_import_at: null, who: [['aux_inv', null], ['lider_am', null], ['extra', 'Ana']], rows },
  thresholds: { done_ratio: 0.8, late_window_days: 2, moved_threshold: 3, workdays: [1, 2, 3, 4, 5] },
}));
const aux = (c: ReturnType<typeof run>) => c.people.find((p) => p.role === 'aux_inv')!;

describe('cumplimiento', () => {
  it('separates everything confirmed from what was assigned', () => {
    const d = aux(run([...on('2026-12-08', S('a', 7)), ...on('2026-12-08', S('z', 5))])).days[0]!;
    expect([d.confirmed, d.done, d.assigned]).toEqual([12, 7, 10]);
  });
  it('counts a product once a day, and a zero as work but not as done', () => {
    const d = aux(run([...on('2026-12-08', ['a0', 'a0']), ['a1', '2026-12-08', 0, '09:00', 0]])).days[0]!;
    expect([d.confirmed, d.done]).toEqual([2, 1]);
  });
  it("never credits another person's work, and says when the rack was done by someone else", () => {
    const c = run(on('2026-12-08', S('a', 10), 2));
    expect(aux(c).days[0]).toMatchObject({ confirmed: 0, done: 0, racks: [{ key: 'A-1', byOther: true }] });
    expect(sumOf(c.others).confirmed).toBe(10);
  });
  it('fills the halves of the cold room in order, without counting twice', () => {
    const c = run(on('2026-12-09', S('c', 14)));
    expect(aux(c).days.slice(1, 3).map((d) => d.done)).toEqual([10, 4]);
  });
  it('adds up a week and the cycle, from the days with data', () => {
    const c = run([...on('2026-12-08', S('a', 10)), ...on('2026-12-15', S('a', 4)), ...on('2026-12-15', S('b', 9), 1)]);
    const week = { from: '2026-12-14', to: '2026-12-20' };
    expect(sumOf(aux(c).days, week)).toEqual({ confirmed: 4, assigned: 10, done: 4 });
    expect(sumOf(aux(c).days)).toEqual({ confirmed: 14, assigned: 40, done: 14 });
    expect(aux(c).cycleAssigned).toBe(50);
    expect(addSums(c.people.map((p) => sumOf(p.days, week)))).toEqual({ confirmed: 13, assigned: 20, done: 13 });
    expect(c.people.map((p) => p.role)).toEqual(['aux_inv', 'lider_am']); // Calidad has nothing to show
  });
  it('leaves out days without data, and takes today once its file is loaded', () => {
    const last = (through: string | null, today: string) => { const c = run([], through, today); return [c.through, aux(c).days.at(-1)?.day]; };
    expect(last(null, '2026-12-22')).toEqual([null, undefined]);
    expect(last('2026-12-21', '2026-12-22')).toEqual(['2026-12-21', '2026-12-15']);
    expect(last('2026-12-22', '2026-12-22')).toEqual(['2026-12-22', '2026-12-22']);
  });
  it('compares what is done with the whole week and the whole cycle, also the days to come', () => {
    const c = run([...on('2026-12-08', S('a', 10)), ...on('2026-12-08', S('c', 5))], '2026-12-08', '2026-12-09');
    expect(sumOf(aux(c).planned, { from: '2026-12-07', to: '2026-12-13' })).toEqual({ confirmed: 15, assigned: 30, done: 15 }); // 5 ahead of their day
    expect(sumOf(aux(c).planned)).toMatchObject({ assigned: 50, done: 15 });
    expect(sumOf(aux(c).days)).toMatchObject({ assigned: 10, done: 10 });
  });
  it('judges with the goal of the hub', () => {
    expect([verdictOf({ assigned: 10, done: 8 }, 0.8), verdictOf({ assigned: 10, done: 7 }, 0.8), verdictOf({ assigned: 0, done: 0 }, 0.8)]).toEqual(['met', 'short', 'none']);
  });

  // Aisle L: two racks of 10 + 1.5 sin estante each. The products L1-L3 have no rack.
  describe('sin estante', () => {
    const racks = [unit('L-1', S('p', 10)), unit('L-2', S('q', 10))];
    const visit = (day: string, week: number, role: string, keys: string[], extra = false) => {
      const x = slot(day, week, role, keys, extra);
      return { ...x, units: x.units.map((u) => ({ ...u, positiveEst: 11.5, looseCount: 1.5 })) };
    };
    const track = (slots: unknown[], rows: ConfRow[]) => buildTracking({
      plan: { ...plan, slots } as unknown as ViewPlan, roles, units: racks, loose: new Map([['L', ['L1', 'L2', 'L3']]]), walkingOrder: [], today: '2026-12-17',
      conf: { last_event_ts: null, last_local_date: '2026-12-16', last_import_at: null, who: [['aux_inv', null], ['lider_am', null]], rows },
      thresholds: { done_ratio: 0.8, late_window_days: 2, moved_threshold: 3, workdays: [1, 2, 3, 4, 5] },
    });
    const week = (rows: ConfRow[], slots: unknown[] = [visit('2026-12-08', 1, 'aux_inv', ['L-1']), visit('2026-12-09', 1, 'aux_inv', ['L-2'])]) => aux(completionOf(track(slots, rows))).days.map((d) => d.done);
    const all = [...on('2026-12-08', S('p', 10)), ...on('2026-12-09', S('q', 10))];
    it('confirmed by the person of the aisle, they reach the whole task', () => {
      expect(week(all)).toEqual([10, 10]);
      expect(week([...all, ...on('2026-12-08', ['L1', 'L2', 'L3'])])).toEqual([11.5, 11.5]);
      expect(week([...all, ...on('2026-12-08', ['L1', 'L1'])])).toEqual([11, 10]); // once each
    });
    it('not by someone else, in zero, after the window, or in an aisle they do not visit', () => {
      expect(week([...all, ...on('2026-12-08', ['L1', 'L2', 'L3'], 1)])).toEqual([10, 10]);
      expect(week([...all, ['L1', '2026-12-08', 0, '09:00', 0]])).toEqual([10, 10]);
      expect(week([...all, ...on('2026-12-15', ['L1', 'L2'])]).slice(0, 2)).toEqual([10, 10]);
      expect(week(on('2026-12-08', ['L1', 'L2', 'L3']), [visit('2026-12-08', 1, 'lider_am', ['L-1'])])).toEqual([0]);
    });
    it('a rack twice in the week counts them once, and the bloque extra takes none', () => {
      const twice = [visit('2026-12-08', 1, 'aux_inv', ['L-1'], true), visit('2026-12-08', 1, 'aux_inv', ['L-1']), visit('2026-12-09', 1, 'aux_inv', ['L-1'])];
      expect(week([...on('2026-12-08', S('p', 10)), ...on('2026-12-08', ['L1', 'L2'])], twice)).toEqual([11.5, 0.5]);
    });
    it('they can complete the goal of a rack', () => {
      const v = (rows: ConfRow[]) => track([visit('2026-12-08', 1, 'aux_inv', ['L-1'])], rows).visits[0]!.result;
      expect(v(on('2026-12-08', S('p', 9)))).toMatchObject({ status: 'done', target: 8 });
      expect(v([...on('2026-12-08', S('p', 7))])).toMatchObject({ status: 'overdue' });
      expect(v([...on('2026-12-07', S('p', 7)), ...on('2026-12-08', ['L1', 'L2'])])).toMatchObject({ status: 'done', byRole: 8.5, doneOn: '2026-12-08' });
    });
  });
});
