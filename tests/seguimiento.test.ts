// Phase 3: week labels, matching confirmations to visits, and the weekly close (pure parts).
import { describe, expect, it } from 'vitest';
import { cycleDays, cycleName, cycleWeekOf, dayInWeek, dayName, dayShort, dayTitle } from '../src/lib/dayLabel';
import { addWorkdays, cycleCoverage, matchVisit, indexBySku, targetFor, type ConfRow, type MatchConfig, type Visit, type Who } from '../supabase/functions/_shared/seguimiento';
import { computeClose, type CloseInput, type CloseSlot, type CurrentUnit } from '../supabase/functions/_shared/week_close';
import { applyPayload, closeInput, parseCloseRequest, previewBody } from '../supabase/functions/_shared/close_admin';

const cycle = { cycleStart: '2026-11-09', cycleWeeks: 4 };

describe('day labels', () => {
  it('name days by cycle week and weekday until launch', () => {
    expect(dayName('2026-11-17', cycle)).toBe('Semana 2 · martes');
    expect(dayName('2026-11-12', cycle)).toBe('Semana 1 · jueves');
    expect(dayTitle('2026-11-12', cycle, '2026-11-12')).toBe('Hoy · Semana 1 · jueves');
    expect(dayInWeek('2026-11-18')).toBe('miércoles');
    expect(cycleName(cycle)).toBe('4 semanas (Semana 1 a 4)');
  });
  it('show the real date outside the cycle', () => {
    expect(dayName('2026-11-06', cycle)).toBe('vie 6 nov · antes de la Semana 1');
    expect(dayName('2026-12-07', cycle)).toBe('lun 7 dic · después del ciclo');
    expect(cycleWeekOf(cycle, '2026-12-06')).toBe(4);
    expect(cycleWeekOf(cycle, '2026-12-07')).toBeNull();
  });
  it('have a short form for notes', () => {
    expect(dayShort('2026-11-17', cycle)).toBe('S2 martes');
    expect(dayShort('2026-11-17', cycle, 'fecha')).toBe('mar 17 nov');
  });
  it('offer every Monday to Friday, also for a hub that skips Mondays, plus any other planned day', () => {
    const days = cycleDays({ cycleStart: '2026-11-09', cycleWeeks: 2 }, ['2026-11-10', '2026-11-14']);
    expect(days).toHaveLength(11);
    expect(days[0]).toBe('2026-11-09');
    expect(days).toContain('2026-11-14');
    expect(days).not.toContain('2026-11-15');
  });
  it('switch to calendar dates with one setting', () => {
    expect(dayName('2026-11-17', cycle, 'fecha')).toBe('mar 17 nov');
    expect(dayInWeek('2026-11-17', 'fecha')).toBe('mar 17 nov');
    expect(dayTitle('2026-11-17', cycle, '2026-11-17', 'fecha')).toBe('Hoy · mar 17 nov');
    expect(cycleName(cycle, 'fecha')).toBe('4 semanas desde lun 9 nov');
  });
});

// Contry works Tue–Fri.
const WORKDAYS = [2, 3, 4, 5];
const who: Who[] = [{ role: 'aux_inv', name: null }, { role: 'lider_am', name: null }, { role: 'extra', name: 'Daniel Cuellar' }];
const cfg = (dataThrough: string | null, today = '2026-11-20'): MatchConfig => ({ doneRatio: 0.8, lateWindowDays: 2, workdays: WORKDAYS, today, dataThrough });
const skus10 = Array.from({ length: 10 }, (_, i) => `AAA${String(i).padStart(3, '0')}`);
const conf = (n: number, day: string, w: number, from = 0): ConfRow[] => skus10.slice(from, from + n).map((s) => [s, day, w, '10:00']);
const visit: Visit = { id: 1, day: '2026-11-11', week: 1, role: 'aux_inv', unitKey: 'G-1', positiveEst: 10 };
const m = (rows: ConfRow[], c = cfg('2026-11-20')) => matchVisit(visit, skus10, indexBySku(rows), who, c);

describe('matching', () => {
  it('target is 80% of the SKUs expected with stock, capped at the SKUs on the location', () => {
    expect(targetFor(10, 10, 0.8)).toBe(8);
    expect(targetFor(46, 60, 0.8)).toBe(37);
    expect(targetFor(70, 10, 0.8)).toBe(8);
    expect(targetFor(0, 5, 0.8)).toBe(4);
  });
  it('late window counts hub workdays (Fri + 2 → Wed for a Tue–Fri hub)', () => {
    expect(addWorkdays('2026-11-13', 2, WORKDAYS)).toBe('2026-11-18');
    expect(addWorkdays('2026-11-11', 2, WORKDAYS)).toBe('2026-11-13');
  });
  it('done on the day, or earlier in the same week', () => {
    expect(m(conf(8, '2026-11-11', 0)).status).toBe('done');
    expect(m(conf(8, '2026-11-10', 0)).status).toBe('done');
    expect(m(conf(8, '2026-11-11', 0)).doneOn).toBe('2026-11-11');
  });
  it('a confirmation of 0 does not count, unless the product is also confirmed with units', () => {
    const zero = conf(3, '2026-11-11', 0, 7).map(([s, d, w, h]): ConfRow => [s, d, w, h, 0]);
    const r = m([...conf(7, '2026-11-11', 0), ...zero]);
    expect([r.status, r.byRole, r.byAnyone, r.zeros, r.people[0]!.skus]).toEqual(['overdue', 7, 7, 3, 7]);
    const again = m([...conf(7, '2026-11-11', 0), ...zero, ...conf(1, '2026-11-11', 0, 7)]);
    expect([again.status, again.byAnyone, again.zeros]).toEqual(['done', 8, 2]);
  });
  it('late within the window, other role, coordinator', () => {
    expect(m(conf(8, '2026-11-13', 0)).status).toBe('late');
    expect(m(conf(8, '2026-11-11', 1)).status).toBe('other');
    const r = m([...conf(4, '2026-11-11', 0), ...conf(4, '2026-11-12', 2, 4)]);
    expect(r.status).toBe('other');
    expect(r.people.map((p) => [p.who, p.skus])).toEqual([[0, 4], [2, 4]]);
  });
  it('a little help from another role still counts as the assigned role', () => {
    const r = m([...conf(7, '2026-11-11', 0), ...conf(1, '2026-11-10', 1, 7)]);
    expect(r.status).toBe('done');
    expect(m([...conf(7, '2026-11-12', 0), ...conf(1, '2026-11-10', 1, 7)]).status).toBe('late');
  });
  it('a confirmation after the window or in the week before does not count', () => {
    expect(m(conf(8, '2026-11-17', 0)).status).toBe('overdue');
    expect(m(conf(8, '2026-11-06', 0)).status).toBe('overdue');
  });
  it('never says late for a day the data does not cover yet', () => {
    const r = m([], cfg('2026-11-10', '2026-11-12'));
    expect(r.status).toBe('pending');
    expect(r.awaitingData).toBe(true);
    expect(m([], cfg('2026-11-12', '2026-11-16')).status).toBe('pending'); // window ends Fri 13, data only to Thu 12
    expect(m([], cfg('2026-11-13', '2026-11-16')).status).toBe('overdue');
  });
  it('a location missing from the sorting is flagged, not late', () => {
    const r = matchVisit(visit, [], new Map(), who, cfg('2026-11-20'));
    expect(r).toMatchObject({ status: 'pending', removed: true });
  });
  it('cycle coverage counts anyone, extra included', () => {
    const units = new Map([['G-1', skus10.slice(0, 5)], ['G-2', skus10.slice(5)]]);
    const rows = [...conf(3, '2026-11-10', 2), ['ZZZ999', '2026-11-10', 0, '09:00'] as ConfRow, ...conf(10, '2026-11-01', 0)];
    expect(cycleCoverage(units, rows, '2026-11-09', '2026-12-06')).toEqual({ records: 4, confirmed: 4, inSorting: 10, confirmedInSorting: 3 });
  });
});

// ───────────── weekly close ─────────────

let nextId = 100;
const unit = (unitKey: string, layer = 'rotation', load = 10) => ({ id: nextId++, unitKey, unitKind: 'shelf', layer, load, skuCount: 10, looseCount: 0, positiveEst: load, walkRank: Number(unitKey.replace(/\D/g, '')) || 0 });
const cur = (key: string, skus: string[], load = 10): CurrentUnit => ({ key, kind: 'shelf', skus, load, count: skus.length, looseCount: 0, positiveEst: load, walkRank: Number(key.replace(/\D/g, '')) || 0 });
const sk = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${String(i).padStart(3, '0')}`);

function closeFixture(): CloseInput {
  nextId = 100;
  // Week 1 (Nov 10–13) is over; today is Sat Nov 14. Week 2 has two roles with room.
  const slots: CloseSlot[] = [
    { id: 1, week: 1, day: '2026-11-10', role: 'aux_inv', capacity: 50, extra: false, units: [unit('A1'), unit('A2')] },
    { id: 2, week: 1, day: '2026-11-11', role: 'lider_am', capacity: 50, extra: false, units: [unit('B1')] },
    { id: 3, week: 2, day: '2026-11-17', role: 'aux_inv', capacity: 50, extra: false, units: [unit('A3'), unit('T1', 'tier_weekly'), unit('GONE1')] },
    { id: 4, week: 2, day: '2026-11-18', role: 'lider_am', capacity: 50, extra: false, units: [unit('B2')] },
    { id: 5, week: 3, day: '2026-11-24', role: 'aux_inv', capacity: 50, extra: false, units: [unit('A4'), unit('T2', 'rotation', 8)] },
    { id: 6, week: 3, day: '2026-11-25', role: 'lider_am', capacity: 50, extra: false, units: [] },
  ];
  const current = [cur('A1', sk('A1-', 10)), cur('A2', sk('A2-', 30)), cur('B1', sk('B1-', 10)), cur('A3', sk('A3-', 10)), cur('T1', sk('T1-', 10)),
    cur('B2', sk('B2-', 10)), cur('A4', sk('A4-', 10)), cur('NEW9', sk('N9-', 5), 5), cur('T2', sk('T2-', 10), 8)];
  // A1 done by aux_inv; A2 done too (its 10 original SKUs → target 8 of positiveEst 10), then 20 SKUs moved in; B1 missed.
  const events: ConfRow[] = [...sk('A1-', 9).map((s): ConfRow => [s, '2026-11-10', 0, '10:00']), ...sk('A2-', 10).map((s): ConfRow => [s, '2026-11-10', 0, '11:00'])];
  return {
    plan: { id: 2, status: 'active', cycleStart: '2026-11-09', cycleWeeks: 4, slots },
    week: 1,
    today: '2026-11-14',
    cfg: { doneRatio: 0.8, lateWindowDays: 2, workdays: WORKDAYS, movedThreshold: 20 },
    events,
    who,
    dataThrough: '2026-11-13',
    current: { sortingVersion: 'v2', units: current },
    weeklyCandidates: [['T2', '1'], ['T1', '1'], ['B1', '2']],
    baseline: { A1: sk('A1-', 10), A2: sk('A2-', 10), B1: sk('B1-', 10) },
    closedWeeks: [],
    roleOrder: ['aux_inv', 'lider_am', 'lider_pm'],
  };
}

describe('weekly close', () => {
  it('reschedules missed, adds revisits and new locations, drops removed ones, refreshes next week tiers', () => {
    const r = computeClose(closeFixture());
    expect(r.canApply).toBe(true);
    expect(r.counts).toMatchObject({ visits: 3, done: 2, missed: 1, rescheduled: 1, revisits: 1, newUnits: 1, removedUnits: 1, weeklyBefore: 1, weeklyAfter: 2 });
    const adds = r.add.map((a) => [a.unitKey, a.week, a.role, a.origin]);
    expect(adds).toContainEqual(['B1', 2, 'lider_am', 'rescheduled']); // same role, coming week
    expect(adds).toContainEqual(['A2', 3, 'lider_am', 'revisit']); // 20 moved ≥ threshold, slot with most room
    expect(adds.filter((a) => a[3] === 'auto_new_unit').map((a) => a[0])).toEqual(['NEW9']);
    expect(adds.filter((a) => a[3] === 'rebalance').map((a) => a[0])).toEqual(['T2', 'T1']);
    expect(r.remove.map((x) => [x.unitKey, x.reason])).toEqual([['GONE1', 'removed'], ['T1', 'tiers_refresh']]);
    expect(r.unitStates.find((u) => u.unitKey === 'A2')).toMatchObject({ skusAtClose: 30, skusConfirmed: 10, movedInAfterVisit: 20 });
    expect(r.lines[0]).toBe('Semana 1: 2 de 3 ubicaciones a tiempo, 0 tarde, 0 por otro rol, 1 sin hacer.');
  });

  it('never touches past or current weeks', () => {
    const inp = closeFixture();
    inp.today = '2026-11-17'; // Tuesday of week 2: week 2 is current, so only week 3+ may change
    const r = computeClose(inp);
    expect(r.add.every((a) => a.week >= 3)).toBe(true);
    expect(r.remove.every((x) => x.week >= 3)).toBe(true);
    expect(r.counts.weeklyBefore).toBe(0); // next week (2) already started: no layer-4 refresh
  });

  it('is deterministic: the same inputs give the same fingerprint', () => {
    expect(computeClose(closeFixture()).fingerprint).toBe(computeClose(closeFixture()).fingerprint);
    const changed = closeFixture();
    changed.events.push(['B1-000', '2026-11-11', 1, '12:00']);
    expect(computeClose(changed).fingerprint).not.toBe(computeClose(closeFixture()).fingerprint);
  });

  it('5 moved SKUs are ignored and reported; a missing baseline is a warning', () => {
    const inp = closeFixture();
    inp.current.units.find((u) => u.key === 'A2')!.skus = sk('A2-', 15);
    const r = computeClose(inp);
    expect(r.counts).toMatchObject({ revisits: 0, minorMoves: 5 });
    expect(r.lines.some((l) => l.includes('5 movimientos menores ignorados'))).toBe(true);
    const nb = computeClose({ ...closeFixture(), baseline: null });
    expect(nb.counts.revisits).toBe(0);
    expect(nb.warnings.join(' ')).toMatch(/Primera foto/);
  });

  it('blocks drafts, unfinished weeks, weeks out of order and weeks already closed', () => {
    expect(computeClose({ ...closeFixture(), plan: { ...closeFixture().plan, status: 'draft' } }).canApply).toBe(false);
    expect(computeClose({ ...closeFixture(), today: '2026-11-10' }).blockers.join(' ')).toMatch(/todavía no termina/);
    expect(computeClose({ ...closeFixture(), week: 2, today: '2026-11-21' }).blockers.join(' ')).toMatch(/Primero cierra la Semana 1/);
    expect(computeClose({ ...closeFixture(), closedWeeks: [1] }).blockers.join(' ')).toMatch(/ya está cerrada/);
  });

  it('a missed location that already has a coming visit is not duplicated', () => {
    const inp = closeFixture();
    inp.plan.slots[3]!.units.push(unit('B1'));
    const r = computeClose(inp);
    expect(r.counts).toMatchObject({ rescheduled: 0, alreadyComing: 1 });
  });
});

describe('ic-admin close requests', () => {
  const units = [['A1', 'shelf', ['AAA001'], 10, 1, 0, 1, 0]];
  it('validates the request', () => {
    expect(parseCloseRequest({ action: 'close_preview', plan_id: 2, week: 1, sorting_version: 'v', units, weekly: [] })).toMatchObject({ action: 'close_preview', week: 1 });
    expect(parseCloseRequest({ action: 'close_apply', plan_id: 2, week: 1, sorting_version: 'v', units, weekly: [] })).toBe('expect: falta la vista previa');
    expect(parseCloseRequest({ action: 'close_preview', plan_id: 2, week: 9, sorting_version: 'v', units, weekly: [] })).toBe('week: inválida');
    expect(parseCloseRequest({ action: 'close_preview', plan_id: 2, week: 1, sorting_version: 'v', units: [['A1', 'bodega', [], 0, 0, 0, 0, 0]], weekly: [] })).toBe('units: fila inválida');
  });
  it('maps the database read and builds the apply payload', () => {
    const req = parseCloseRequest({ action: 'close_preview', plan_id: 2, week: 1, sorting_version: 'v', units, weekly: [] });
    if (typeof req === 'string') throw new Error(req);
    const inp = closeInput(req, {
      plan: { id: 2, hub_slug: 'mh-contry', status: 'active', cycle_start: '2026-11-09', cycle_weeks: 4 },
      cfg: { done_ratio: '0.800', late_window_days: 2, workdays: WORKDAYS, moved_threshold: 20 },
      today: '2026-11-14',
      slots: [{ id: 1, week: 1, day: '2026-11-10', role: 'aux_inv', capacity: '50.00', extra: false, units: [[7, 'A1', 'shelf', 'rotation', '10.00', 1, '0.00', '1.00', 0]] }],
      closed_weeks: [],
      baseline: null,
    }, { last_event_ts: null, last_local_date: '2026-11-13', last_import_at: null, who: [['aux_inv', null]], rows: [['AAA001', '2026-11-10', 0, '09:00']] });
    expect(inp.cfg.doneRatio).toBe(0.8);
    expect(inp.plan.slots[0]!.units[0]).toMatchObject({ id: 7, load: 10, positiveEst: 1 });
    const r = computeClose(inp);
    expect(r.counts.done).toBe(1);
    expect('snapshot' in previewBody(r)).toBe(false);
    expect(applyPayload(2, r, 1)).toMatchObject({ plan_id: 2, week: 1, fingerprint: r.fingerprint, snapshot: { A1: ['AAA001'] } });
  });
});
