// The next cycle: its first day, what the script does each day, and what carries over from the last one.
import { describe, expect, it } from 'vitest';
import { generate } from '../src/generator';
import { frozenStops } from '../src/generator/normalize';
import { cycleStep, nextStart, pendingSkus, planProblem } from '../src/lib/plan/next';
import { handleCycle } from '../supabase/functions/_shared/cycle_handler';
import { contryInput } from './generator/helpers';

const active = { cycle_start: '2026-12-07', cycle_weeks: 4 }; // ends Sunday Jan 3
const draft = (cycle_start: string, params: Record<string, unknown> = {}) => ({ cycle_start, cycle_weeks: 4, params });

describe('when the next cycle starts', () => {
  it('in the last week, the Monday after it; before or after, this week', () => {
    expect(['2026-12-27', '2026-12-28', '2027-01-03', '2027-01-04', '2027-01-06'].map((d) => nextStart(active, d))).toEqual(['2026-12-21', '2027-01-04', '2027-01-04', '2027-01-04', '2027-01-04']);
    expect(nextStart(null, '2026-12-30')).toBe('2026-12-28');
  });
  it('prepares from Friday and activates from Sunday, also late', () => {
    const steps = (d: ReturnType<typeof draft> | null) => ['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-06'].map((t) => cycleStep(active, d, t));
    expect(steps(null)).toEqual(['wait', 'prepare', 'prepare', 'prepare', 'prepare']);
    expect(steps(draft('2027-01-04'))).toEqual(['wait', 'wait', 'wait', 'activate', 'activate']);
    expect(steps(draft('2026-11-09'))).toEqual(['wait', 'prepare', 'prepare', 'prepare', 'prepare']); // an old draft
    expect(steps(draft('2026-12-07', { edit_of: 1 }))).toEqual(['wait', 'wait', 'wait', 'prepare', 'prepare']);
    expect(cycleStep(null, draft('2027-01-04'), '2027-01-04')).toBe('wait');
    expect(cycleStep({ cycle_start: '2027-01-04', cycle_weeks: 4 }, null, '2027-01-03')).toBe('wait'); // just activated
  });
});

describe('what cycle 1 left', () => {
  it('pending = with stock and not confirmed', () => {
    expect(pendingSkus({ A: 1, B: 0, C: 3, D: 2 }, [['A', '2026-12-08'], ['X', '2026-12-08']])).toEqual(['C', 'D']);
  });
  it("puts each person's most pending week first, without changing what they visit", () => {
    const base = generate(contryInput());
    const of = (p: typeof base, week?: number) => p.slots.filter((s) => s.role === 'aux_rec' && (!week || s.week === week)).flatMap((s) => s.items.map((i) => i.unitKey)).sort();
    const last = of(base, 4);
    const pending = base.units.filter((u) => last.includes(u.key)).flatMap((u) => u.skus.flatMap((k) => (k.sku ? [k.sku] : [])));
    const next = generate(contryInput({ pending }));
    expect(last.length).toBeGreaterThan(0);
    expect(of(next, 1)).toEqual(last);
    expect(of(next)).toEqual(of(base));
  });
  it('a plan from a cut sorting is not saved', () => {
    const input = contryInput();
    const plan = generate(input);
    const skus = plan.units.flatMap((u) => u.skus.flatMap((k) => (k.sku ? [k.sku] : [])));
    const stock = Object.fromEntries(skus.map((s) => [s, 1]));
    expect(planProblem(plan, stock)).toBe('');
    expect(planProblem({ ...plan, units: plan.units.slice(0, 5) }, stock)).toMatch(/sorting del hub/);
    expect(planProblem(plan, {})).not.toBe('');
  });
});

describe('frozen products on a code without a freezer type', () => {
  const sku = (n: string, aisle: string) => ({ sku: n, name: n, barcode: '', matchedBy: 'sku', unit: 'pz', category: 'abarrotes', temp: 'frozen', tier: { tier0: false, sales: null, rank: null }, positive: 1, pos: { aisle, estante: '1', nivel: '' } }) as const;
  it('get a stop when there are 3 or more; fewer stay as an exception', () => {
    const put = [sku('A', 'NESTLE'), sku('B', 'NESTLE'), sku('C', 'NESTLE'), sku('D', 'C')];
    const norm = {
      units: [], specialCodes: { codes: [], skus: 0 }, positiveRatio: 1, dropped: { fyv: 0, ignored: 0 }, matching: { sku: 0, name: 0, barcode: 0, none: 0 },
      unplaced: put.map((s) => ({ sku: s, code: 'FROZEN_NO_FREEZER' as const, aisle: null })),
      exceptions: put.map((s) => ({ code: 'FROZEN_NO_FREEZER' as const, barcode: '', sku: s.sku, name: s.name, rawPos: `${s.pos.aisle}-1`, owner: 'aux_inv' as const, unitKey: null, aisle: null })),
    };
    const out = frozenStops(norm, 'positive', []);
    expect(out.units.map((u) => [u.key, u.kind, u.count])).toEqual([['NESTLE (congelados)', 'freezer', 3]]);
    expect([out.unplaced.map((x) => x.sku.sku), out.exceptions.map((e) => e.sku)]).toEqual([['D'], ['D']]);
  });
});

describe('ic-cycle', () => {
  const call = async (body: unknown, secret = 's', rpc: (fn: string, a: Record<string, unknown>) => Promise<unknown> = async (fn) => ({ fn })) => {
    const r = await handleCycle(JSON.stringify(body), secret, { ingestSecret: 's', rpc });
    return [r.status, await r.json()];
  };
  it('needs the secret and a known action, and explains the database errors', async () => {
    expect((await call({ action: 'activate', hub_slug: 'h' }, 'x'))[0]).toBe(401);
    expect(await call({ action: 'activate', hub_slug: 'h' })).toEqual([200, { fn: 'ic_cycle_activate' }]);
    expect((await call({ action: 'save', plan: {} }))[0]).toBe(400);
    expect((await call({ action: 'borrar' }))[0]).toBe(400);
    expect(await call({ action: 'activate', hub_slug: 'h' }, 's', async () => { throw new Error('IC_CYCLE_RUNNING'); })).toEqual([409, { error: 'El ciclo activo todavía no termina.' }]);
  });
});
