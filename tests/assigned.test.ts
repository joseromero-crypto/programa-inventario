// Guía: who has each rack and its last round. Seguimiento: what each person has.
import { describe, expect, it } from 'vitest';
import type { Unit } from '../src/generator/types';
import { assignments, lastRound, shownVisit } from '../src/lib/estructura/assigned';
import type { ViewPlan } from '../src/lib/plan/model';
import { buildTracking, roleLoad } from '../src/lib/seguimiento/data';
import { indexBySku, type ConfRow } from '../supabase/functions/_shared/seguimiento';

const unit = (key: string, skus: string[], kind: Unit['kind'] = 'shelf') =>
  ({ key, kind, aisle: key.split('-')[0], estante: '', skus: skus.map((sku) => ({ sku, name: sku, positive: 1 })), positiveEst: skus.length }) as unknown as Unit;
const S = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${i}`);

const units = [unit('A-1', S('a', 10)), unit('A-10', S('t', 2)), unit('E-5 nivel 1', S('e', 4)), unit('E-5 nivel 2', S('f', 4)), unit('E-5 (sin nivel asignado)', S('g', 1)), unit('Frescos parte 1', S('c', 6), 'cold_room'), unit('Frescos parte 2', S('c', 6), 'cold_room')];
const slot = (day: string, week: number, role: string, keys: string[], extra = false) =>
  ({ week, day, role, extra, notes: [], units: keys.map((unitKey) => ({ id: null, unitKey, unitKind: unitKey.startsWith('F') ? 'cold_room' : 'shelf', positiveEst: 4, walkRank: 0 })) });
const plan = {
  status: 'active', cycleStart: '2026-12-07', cycleWeeks: 4, generatorVersion: 'hoja-1',
  slots: [slot('2026-12-08', 1, 'lider_am', ['A-1', 'E-5 nivel 1', 'GONE-1']), slot('2026-12-22', 3, 'aux_inv', ['A-1', 'E-5 nivel 2']), slot('2026-12-23', 3, 'aux_inv', ['A-10'], true), slot('2026-12-09', 1, 'aux_inv', ['Frescos parte 1']), slot('2026-12-10', 1, 'aux_inv', ['Frescos parte 2'])],
} as unknown as ViewPlan;
const on = (day: string, skus: string[], who = 0): ConfRow[] => skus.map((s) => [s, day, who, '09:00']);
const track = (rows: ConfRow[]) => buildTracking({
  plan, roles: [], units, walkingOrder: [], today: '2026-12-21',
  conf: { last_event_ts: null, last_local_date: '2026-12-18', last_import_at: null, who: [['lider_am', null], ['aux_inv', null]], rows },
  thresholds: { done_ratio: 0.8, late_window_days: 2, moved_threshold: 3, workdays: [1, 2, 3, 4, 5] },
});

describe('last round of a rack', () => {
  const last = (rows: ConfRow[]) => lastRound(units[0]!, indexBySku(rows), 0.8);
  it('is the last day much of it was confirmed, not a loose product after it', () => {
    expect(last([...on('2026-11-24', S('a', 9)), ...on('2026-12-08', S('a', 7), 1), ...on('2026-12-17', ['a1', 'a2'])])).toEqual({ day: '2026-12-08', skus: 7, of: 10, who: 1 });
  });
  it('starts at half of the goal, counts each product once and never a zero', () => {
    expect(last(on('2026-12-08', S('a', 4)))?.skus).toBe(4);
    expect(last(on('2026-12-08', S('a', 3)))).toBeNull();
    expect(last([...on('2026-12-08', S('a', 3)), ...on('2026-12-08', S('a', 3), 1)])).toBeNull();
    expect(last(S('a', 9).map((s) => [s, '2026-12-08', 0, '09:00', 0]))).toBeNull();
  });
});

describe('who has each rack', () => {
  const t = track([]);
  const a = assignments(t, []);
  it('finds the whole rack, its levels and the cold room, never a rack with a longer number', () => {
    expect(a.rack('A-1').map((x) => [x.part, x.unit.key])).toEqual([['', 'A-1']]);
    expect(a.rack('E-5').map((x) => x.part).sort()).toEqual(['Nivel 1', 'Nivel 2', 'Sin nivel']);
    expect(a.coldRoom().map((x) => x.part)).toEqual(['Frescos parte 1', 'Frescos parte 2']);
    expect(a.rack('Z-9')).toEqual([]);
  });
  it('names the next visit, or the last one when all passed', () => {
    expect(shownVisit(a.rack('A-1'), t)).toMatchObject({ next: true, total: 2, visit: { slot: { day: '2026-12-22', role: 'aux_inv' } } });
    expect(shownVisit(a.coldRoom(), t)).toMatchObject({ next: false, visit: { slot: { day: '2026-12-10' } } });
    expect(shownVisit(a.rack('Z-9'), t)).toBeNull();
  });
});

describe('what each person has', () => {
  it('counts racks and products once, without the extra block or places not in the sorting', () => {
    const t = track([]);
    const l = roleLoad(t, 'aux_inv');
    expect([l.units, l.products, l.visits.length]).toEqual([4, 10 + 4 + 6, 4]);
    expect([roleLoad(t, 'lider_am').units, roleLoad(t, 'lider_am').products]).toEqual([2, 14]);
  });
});
