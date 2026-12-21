// "No está ahí": the no-PIN function's checks (the database part is in migrations.test.ts).
import { describe, expect, it } from 'vitest';
import { configCall, mayRun, parseConfigRequest } from '../supabase/functions/_shared/config_admin';
import { handleFlag, MAX_BODY, parseFlag } from '../supabase/functions/_shared/flag_handler';

const add = { action: 'add', hub_slug: 'h', sku: 'AAA001', rack: 'XX-1', place: 'nivel 1', qty: 3, role: 'aux_inv', due_day: '2030-01-07' };

describe('ic-flag', () => {
  it('takes only add and undo, well formed', () => {
    expect(parseFlag(JSON.stringify(add))).toEqual(add);
    expect(parseFlag(JSON.stringify({ ...add, qty: 'x', extra: 1 }))).toEqual({ ...add, qty: null });
    expect(parseFlag(JSON.stringify({ action: 'undo', hub_slug: 'h', id: 4 }))).toEqual({ action: 'undo', hub_slug: 'h', id: 4 });
    for (const bad of [{ ...add, sku: '' }, { ...add, due_day: 'ayer' }, { ...add, due_day: '2030-13-45' }, { ...add, place: 'x'.repeat(81) }, { ...add, action: 'solve_flag' }, { action: 'undo', hub_slug: 'h', id: '4' }, [], null]) expect(parseFlag(JSON.stringify(bad))).toBeNull();
    expect(parseFlag('{')).toBeNull();
    expect(parseFlag(JSON.stringify({ ...add, note: 'x'.repeat(MAX_BODY) }))).toBeNull();
  });
  it('calls one SQL function, and answers database errors in Spanish', async () => {
    const calls: unknown[] = [];
    const ok = await handleFlag(JSON.stringify(add), async (fn, args) => { calls.push([fn, args]); return { ok: true, id: 9 }; });
    expect([ok.status, await ok.json()]).toEqual([200, { ok: true, id: 9 }]);
    expect(calls).toEqual([['ic_flag_add', { p: { hub_slug: 'h', sku: 'AAA001', rack: 'XX-1', place: 'nivel 1', qty: 3, role: 'aux_inv', due_day: '2030-01-07' } }]]);
    const no = await handleFlag(JSON.stringify(add), async () => { throw new Error('IC_FLAG_LIMIT'); });
    expect(no.status).toBe(429);
    expect((await handleFlag('nada', async () => null)).status).toBe(400);
  });
  it('only the admin PIN solves one', () => {
    const r = parseConfigRequest({ action: 'solve_flag', hub_slug: 'h', id: 4 });
    expect(r).toEqual({ action: 'solve_flag', hub_slug: 'h', id: 4 });
    expect(configCall(r as Exclude<typeof r, string>, 'yo')).toEqual({ fn: 'ic_flag_solve', args: { p_hub: 'h', p_id: 4, p_actor: 'yo' } });
    expect(mayRun({ role: 'coordinator', hub: 'h' }, 'solve_flag', 'h')).toBe(false);
    expect(typeof parseConfigRequest({ action: 'solve_flag', hub_slug: 'h', id: 'x' })).toBe('string');
  });
});
