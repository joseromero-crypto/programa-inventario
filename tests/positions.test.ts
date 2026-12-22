// Possible wrong positions and confirmations saved together. Everything here is made up.
import { describe, expect, it } from 'vitest';
import { deskUse } from '../src/lib/desempeno/desk';
import { nextTo, suggestPositions } from '../src/lib/positions';
import type { ConfRow } from '../supabase/functions/_shared/seguimiento';

type Locations = Parameters<typeof suggestPositions>[0]['locations'];
const sku = (s: string) => ({ sku: s, name: `Producto ${s}` });
const rack = (key: string, skus: string[], kind = 'shelf') => ({ key, kind, aisle: key.split('-')[0], skus: skus.map(sku) });
const D3 = ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'];
const F1 = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'X'];
const locations = { units: [rack('D-3', D3), rack('F-1', F1)], unplaced: [{ sku: sku('L'), code: 'AISLE_ONLY', aisle: 'D' }, { sku: sku('N'), code: 'NO_POSITION', aisle: null }] } as unknown as Locations;
const walk = (day: string, skus: string[], hm = '10:00'): ConfRow[] => skus.map((s) => [s, day, 0, hm]);
const inD3 = (s: string) => [...D3.slice(0, 3), s, ...D3.slice(3)];
const run = (rows: ConfRow[]) => suggestPositions({ rows, locations });

describe('possible wrong positions', () => {
  it('suggests the rack where a product was confirmed on two days', () => {
    expect(run(walk('2030-01-07', inD3('X')))).toEqual([]);
    expect(run([...walk('2030-01-07', inD3('X')), ...walk('2030-01-14', inD3('X'))])).toEqual([
      { sku: 'X', name: 'Producto X', now: ['F-1'], aisle: null, rack: 'D-3', days: 2, who: 0, day: '2030-01-14' },
    ]);
  });
  it('gives a rack to products without estante or without position', () => {
    const twice = (s: string) => run([...walk('2030-01-07', inD3(s)), ...walk('2030-01-08', inD3(s))]).map((x) => [x.sku, x.now, x.aisle, x.rack]);
    expect(twice('L')).toEqual([['L', [], 'D', 'D-3']]);
    expect(twice('N')).toEqual([['N', [], null, 'D-3']]);
  });
  it('says nothing about the rack next to its own', () => {
    expect([nextTo('H-1', 'H-2'), nextTo('B07', 'B08'), nextTo('H-1', 'H-3'), nextTo('H-1', 'G-1'), nextTo('C2-1', 'C3-1'), nextTo('Frescos parte 1', 'H-1')]).toEqual([true, true, false, false, false, false]);
    const near = { ...locations, units: [rack('D-3', D3), rack('D-4', F1)] } as unknown as Locations;
    expect(suggestPositions({ rows: [...walk('2030-01-07', inD3('X')), ...walk('2030-01-08', inD3('X'))], locations: near })).toEqual([]);
  });
  it('drops it when it was later confirmed at its own rack', () => {
    const own = ['F1', 'F2', 'F3', 'X', 'F4', 'F5', 'F6'];
    expect(run([...walk('2030-01-07', inD3('X')), ...walk('2030-01-08', inD3('X')), ...walk('2030-01-09', own)])).toEqual([]);
  });
  it('ignores zeros, what was saved together and what was far apart in time', () => {
    const days = ['2030-01-07', '2030-01-08'];
    const all = (f: (r: ConfRow) => ConfRow) => run(days.flatMap((d) => walk(d, inD3('X')).map(f)));
    expect(all((r) => (r[0] === 'X' ? [r[0], r[1], r[2], r[3], 0] : r))).toEqual([]);
    expect(all((r) => [r[0], r[1], r[2], r[3], 1, 1])).toEqual([]);
    expect(all((r) => (r[0] === 'X' ? [r[0], r[1], r[2], '11:00'] : r))).toEqual([]);
  });
});

describe('Registro de inventario', () => {
  it('adds up what each person saved together, per day', () => {
    const rows: ConfRow[] = [['A', '2030-01-07', 0, '09:00'], ['B', '2030-01-07', 0, '09:10', 1, 1], ['C', '2030-01-07', 0, '09:12', 0, 1], ['D', '2030-01-08', 0, '08:00', 1, 1], ['E', '2030-01-08', 1, '08:00', 0], ['F', '2030-02-01', 1, '08:00', 1, 1], ['G', '2030-01-08', 2, '08:00', 1, 1]];
    const who: [string, null][] = [['aux_inv', null], ['lider_am', null], ['aux_cal', null]]; // Calidad is never listed
    expect(deskUse(rows, who, '2030-01-01', '2030-01-31')).toEqual([{ who: 0, total: 4, n: 3, zeros: 1, days: [
      { day: '2030-01-08', n: 1, zeros: 0, from: '08:00', to: '08:00' }, { day: '2030-01-07', n: 2, zeros: 1, from: '09:10', to: '09:12' }] }]);
  });
});
