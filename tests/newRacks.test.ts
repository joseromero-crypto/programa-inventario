// Racks that appear during a cycle: which ones are new, and the day each one gets.
import { describe, expect, it } from 'vitest';
import type { RoleKey, Unit } from '../src/generator/types';
import { rackChanges } from '../src/lib/plan/newRacks';
import type { ViewSlot, ViewUnit } from '../src/lib/plan/model';

const unit = (key: string, n: number, over: Partial<Unit> = {}): Unit => ({ key, kind: 'shelf', aisle: key.split('-')[0]!, estante: key.split('-')[1] ?? '', skus: [], count: n, looseCount: 0, positiveEst: n, load: n, carnes: false, ...over });
const seen = (unitKey: string, load: number, auto = false): ViewUnit => ({ id: 1, unitKey, unitKind: 'shelf', layer: 'rotation', load, skuCount: load, looseCount: 0, positiveEst: load, walkRank: 0, moved: false, ...(auto ? { auto } : {}) });
const slot = (day: string, role: RoleKey, capacity: number, units: ViewUnit[], extra = false): ViewSlot => ({ week: 1, globalWeek: 1, day, role, capacity, extra, notes: [], units });
const run = (slots: ViewSlot[], units: Unit[], today = '2027-01-05', generatorVersion = 'v2.2.0') => {
  const r = rackChanges({ slots, generatorVersion }, units, [], today);
  return { ...r, add: r.add.map((x) => `${x.unit_key} ${x.day.slice(8)} ${x.role}`) };
};
const none = { add: [], remove: [], noDay: [] };

describe('new racks', () => {
  const slots = [
    slot('2027-01-04', 'lider_am', 50, [seen('A-1', 5)]), slot('2027-01-05', 'lider_am', 50, []),
    slot('2027-01-06', 'lider_am', 50, [seen('A-2', 40)]), slot('2027-01-07', 'lider_pm', 100, [seen('A-3', 50)]), slot('2027-01-08', 'aux_inv', 100, [seen('B-1', 90)]),
  ];
  const old = [unit('A-1', 5), unit('A-2', 40), unit('A-3', 50), unit('B-1', 90)];
  it('nothing changed: nothing to do, also for a rack whose day passed', () => expect(run(slots, old)).toEqual(none));
  it('goes to the chillest day left, never today or before', () => {
    expect(run(slots, [...old, unit('C-1', 20)]).add).toEqual(['C-1 07 lider_pm']); // 70% against 120% and 110%
  });
  it('counts what it has just added', () => {
    expect(run(slots, [...old, unit('C-1', 45), unit('C-2', 8)]).add).toEqual(['C-1 07 lider_pm', 'C-2 06 lider_am']); // 95% + 8 = 103% against 96%
  });
  it('a tie goes to who already walks the aisle, then to the first day', () => {
    const even = [slot('2027-01-06', 'lider_am', 50, [seen('A-2', 10)]), slot('2027-01-07', 'lider_pm', 50, [seen('B-1', 10)])];
    expect(run(even, [...old, unit('B-2', 5), unit('A-1', 0), unit('A-3', 0)].filter((u) => u.key !== 'A-1' && u.key !== 'A-3')).add).toEqual(['B-2 07 lider_pm']);
    expect(run(even, [unit('A-2', 10), unit('B-1', 10), unit('C-1', 5)]).add).toEqual(['C-1 06 lider_am']);
  });
  it('freezers and Carnes stay with aux_inv', () => {
    expect(run(slots, [...old, unit('B09', 5, { kind: 'freezer' }), unit('D-1', 4, { carnes: true })]).add).toEqual(['B09 08 aux_inv', 'D-1 08 aux_inv']);
  });
  it('waits for a rack to have stock, and says when the cycle has no days left', () => {
    expect(run(slots, [...old, unit('C-1', 0)])).toEqual(none);
    expect(run(slots, [...old, unit('C-1', 3)], '2027-01-08')).toEqual({ ...none, noDay: ['C-1'] });
  });
  it('takes back only its own racks that left the sorting before their day', () => {
    const s = [slot('2027-01-05', 'lider_am', 50, [seen('X-1', 5, true)]), slot('2027-01-06', 'lider_am', 50, [seen('X-2', 5, true), seen('A-9', 5)])];
    expect(run(s, [])).toEqual({ ...none, remove: ['X-2'] });
  });
  it("leaves the hubs' sheets alone", () => expect(run(slots, [...old, unit('C-1', 20)], '2027-01-05', 'hoja-1')).toEqual(none));
});
