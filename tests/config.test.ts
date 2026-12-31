// Who may write what (admin PIN, a hub's coordinator PIN), request validation, special codes and the
// priority screen's calculations.
import { beforeEach, describe, expect, it } from 'vitest';
import { handleAdmin, type AdminDeps } from '../supabase/functions/_shared/admin_handler';
import { hashPin, pinMatches } from '../supabase/functions/_shared/auth';
import { parseConfigRequest } from '../supabase/functions/_shared/config_admin';
import { setCodeKind, specialCodes, untyped } from '../src/lib/config/codes';
import { evaluate, priorityBase, ruleText, search, signature } from '../src/lib/priority/view';
import { CONTRY_RULES, contryInput } from './generator/helpers';

const ADMIN = 'test-admin';
const HUB_PIN = '00112233';
const DAYS = { priority_days: [2], cold_days: [3, 4], freezer_days: [5] };
const schedule = (hub_slug: string) => ({ action: 'save_schedule', hub_slug, ...DAYS, roles: [{ role: 'aux_inv', capacity_by_day: [0, 150, 100, 100, 100, 0, 0] }] });

describe('ic-admin access', () => {
  let calls: string[] = [];
  let locked = false;
  let stored: Awaited<ReturnType<typeof hashPin>>;
  const deps: AdminDeps = {
    adminPin: ADMIN,
    planHub: async (id) => ({ 1: 'mh-contry', 2: 'mh-cumbres' })[id] ?? null,
    rpc: (async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'ic_hub_pin_get') return args.p_hub === 'mh-contry' ? { ...stored, locked } : null;
      calls.push(fn === 'ic_hub_pin_attempt' ? `attempt ${args.p_ok}` : fn);
      return { ok: true };
    }) as AdminDeps['rpc'],
  };
  const send = async (body: unknown, pin: string | null) => (await handleAdmin(JSON.stringify(body), pin, deps)).status;
  const writes = () => calls.filter((c) => !c.startsWith('attempt'));
  beforeEach(async () => {
    calls = [];
    locked = false;
    stored ??= await hashPin(HUB_PIN);
  });
  const move = (plan_id: number) => ({ action: 'move', plan_id, slot_unit_id: 5, day: '2026-12-20', role: 'lider_am' });

  it('a coordinator PIN saves its own hub\'s schedule and moves', async () => {
    expect(await send(schedule('mh-contry'), HUB_PIN)).toBe(200);
    expect(await send(move(1), HUB_PIN)).toBe(200);
    expect(writes()).toEqual(['ic_schedule_save', 'ic_plan_move']);
  });
  it('a coordinator PIN writes nothing in another hub, even naming its own next to the plan', async () => {
    expect(await send(schedule('mh-cumbres'), HUB_PIN)).toBe(401);
    expect(await send(move(2), HUB_PIN)).toBe(401);
    expect(await send({ ...move(2), hub_slug: 'mh-contry' }, HUB_PIN)).toBe(401);
    expect(writes()).toEqual([]);
  });
  it('a coordinator PIN cannot touch priorities, rules, PINs or the plan\'s life', async () => {
    const hub_slug = 'mh-contry';
    for (const b of [
      { action: 'save_priorities', hub_slug, rules: [], picks: [] }, { action: 'copy_priorities', hub_slug, to: ['mh-cumbres'] },
      { action: 'save_location_rules', hub_slug, rules: [] }, { action: 'set_hub_pin', hub_slug, pin: null },
      { action: 'activate', plan_id: 1 }, { action: 'close_apply', plan_id: 1 }, { action: 'import_program', plan: { hub_slug } },
      { action: 'edit_start', plan_id: 1 }, { action: 'edit_publish', plan_id: 1 }, { action: 'edit_discard', plan_id: 1 },
    ]) expect(await send(b, HUB_PIN)).toBe(403);
    expect(writes()).toEqual([]);
  });
  it('either PIN opens a hub\'s drafts, and a hub PIN only its own', async () => {
    const unlock = (hub_slug: string) => ({ action: 'unlock', hub_slug });
    expect([await send(unlock('mh-contry'), HUB_PIN), await send(unlock('mh-cumbres'), HUB_PIN), await send(unlock('mh-cumbres'), ADMIN), await send(unlock('mh-contry'), '9')]).toEqual([200, 401, 200, 401]);
    expect(writes()).toEqual([]);
  });
  it('the admin PIN does it all', async () => {
    expect(await send({ action: 'save_priorities', hub_slug: 'mh-cumbres', rules: [], picks: [] }, ADMIN)).toBe(200);
    expect(await send(schedule('mh-cumbres'), ADMIN)).toBe(200);
  });
  it('counts misses and refuses a locked hub, even with the right PIN', async () => {
    expect(await send(schedule('mh-contry'), '99999999')).toBe(401);
    expect(await send(schedule('mh-contry'), null)).toBe(401);
    expect(calls).toEqual(['attempt false']);
    locked = true;
    expect(await send(schedule('mh-contry'), HUB_PIN)).toBe(429);
    expect(writes()).toEqual([]);
  });
  it('stores a salted hash, never the PIN', async () => {
    expect(JSON.stringify(stored)).not.toContain(HUB_PIN);
    expect((await hashPin(HUB_PIN)).hash).not.toBe(stored.hash);
    expect(await pinMatches(HUB_PIN, stored)).toBe(true);
    expect(await pinMatches('00112234', stored)).toBe(false);
  });
});

describe('configuration requests', () => {
  const parse = (b: Record<string, unknown>) => parseConfigRequest({ hub_slug: 'mh-contry', ...b });
  it('reject what cannot be saved, in Spanish', () => {
    const rule = { level: 1, tiers: [], max_days: null, suppliers: [] };
    expect(parse({ action: 'save_priorities', rules: [rule], picks: [] })).toBe('Regla 1: elige al menos un filtro');
    expect(parse({ action: 'save_priorities', rules: [{ ...rule, tiers: ['x'] }], picks: [] })).toBe('Regla 1: tier inválido');
    expect(parse({ action: 'copy_priorities', to: ['mh-contry'] })).toBe('No se puede copiar un hub sobre sí mismo.');
    expect(parse({ action: 'save_schedule', ...DAYS, roles: [{ role: 'aux_inv', capacity_by_day: [1, 2] }] })).toBe('Capacidad: faltan días');
    expect(parse({ action: 'save_location_rules', rules: [{ priority: 1, match_regex: '([', kind: 'ignore', active: true }] })).toBe('Regla 1: la expresión no es válida');
    expect(typeof parse({ action: 'set_hub_pin', pin: '123' })).toBe('string');
    expect(typeof parse({ action: 'set_hub_pin', pin: '1234' })).not.toBe('string');
  });
});

describe('special codes', () => {
  const input = contryInput();
  it('lists codes with no rule, and a type becomes a rule for that code only', () => {
    expect(specialCodes(input, CONTRY_RULES).map((c) => [c.code, c.kind, c.hasRule]).sort()).toEqual([['0', 'shelf_aisle', false], ['G}', 'shelf_aisle', false], ['|', 'shelf_aisle', false]]);
    const typed = setCodeKind(CONTRY_RULES, 'G}', 'freezer');
    expect(specialCodes(input, typed).find((c) => c.code === 'G}')).toMatchObject({ kind: 'freezer', hasRule: true });
    expect(new Set(typed.map((r) => r.priority)).size).toBe(typed.length);
    expect(untyped(specialCodes(input, typed)).map((c) => c.code).sort()).toEqual(['0', '|']);
    const cold = { code: 'LACTEOS', kind: 'shelf_aisle' as const, hasRule: false, products: 3, frozen: 0, coldRoom: 3, racks: 1 };
    expect(untyped([cold, { ...cold, code: 'C2', coldRoom: 2 }]).map((c) => c.code)).toEqual(['C2']); // all cold room by category: no type needed
    expect(setCodeKind(typed, 'G}', 'shelf_aisle')).toEqual(CONTRY_RULES);
  });
});

describe('priority screen', () => {
  const base = priorityBase(contryInput());
  const T0 = { level: 1 as const, tiers: ['0'], maxDays: null, suppliers: [] };
  it('recalculates both tabs from the rules, without reading again', () => {
    const l = evaluate(base, [T0], []);
    expect(l.skus.length).toBeGreaterThan(0);
    expect(l.racks.length).toBeGreaterThan(0);
    expect(evaluate(base, [], [])).toMatchObject({ skus: [], racks: [] });
    expect(evaluate(base, [T0], [{ kind: 'sku', key: l.skus[0]!.sku, mode: 'exclude' }]).skus.some((s) => s.sku === l.skus[0]!.sku)).toBe(false);
  });
  it('finds racks and products, and knows when there is something to save', () => {
    expect(search(base, base.racks[0]!.toLowerCase())[0]).toMatchObject({ kind: 'rack' });
    expect(search(base, base.products[0]!.sku)[0]).toMatchObject({ kind: 'sku', key: base.products[0]!.sku });
    expect(signature([{ ...T0, tiers: ['1', '0'] }], [])).toBe(signature([{ ...T0, tiers: ['0', '1'] }], []));
    expect(ruleText({ ...T0, maxDays: 7, suppliers: ['Bimbo', 'Sara', 'Hygeia'] })).toBe('Tier 0 · Bimbo, Sara y 1 más · vida mínima hasta 7 días');
  });
});
