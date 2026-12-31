// Runs every migration on PGlite (in-memory Postgres) and checks 0006 (plan storage) and 0007.
// Shared tables (mv_*) and Supabase roles are stubbed: only their shape matters here.
import { PGlite } from '@electric-sql/pglite';
import { parseLayout } from '../supabase/functions/_shared/layout';
import { beforeAll, describe, expect, it } from 'vitest';

const files = import.meta.glob('../supabase/migrations/*.sql', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

const STUBS = `
  create role anon; create role authenticated; create role service_role;
  create table public.mv_products (sku text primary key, name text, barcode text, calii_unit text, main_category text, temp text, raw jsonb);
  create table public.mv_product_city (sku text, city text, barcode text, proveedor text, raw jsonb);
  create schema storage; create table storage.buckets (id text primary key, name text, public boolean);
  create table public.mv_imports (id serial primary key, uploaded_at timestamptz);
`;

let db: PGlite;
const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0]!;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(STUBS);
  for (const name of Object.keys(files).sort()) await db.exec(files[name]!);
  await db.exec(`
    insert into public.mv_products (sku, name, barcode, calii_unit, main_category, temp, raw) values
      ('AAA111', 'Aceite de oliva 500ml', '750001', 'pz', 'Despensa', 'Ambiente', '{"Assembly Category (options are: frutas y verduras, carnes, abarrotes)": "Abarrotes"}'),
      ('BBB222', 'Manzana roja', null, 'kg', 'Frutas', '8', '{"Assembly Category (options are: frutas y verduras, carnes, abarrotes)": "Frutas y verduras"}'),
      ('CCC333', 'Viejo producto', '750003', 'pz', 'Viejo', 'Ambiente', '{"retired_at": "2026-01-01"}');
    insert into public.mv_product_city (sku, city, tiers) values ('AAA111', 'Monterrey', '1; 0'), ('AAA111', 'Saltillo', '4'), ('BBB222', 'CDMX', '2');
  `);
}, 60_000);

async function newPlan(cycleWeeks = 6) {
  const { id } = await one<{ id: number }>(
    `insert into public.ic_plans (hub_slug, cycle_no, cycle_start, generator_version, cycle_weeks, rotation_mode)
     values ('mh-cumbres', 1, '2026-11-09', 'v1.0.0', $1, 'tier_order') returning id`, [cycleWeeks]);
  const { role_id } = await one<{ role_id: number }>(`select id as role_id from public.ic_roles where hub_slug = 'mh-cumbres' and role_key = 'aux_inv'`);
  return { id, role_id };
}

describe('migrations 0001–0007 on PGlite', () => {
  it('apply cleanly in order', () => {
    expect(Object.keys(files).map((f) => f.split('/').pop())).toEqual(expect.arrayContaining(['0006_ic_plan_storage.sql', '0007_ic_mv_products_name.sql']));
  });

  it('CH Guadalupe takes daily files with its own accounts, and stays out of the plan', async () => {
    expect((await db.query(`select login, assign from public.ic_logins where hub_slug = 'ch-guadalupe' order by login`)).rows).toEqual([
      { login: 'aux.calidad.mty', assign: 'aux_cal' }, { login: 'aux.inventario.mty', assign: 'aux_inv' }]);
    expect(await one(`select active, in_plan from public.ic_hub_config where hub_slug = 'ch-guadalupe'`)).toEqual({ active: true, in_plan: false });
  });

  it('store a plan longer than 4 weeks, with fractional day capacity and the extra block', async () => {
    const { id, role_id } = await newPlan(6);
    const slot = await one<{ id: number; capacity: string }>(
      `insert into public.ic_slots (plan_id, week, global_week, day, role_id, capacity) values ($1, 6, 6, '2026-12-14', $2, 116.67) returning id, capacity`, [id, role_id]);
    expect(Number(slot.capacity)).toBe(116.67);
    await db.query(`insert into public.ic_slots (plan_id, week, global_week, day, role_id, capacity, extra, notes) values ($1, 6, 6, '2026-12-14', $2, 4, true, '{"Bloque extra"}')`, [id, role_id]);
    await db.query(
      `insert into public.ic_slot_units (plan_id, slot_id, unit_key, unit_kind, seq, layer, load, sku_count, loose_count) values
         ($1, $2, 'G-10', 'shelf', 1, 'rotation', 89.4, 99, 3.2),
         ($1, $2, 'N (sin estante)', 'aisle_only', 2, 'rotation', 10, 10, 0),
         ($1, $2, 'Sin identificar: G}', 'unidentified', 3, 'unidentified', 1, 1, 0),
         ($1, $2, 'Cuarto frío Q', 'cold_room', 4, 'tier0', 268, 309, 0)`, [id, slot.id]);
    expect(Number((await one<{ n: string }>(`select count(*) n from public.ic_slot_units where plan_id = $1`, [id])).n)).toBe(4);
  });

  it('reject what the generator never produces', async () => {
    const { id, role_id } = await newPlan(4);
    await expect(db.query(`insert into public.ic_slots (plan_id, week, global_week, day, role_id, capacity) values ($1, 9, 9, '2027-01-04', $2, 10)`, [id, role_id])).rejects.toThrow();
    await expect(db.query(`insert into public.ic_plans (hub_slug, cycle_no, cycle_start, generator_version, cycle_weeks) values ('mh-cumbres', 2, '2026-11-09', 'v', 9)`)).rejects.toThrow();
    const s = await one<{ id: number }>(`insert into public.ic_slots (plan_id, week, global_week, day, role_id, capacity) values ($1, 1, 1, '2026-11-10', $2, 10) returning id`, [id, role_id]);
    await expect(db.query(`insert into public.ic_slot_units (plan_id, slot_id, unit_key, unit_kind, seq, layer) values ($1, $2, 'X', 'shelf', 1, 'monthly')`, [id, s.id])).rejects.toThrow();
    await expect(db.query(`insert into public.ic_slot_units (plan_id, slot_id, unit_key, unit_kind, seq, layer) values ($1, $2, 'X', 'shelf_aisle', 1, 'rotation')`, [id, s.id])).rejects.toThrow();
    await expect(db.query(`insert into public.ic_slots (plan_id, week, global_week, day, role_id, capacity) values ($1, 1, 1, '2026-11-10', $2, 10)`, [id, role_id])).rejects.toThrow(); // same normal slot twice
  });

  it('allow weeks 5–8 in the weekly close tables', async () => {
    const { id } = await newPlan(8);
    await db.query(`insert into public.ic_week_closes (plan_id, week, sorting_version) values ($1, 8, 'v1')`, [id]);
    await db.query(`insert into public.ic_unit_week_state (plan_id, week, unit_key) values ($1, 7, 'G-10')`, [id]);
  });

  it('ic_mv_products adds the assembly category and the name, and skips retired products', async () => {
    const { r } = await one<{ r: unknown[][] }>(`select public.ic_mv_products() r`);
    expect(r).toEqual([
      ['AAA111', '750001', 'Despensa', 'pz', 'Ambiente', 'Abarrotes', 'Aceite de oliva 500ml'],
      ['BBB222', null, 'Frutas', 'kg', '8', 'Frutas y verduras', 'Manzana roja'],
    ]);
  });

  it('ic_mv_tiers returns one city, matched on lower(city)', async () => {
    expect((await one<{ r: unknown }>(`select public.ic_mv_tiers('monterrey') r`)).r).toEqual([['AAA111', '1; 0']]);
    expect((await one<{ r: unknown }>(`select public.ic_mv_tiers('cdmx') r`)).r).toEqual([['BBB222', '2']]);
  });

  it('lets anon call the read RPCs', async () => {
    const { ok } = await one<{ ok: boolean }>(`select has_function_privilege('anon', 'public.ic_mv_tiers(text)', 'execute') and has_function_privilege('anon', 'public.ic_mv_products()', 'execute') ok`);
    expect(ok).toBe(true);
  });
});

// ───────────── 0008: plan actions ─────────────
const today = async () => (await one<{ d: string }>(`select ((now() at time zone 'America/Monterrey')::date)::text d`)).d;
const plusDays = async (n: number) => (await one<{ d: string }>(`select (((now() at time zone 'America/Monterrey')::date) + $1::int)::text d`, [n])).d;

async function draftPayload(day: string, day2: string) {
  const item = (unit_key: string, layer: string, walk_rank: number) => ({ unit_key, unit_kind: 'shelf', layer, load: 10.5, sku_count: 12, loose_count: 1.5, positive_est: 10.5, walk_rank });
  return {
    hub_slug: 'mh-contry', cycle_start: '2026-11-09', cycle_weeks: 4, rotation_mode: 'physical', generator_version: 'v1.0.0',
    params: { sorting_version: 'x' }, report: { messages: ['hola'] },
    slots: [
      { week: 1, global_week: 1, day, role: 'aux_inv', capacity: 175, extra: false, notes: ['Ubicar en congelador: 3 SKUs'], items: [item('A-1', 'tier0', 3), item('A-2', 'rotation', 4)] },
      { week: 1, global_week: 1, day, role: 'aux_inv', capacity: 0, extra: true, notes: [], items: [{ ...item('Sin identificar: G}', 'unidentified', 99), unit_kind: 'unidentified' }] },
      { week: 1, global_week: 1, day: day2, role: 'lider_am', capacity: 60, extra: false, notes: [], items: [] },
    ],
  };
}

describe('migration 0008 on PGlite', () => {
  it('ic_sku_stock returns [sku, last_qty] for one hub only, and anon may call it', async () => {
    await db.exec(`
      insert into public.ic_conf_events (hub_slug, sku, login, role_key, local_date, event_ts, qty_app, qty_auto, src_key) values
        ('mh-contry', 'AAA111', 'aux.inventario.con', 'aux_inv', current_date, now() - interval '2 days', 4, 4, 'k1'),
        ('mh-contry', 'AAA111', 'aux.inventario.con', 'aux_inv', current_date, now() - interval '1 days', 0, 0, 'k2'),
        ('mh-contry', 'DDD444', 'aux.inventario.con', 'aux_inv', current_date, now() - interval '1 days', null, null, 'k3'),
        ('mh-contry', 'EEE555', 'aux.inventario.con', 'aux_inv', current_date, now() - interval '90 days', 7, 7, 'k4'),
        ('mh-cumbres', 'BBB222', 'aux.inventario.cu', 'aux_inv', current_date, now(), 9, 9, 'k5');`);
    expect((await one<{ r: unknown }>(`select public.ic_sku_stock('mh-contry') r`)).r).toEqual([['AAA111', 0]]);
    const { ok } = await one<{ ok: boolean }>(`select has_function_privilege('anon', 'public.ic_sku_stock(text)', 'execute') and has_function_privilege('anon', 'public.ic_now()', 'execute') ok`);
    expect(ok).toBe(true);
    const { r } = await one<{ r: { today_local: string } }>(`select public.ic_now() r`);
    expect(r.today_local).toBe(await today());
  });

  it('keeps plan actions away from anon', async () => {
    const { ok } = await one<{ ok: boolean }>(`select not has_function_privilege('anon', 'public.ic_plan_save_draft(jsonb, text)', 'execute')
      and not has_function_privilege('anon', 'public.ic_plan_move(bigint, bigint, date, text, text)', 'execute')
      and not has_function_privilege('anon', 'public.ic_plan_activate(bigint, text)', 'execute')
      and has_function_privilege('service_role', 'public.ic_plan_activate(bigint, text)', 'execute') ok`);
    expect(ok).toBe(true);
  });

  it('saves a draft with layer, load, counts, the extra block and the report, and replaces older drafts', async () => {
    const p = await draftPayload(await plusDays(1), await plusDays(2));
    const first = (await one<{ r: { plan_id: number } }>(`select public.ic_plan_save_draft($1::jsonb, 'test') r`, [JSON.stringify(p)])).r;
    const r = (await one<{ r: { plan_id: number; slots: number; units: number; replaced_drafts: number } }>(`select public.ic_plan_save_draft($1::jsonb, 'test') r`, [JSON.stringify(p)])).r;
    expect(r).toMatchObject({ slots: 3, units: 3, replaced_drafts: 1 });
    expect(Number((await one<{ n: string }>(`select count(*) n from public.ic_plans where id = $1`, [first.plan_id])).n)).toBe(0);
    const plan = await one<{ status: string; report: unknown; cycle_no: number }>(`select status, report, cycle_no from public.ic_plans where id = $1`, [r.plan_id]);
    expect(plan).toMatchObject({ status: 'draft', report: { messages: ['hola'] }, cycle_no: 1 });
    const units = (await db.query<{ unit_key: string; layer: string; seq: number; positive_est: string; walk_rank: number; extra: boolean; notes: string[] }>(
      `select su.unit_key, su.layer, su.seq, su.positive_est, su.walk_rank, s.extra, s.notes from public.ic_slot_units su join public.ic_slots s on s.id = su.slot_id where su.plan_id = $1 order by su.walk_rank`, [r.plan_id])).rows;
    expect(units.map((u) => [u.unit_key, u.layer, u.seq, Number(u.positive_est), u.extra])).toEqual([
      ['A-1', 'tier0', 1, 10.5, false], ['A-2', 'rotation', 2, 10.5, false], ['Sin identificar: G}', 'unidentified', 1, 10.5, true]]);
    expect(units[0]!.notes).toEqual(['Ubicar en congelador: 3 SKUs']);
    expect((await one<{ action: string }>(`select action from public.ic_plan_log where plan_id = $1`, [r.plan_id])).action).toBe('save_draft');
  });

  it('moves a location in a draft only, never into or out of a past day', async () => {
    const d1 = await plusDays(1);
    const d2 = await plusDays(2);
    const { plan_id } = (await one<{ r: { plan_id: number } }>(`select public.ic_plan_save_draft($1::jsonb, 'test') r`, [JSON.stringify(await draftPayload(d1, d2))])).r;
    const su = await one<{ id: number }>(`select id from public.ic_slot_units where plan_id = $1 and unit_key = 'A-2'`, [plan_id]);
    const move = (day: string, role: string, id = su.id, plan = plan_id) => db.query(`select public.ic_plan_move($1, $2, $3::date, $4, 'test')`, [plan, id, day, role]);

    await expect(move(d1, 'aux_inv')).rejects.toThrow(/IC_SAME_SLOT/);
    await expect(move(d1, 'lider_pm')).rejects.toThrow(/IC_NO_SLOT/);
    await expect(move(await plusDays(-1), 'lider_am')).rejects.toThrow(/IC_PAST_DAY/);
    await move(d2, 'lider_am');
    const moved = await one<{ day: string; role_key: string; origin: string; seq: number }>(
      `select s.day::text, r.role_key, su.origin, su.seq from public.ic_slot_units su join public.ic_slots s on s.id = su.slot_id join public.ic_roles r on r.id = s.role_id where su.id = $1`, [su.id]);
    expect(moved).toEqual({ day: d2, role_key: 'lider_am', origin: 'coordinator', seq: 1 });
    const log = await one<{ detail: { unit_key: string; to: { role: string } } }>(`select detail from public.ic_plan_log where plan_id = $1 and action = 'move'`, [plan_id]);
    expect(log.detail).toMatchObject({ unit_key: 'A-2', to: { role: 'lider_am' } });

    // a slot unit sitting on a past day can't be moved out
    const past = await one<{ id: number }>(`update public.ic_slots set day = $2::date where plan_id = $1 and role_id = (select id from public.ic_roles where hub_slug = 'mh-contry' and role_key = 'aux_inv') and not extra returning id`, [plan_id, await plusDays(-2)]);
    const a1 = await one<{ id: number }>(`select id from public.ic_slot_units where slot_id = $1`, [past.id]);
    await expect(move(d2, 'lider_am', a1.id)).rejects.toThrow(/IC_PAST_DAY/);
  });

  it('activates one draft per hub, closes the previous plan without touching its rows, and refuses non-drafts', async () => {
    const d1 = await plusDays(1);
    const d2 = await plusDays(2);
    const save = async () => (await one<{ r: { plan_id: number } }>(`select public.ic_plan_save_draft($1::jsonb, 'test') r`, [JSON.stringify(await draftPayload(d1, d2))])).r.plan_id;
    const a = await save();
    await db.query(`select public.ic_plan_activate($1, 'test')`, [a]);
    const unitsBefore = (await db.query(`select * from public.ic_slot_units where plan_id = $1 order by id`, [a])).rows;
    await expect(db.query(`select public.ic_plan_activate($1, 'test')`, [a])).rejects.toThrow(/IC_NOT_DRAFT/);
    const su = await one<{ id: number }>(`select id from public.ic_slot_units where plan_id = $1 and unit_key = 'A-2'`, [a]);
    await expect(db.query(`select public.ic_plan_move($1, $2, $3::date, 'lider_am', 'test')`, [a, su.id, d2])).rejects.toThrow(/IC_NOT_DRAFT/);

    const b = await save(); // a new draft does not replace the active plan
    expect((await one<{ status: string }>(`select status from public.ic_plans where id = $1`, [a])).status).toBe('active');
    expect((await one<{ cycle_no: number }>(`select cycle_no from public.ic_plans where id = $1`, [b])).cycle_no).toBe(2);
    const r = (await one<{ r: { previous_plan: number } }>(`select public.ic_plan_activate($1, 'test') r`, [b])).r;
    expect(r.previous_plan).toBe(a);
    const statuses = (await db.query<{ id: number; status: string }>(`select id, status from public.ic_plans where id in ($1, $2) order by id`, [a, b])).rows;
    expect(statuses.map((s) => s.status)).toEqual(['closed', 'active']);
    expect((await db.query(`select * from public.ic_slot_units where plan_id = $1 order by id`, [a])).rows).toEqual(unitsBefore);
    expect(Number((await one<{ n: string }>(`select count(*) n from public.ic_plans where hub_slug = 'mh-contry' and status = 'active'`)).n)).toBe(1);
  });
});

// ───────────── 0009: Seguimiento reads and the weekly close ─────────────
describe('migration 0009 on PGlite', () => {
  it('ic_conf_for_plan returns roles and coordinator names, never e-mails, and anon may call it', async () => {
    const d = await plusDays(-1);
    await db.query(`
      insert into public.ic_conf_events (hub_slug, sku, login, role_key, local_date, event_ts, src_key) values
        ('mh-avicola', 'AAA111', 'aux.inventario.avi', 'aux_inv', $1::date, ($1::date + time '15:30') at time zone 'America/Monterrey', 'c1'),
        ('mh-avicola', 'BBB222', 'jesus.zamora@calii.com', 'extra', $1::date, ($1::date + time '16:05') at time zone 'America/Monterrey', 'c2')`, [d]);
    const { r } = await one<{ r: { who: [string, string | null][]; rows: unknown[][]; last_local_date: string } }>(`select public.ic_conf_for_plan('mh-avicola', $1::date - 3, $1::date + 3) r`, [d]);
    expect(r.who).toEqual([['aux_inv', null], ['extra', 'Jesus Zamora']]);
    expect(r.rows).toEqual([['AAA111', d, 0, '15:30'], ['BBB222', d, 1, '16:05']]);
    expect(r.last_local_date).toBe(d);
    // 0016: what was typed as 0 carries a 0; the typed quantity wins over the system's.
    await db.query(`update public.ic_conf_events set qty_manual = 0, qty_auto = 5 where src_key = 'c1'`);
    await db.query(`update public.ic_conf_events set qty_manual = 3, qty_auto = 0 where src_key = 'c2'`);
    const z = await one<{ r: { rows: unknown[][] } }>(`select public.ic_conf_for_plan('mh-avicola', $1::date - 3, $1::date + 3) r`, [d]);
    expect(z.r.rows).toEqual([['AAA111', d, 0, '15:30', 0], ['BBB222', d, 1, '16:05']]);
    // 0017: less than a second from another confirmation of the same login = saved together.
    await db.query(`
      insert into public.ic_conf_events (hub_slug, sku, login, role_key, local_date, event_ts, qty_manual, src_key) values
        ('mh-avicola', 'CCC333', 'aux.inventario.avi', 'aux_inv', $1::date, ($1::date + time '15:30:00.02') at time zone 'America/Monterrey', 4, 'c3'),
        ('mh-avicola', 'DDD444', 'aux.inventario.avi', 'aux_inv', $1::date, ($1::date + time '15:30:09') at time zone 'America/Monterrey', 4, 'c4')`, [d]);
    const b = await one<{ r: { rows: unknown[][] } }>(`select public.ic_conf_for_plan('mh-avicola', $1::date - 3, $1::date + 3) r`, [d]);
    expect(b.r.rows).toEqual([['AAA111', d, 0, '15:30', 0, 1], ['CCC333', d, 0, '15:30', 1, 1], ['DDD444', d, 0, '15:30'], ['BBB222', d, 1, '16:05']]);
    expect(JSON.stringify(r)).not.toMatch(/@|aux\.inventario/);
    await expect(db.query(`select public.ic_conf_for_plan('mh-avicola', '2026-01-01', '2026-06-01')`)).rejects.toThrow(/IC_RANGE/);
    const { ok } = await one<{ ok: boolean }>(`select has_function_privilege('anon', 'public.ic_conf_for_plan(text, date, date)', 'execute')
      and not has_function_privilege('anon', 'public.ic_week_close_apply(jsonb, text)', 'execute')
      and not has_function_privilege('anon', 'public.ic_close_context(bigint)', 'execute')
      and not has_table_privilege('anon', 'public.ic_unit_snapshots', 'select') ok`);
    expect(ok).toBe(true);
  });

  it('applies a close only to weeks that have not started, logs it and keeps the snapshot', async () => {
    const past = await plusDays(-2);
    const future = await plusDays(5);
    const start = (await one<{ d: string }>(`select (date_trunc('week', $1::date)::date)::text d`, [past])).d;
    const item = (unit_key: string) => ({ unit_key, unit_kind: 'shelf', layer: 'rotation', load: 10, sku_count: 10, loose_count: 0, positive_est: 10, walk_rank: 1 });
    const p = {
      hub_slug: 'mh-san-nicolas', cycle_start: start, cycle_weeks: 4, rotation_mode: 'physical', generator_version: 'v1.0.0', params: {}, report: {},
      slots: [
        { week: 1, global_week: 1, day: past, role: 'aux_inv', capacity: 50, extra: false, notes: [], items: [item('A-1'), item('A-2')] },
        { week: 2, global_week: 2, day: future, role: 'aux_inv', capacity: 50, extra: false, notes: [], items: [item('A-3')] },
      ],
    };
    const { plan_id } = (await one<{ r: { plan_id: number } }>(`select public.ic_plan_save_draft($1::jsonb, 'test') r`, [JSON.stringify(p)])).r;
    const apply = (x: Record<string, unknown>) => db.query(`select public.ic_week_close_apply($1::jsonb, 'test') r`, [JSON.stringify({ plan_id, week: 1, sorting_version: 'v2', fingerprint: 'abcd1234', summary: { lines: ['ok'] }, ...x })]);
    await expect(apply({})).rejects.toThrow(/IC_NOT_ACTIVE/);
    await db.query(`select public.ic_plan_activate($1, 'test')`, [plan_id]);

    const ctx = (await one<{ r: { plan: { status: string }; slots: { id: number; week: number; units: unknown[][] }[]; closed_weeks: number[]; baseline: unknown } }>(`select public.ic_close_context($1) r`, [plan_id])).r;
    expect(ctx.plan.status).toBe('active');
    expect(ctx.slots.map((s) => [s.week, s.units.length])).toEqual([[1, 2], [2, 1]]);
    expect(ctx.baseline).toBeNull();
    const pastSlot = ctx.slots[0]!.id;
    const futureSlot = ctx.slots[1]!.id;
    const pastUnit = ctx.slots[0]!.units[0]![0];
    const futureUnit = ctx.slots[1]!.units[0]![0];
    const add = (slot_id: number) => ({ slot_id, unit_key: 'A-2', unit_kind: 'shelf', layer: 'rotation', load: 10, sku_count: 10, loose_count: 0, positive_est: 10, walk_rank: 2, origin: 'rescheduled' });

    await expect(apply({ add: [add(pastSlot)] })).rejects.toThrow(/IC_LOCKED/);
    await expect(apply({ remove: [{ slot_unit_id: pastUnit }] })).rejects.toThrow(/IC_LOCKED/);
    expect(Number((await one<{ n: string }>(`select count(*) n from public.ic_slot_units where plan_id = $1`, [plan_id])).n)).toBe(3); // nothing written

    const r = (await one<{ r: { added: number; removed: number } }>(`select public.ic_week_close_apply($1::jsonb, 'test') r`, [JSON.stringify({
      plan_id, week: 1, sorting_version: 'v2', fingerprint: 'abcd1234', summary: { lines: ['ok'] },
      add: [add(futureSlot)], remove: [{ slot_unit_id: futureUnit }],
      unit_states: [{ unit_key: 'A-1', skus_at_close: 10, skus_confirmed: 9, skus_pending: 1, moved_in_after_visit: 0 }],
      snapshot: { 'A-1': ['AAA111'], 'A-2': [] },
    })])).r;
    expect(r).toMatchObject({ added: 1, removed: 1 });
    const future2 = (await db.query<{ unit_key: string; origin: string }>(`select unit_key, origin from public.ic_slot_units where slot_id = $1`, [futureSlot])).rows;
    expect(future2).toEqual([{ unit_key: 'A-2', origin: 'rescheduled' }]);
    expect(Number((await one<{ n: string }>(`select count(*) n from public.ic_slot_units where slot_id = $1`, [pastSlot])).n)).toBe(2); // past week untouched
    expect((await one<{ r: { closed_weeks: number[]; baseline: Record<string, string[]> } }>(`select public.ic_close_context($1) r`, [plan_id])).r).toMatchObject({ closed_weeks: [1], baseline: { 'A-1': ['AAA111'], 'A-2': [] } });
    expect((await one<{ action: string }>(`select action from public.ic_plan_log where plan_id = $1 order by id desc limit 1`, [plan_id])).action).toBe('week_close');
    expect((await one<{ skus_confirmed: number }>(`select skus_confirmed from public.ic_unit_week_state where plan_id = $1 and week = 1`, [plan_id])).skus_confirmed).toBe(9);
    await expect(apply({})).rejects.toThrow(/IC_WEEK_CLOSED/);
    await expect(db.query(`select public.ic_week_close_apply($1::jsonb, 'test')`, [JSON.stringify({ plan_id, week: 2, summary: {} })])).rejects.toThrow(/IC_WEEK_NOT_OVER/);
  });
});

describe('migration 0010 on PGlite', () => {
  it('leaves weekly tiers off everywhere and only takes known categories', async () => {
    expect(Number((await one<{ n: string }>(`select count(*) n from public.ic_hub_config where weekly_tiers`)).n)).toBe(0);
    await expect(db.query(`update public.ic_location_rules set category = 'fyv' where hub_slug = 'mh-cumbres'`)).rejects.toThrow();
  });
});

// ───────────── 0011: priorities, capacity, access ─────────────
describe('migration 0011 on PGlite', () => {
  const call = async <T = { ok: boolean }>(fn: string, ...args: unknown[]) =>
    (await one<{ r: T }>(`select public.${fn}(${args.map((a, i) => `$${i + 1}${typeof a === 'object' && a !== null && !Array.isArray(a) ? '::jsonb' : ''}`).join(', ')}) r`, args.map((a) => (typeof a === 'object' && a !== null && !Array.isArray(a) ? JSON.stringify(a) : a)))).r;
  const rulesOf = async (hub: string) => (await db.query(`select position, level, tiers, max_days, suppliers from public.ic_priority_rules where hub_slug = $1 order by position`, [hub])).rows;

  it('makes the cold room a category rule in every hub, first in order', async () => {
    const rows = (await db.query<{ hub_slug: string; priority: number; category: string }>(`select hub_slug, priority, category from public.ic_location_rules where kind = 'cold_room'`)).rows;
    expect(rows).toHaveLength(Number((await one<{ n: string }>(`select count(*) n from public.ic_hub_config`)).n));
    expect(rows.every((r) => r.priority === 1 && r.category === 'carnes')).toBe(true);
    const condesa = await one<{ match_regex: string }>(`select match_regex from public.ic_location_rules where hub_slug = 'mh-condesa' and priority = 10`);
    expect(['B1', 'B01'].map((c) => new RegExp(condesa.match_regex).test(c))).toEqual([false, true]);
  });

  it('seeds the starting rules and days as data, and keeps weekly capacity', async () => {
    expect(await rulesOf('mh-contry')).toHaveLength(4);
    expect(await one(`select priority_days, cold_days, freezer_days from public.ic_hub_config where hub_slug = 'mh-contry'`)).toEqual({ priority_days: [2], cold_days: [3, 4], freezer_days: [5] });
    const bad = await one<{ n: string }>(`select count(*) n from public.ic_roles where abs((select sum(c) from unnest(capacity_by_day) c) - weekly_capacity) > 4`);
    expect(Number(bad.n)).toBe(0);
  });

  it('ic_mv_supply: one city; "Calii MTY" and missing values come from Monterrey', async () => {
    const days = (n: number | string) => JSON.stringify({ 'Shelf life min. user (days)': n });
    await db.query(`insert into public.mv_product_city (sku, city, proveedor, raw) values
      ('SUP1', 'Monterrey', 'Bimbo', $1), ('SUP1', 'CDMX', 'Calii MTY', $2), ('SUP2', 'CDMX', 'Local', $3), ('SUP3', 'CDMX', 'Otro', $4)`, [days(5), '{}', days('12'), days('n/a')]);
    expect((await call<unknown[][]>('ic_mv_supply', 'cdmx')).filter((r) => String(r[0]).startsWith('SUP'))).toEqual([['SUP1', 'Bimbo', 5], ['SUP2', 'Local', 12], ['SUP3', 'Otro', null]]);
  });

  it('saves and copies a list: rules and SKUs travel, racks stay', async () => {
    const pick = (kind: string, key: string, mode = 'include') => ({ kind, key, mode });
    await call('ic_priorities_save', { hub_slug: 'mh-cumbres', rules: [], picks: [pick('rack', 'X-1'), pick('sku', 'OLD')] }, 'test');
    await call('ic_priorities_save', { hub_slug: 'mh-contry', rules: [{ level: 2, tiers: ['0', '1'], max_days: 7, suppliers: ['Bimbo'] }], picks: [pick('rack', 'G-1'), pick('sku', 'AAA111', 'exclude')] }, 'test');
    expect(await rulesOf('mh-contry')).toEqual([{ position: 1, level: 2, tiers: ['0', '1'], max_days: 7, suppliers: ['Bimbo'] }]);
    await call('ic_priorities_copy', 'mh-contry', ['mh-cumbres'], 'test');
    expect(await rulesOf('mh-cumbres')).toEqual(await rulesOf('mh-contry'));
    expect((await db.query(`select kind, key, mode from public.ic_priority_picks where hub_slug = 'mh-cumbres' order by key`)).rows).toEqual([pick('sku', 'AAA111', 'exclude'), pick('rack', 'X-1')]);
    await expect(call('ic_priorities_copy', 'mh-contry', ['mh-contry'], 'test')).rejects.toThrow(/IC_SAME_HUB/);
    await expect(call('ic_priorities_save', { hub_slug: 'nope', rules: [], picks: [] }, 'test')).rejects.toThrow(/IC_HUB_UNKNOWN/);
  });

  it('saves capacity by weekday, keeping weekly capacity, role days and workdays in step', async () => {
    const days = { priority_days: [2], cold_days: [3, 4], freezer_days: [5] };
    const roles = (await db.query<{ role_key: string }>(`select role_key from public.ic_roles where hub_slug = 'mh-contry'`)).rows.map((r) => ({ role: r.role_key, capacity_by_day: r.role_key === 'aux_inv' ? [0, 150, 0, 120, 100, 80, 0] : [0, 0, 0, 0, 0, 0, 0] }));
    await call('ic_schedule_save', { hub_slug: 'mh-contry', ...days, roles }, 'test');
    expect(await one(`select weekly_capacity::int w, days from public.ic_roles where hub_slug = 'mh-contry' and role_key = 'aux_inv'`)).toEqual({ w: 450, days: [2, 4, 5, 6] });
    expect(await one(`select workdays from public.ic_hub_config where hub_slug = 'mh-contry'`)).toEqual({ workdays: [2, 4, 5, 6] });
    await expect(call('ic_schedule_save', { hub_slug: 'mh-contry', ...days, roles: roles.map((r) => ({ ...r, capacity_by_day: [0, 0, 0, 0, 0, 0, 0] })) }, 'test')).rejects.toThrow(/IC_NO_CAPACITY/);
  });

  it('replaces location rules and logs what there was before', async () => {
    const rule = { priority: 50, match_regex: '^CARNES$', normalize_to: null, kind: 'freezer', group_label: null, note: 'x', active: true, category: null };
    await call('ic_location_rules_save', { hub_slug: 'mh-avicola', rules: [rule] }, 'test');
    expect((await db.query(`select kind from public.ic_location_rules where hub_slug = 'mh-avicola'`)).rows).toEqual([{ kind: 'freezer' }]);
    const { n } = await one<{ n: number }>(`select jsonb_array_length(detail->'before') n from public.ic_config_log where action = 'location_rules_save' order by id desc limit 1`);
    expect(n).toBeGreaterThan(1);
  });

  it('locks a hub PIN after ten misses; the status never shows the hash', async () => {
    await call('ic_hub_pin_set', 'mh-contry', 'salt', 'hash', 100000, 'test');
    for (let i = 0; i < 9; i++) await call('ic_hub_pin_attempt', 'mh-contry', false);
    expect(await call('ic_hub_pin_get', 'mh-contry')).toMatchObject({ hash: 'hash', locked: false });
    await call('ic_hub_pin_attempt', 'mh-contry', false);
    expect(await call('ic_hub_pin_get', 'mh-contry')).toMatchObject({ locked: true });
    expect(Object.keys(await call('ic_hub_pin_status'))).toEqual(['mh-contry']);
    expect(JSON.stringify(await call('ic_hub_pin_status'))).not.toContain('hash');
    await call('ic_hub_pin_set', 'mh-contry', null, null, null, 'test');
    expect(await call('ic_hub_pin_get', 'mh-contry')).toBeNull();
  });

  it('gives anon the lists and the two read functions, and nothing else', async () => {
    const can = async (sql: string) => (await one<{ ok: boolean }>(`select ${sql} ok`)).ok;
    for (const t of ['ic_priority_rules', 'ic_priority_picks']) {
      expect(await can(`has_table_privilege('anon', 'public.${t}', 'select')`)).toBe(true);
      expect(await can(`has_table_privilege('anon', 'public.${t}', 'insert, update, delete')`)).toBe(false);
    }
    for (const t of ['ic_hub_pins', 'ic_config_log']) expect(await can(`has_table_privilege('anon', 'public.${t}', 'select')`)).toBe(false);
    for (const f of ['ic_mv_supply(text)', 'ic_hub_pin_status()']) expect(await can(`has_function_privilege('anon', 'public.${f}', 'execute')`)).toBe(true);
    for (const f of ['ic_priorities_save(jsonb, text)', 'ic_priorities_copy(text, text[], text)', 'ic_schedule_save(jsonb, text)', 'ic_location_rules_save(jsonb, text)', 'ic_hub_pin_set(text, text, text, int, text)', 'ic_hub_pin_get(text)', 'ic_hub_pin_attempt(text, boolean)']) {
      expect(await can(`has_function_privilege('anon', 'public.${f}', 'execute')`)).toBe(false);
    }
  });
});

// ───────────── 0012: daily files ─────────────
describe('migration 0012 on PGlite', () => {
  const HUB = 'mh-zapopan';
  const ev = (sku: string, day: string, hhmm = '10:00') => {
    const event_ts = new Date(`${day}T${hhmm}:00-06:00`).toISOString();
    return { sku, barcode: null, login: 'aux.inventario.zap@x.test', role_key: 'aux_inv', event_ts, qty_manual: 1, qty_auto: 2, qty_app: 2, delta: -1, categoria: null, tiers: '0', kg_pz: 'pz', notas: 'nota', src_key: `${HUB}|${sku}|${event_ts}` };
  };
  const load = async (day: string, events: unknown[], stock: unknown[][]) =>
    (await one<{ r: Record<string, unknown> }>(`select public.ic_daily_load($1::jsonb) r`, [JSON.stringify({ hub_slug: HUB, local_date: day, route: 'upload', rows_in: stock.length, file_path: 'x', events, stock })])).r;
  const st = (sku: string, qty: number | null) => [sku, qty, '[X-1-1]', 0, null, 1];
  const stock = async () => (await one<{ r: unknown }>(`select public.ic_sku_stock('${HUB}') r`)).r;
  const missed = async (day: string) => (await db.query<{ sku: string }>(`select sku from public.ic_stock_missed where hub_slug = '${HUB}' and local_date = $1 order by sku`, [day])).rows.map((r) => r.sku);

  it('stores confirmations once, the stock nobody confirmed, and the current stock', async () => {
    const d = await plusDays(-2);
    await db.query(`insert into public.ic_conf_events (hub_slug, sku, login, role_key, local_date, event_ts, qty_app, src_key) values ('${HUB}', 'ZZZ001', 'x', 'aux_inv', $1, $2, 9, $3)`, [d, ev('ZZZ001', d).event_ts, ev('ZZZ001', d).src_key]); // came through the Sheet
    expect(await load(d, [ev('ZZZ001', d), ev('ZZZ002', d)], [st('ZZZ001', 4), st('ZZZ002', 0), st('ZZZ003', 7), st('ZZZ004', 0), st('ZZZ005', -1), st('ZZZ006', null)]))
      .toMatchObject({ rows: 6, confirmed: 2, new: 1, with_stock: 2, missed: 1, stock_updated: true });
    expect(await missed(d)).toEqual(['ZZZ003']);
    expect(await stock()).toEqual([['ZZZ001', 4], ['ZZZ002', 0], ['ZZZ003', 7], ['ZZZ004', 0], ['ZZZ005', -1]]);
  });
  it('replaces the same day, and an older day never replaces newer stock', async () => {
    const d = await plusDays(-2);
    const old = await plusDays(-3);
    expect(await load(d, [ev('ZZZ001', d), ev('ZZZ003', d)], [st('ZZZ001', 5), st('ZZZ003', 6), st('ZZZ007', 1)])).toMatchObject({ new: 1, missed: 1 });
    expect(await missed(d)).toEqual(['ZZZ007']);
    expect(await load(old, [], [st('ZZZ008', 3)])).toMatchObject({ stock_updated: false, missed: 1 });
    expect(await missed(d)).toEqual(['ZZZ007']);
    expect(await stock()).toEqual([['ZZZ001', 5], ['ZZZ002', 2], ['ZZZ003', 6], ['ZZZ007', 1]]); // ZZZ002 left the file: last confirmed
    expect((await one<{ n: number }>(`select count(*)::int n from public.ic_daily_files where hub_slug = '${HUB}'`)).n).toBe(2);
  });
  it('a confirmation newer than the file wins', async () => {
    const d = await plusDays(-1);
    await db.query(`insert into public.ic_conf_events (hub_slug, sku, login, role_key, local_date, event_ts, qty_app, src_key) values ('${HUB}', 'ZZZ001', 'x', 'aux_inv', $1, $2, 11, $3)`, [d, ev('ZZZ001', d).event_ts, ev('ZZZ001', d).src_key]);
    expect(await stock()).toContainEqual(['ZZZ001', 11]);
  });
  it('a day with its file and no confirmations is covered, and old unconfirmed stock is cleaned up', async () => {
    const t = await today();
    await db.query(`insert into public.ic_stock_missed values ('${HUB}', $1, 'OLD', 1)`, [await plusDays(-91)]);
    await load(t, [], [st('ZZZ001', 2)]);
    expect((await one<{ r: { last_local_date: string } }>(`select public.ic_conf_for_plan('${HUB}', $1, $1) r`, [t])).r.last_local_date).toBe(t);
    expect((await one<{ n: number }>(`select count(*)::int n from public.ic_stock_missed where sku = 'OLD'`)).n).toBe(0);
    expect((await one<{ d: string }>(`select public.ic_stock_date('${HUB}')::text d`)).d).toBe(t);
    await expect(load(await plusDays(1), [], [])).rejects.toThrow('IC_DATE');
  });
  it('shows the latest file and the database size', async () => {
    const { r } = await one<{ r: { db_bytes: number; hubs: { hub_slug: string; file: unknown }[] } }>(`select public.ic_source_freshness() r`);
    expect(r.db_bytes).toBeGreaterThan(0);
    expect(r.hubs.find((h) => h.hub_slug === HUB)!.file).toMatchObject({ date: await today(), rows: 1, missed: 1 });
    expect(r.hubs.find((h) => h.hub_slug === 'mh-cumbres')!.file).toBeNull();
  });
  it('keeps the originals private and the new tables away from anon', async () => {
    expect((await one<{ public: boolean }>(`select public from storage.buckets where id = 'ic-registros'`)).public).toBe(false);
    for (const t of ['ic_daily_files', 'ic_stock_current', 'ic_stock_missed']) expect((await one<{ ok: boolean }>(`select has_table_privilege('anon', 'public.${t}', 'select, insert, update, delete') ok`)).ok).toBe(false);
    expect((await one<{ ok: boolean }>(`select has_function_privilege('anon', 'public.ic_daily_load(jsonb)', 'execute') ok`)).ok).toBe(false);
    for (const f of ['ic_stock_date(text)', 'ic_sku_stock(text)', 'ic_source_freshness()', 'ic_conf_for_plan(text, date, date)']) expect((await one<{ ok: boolean }>(`select has_function_privilege('anon', 'public.${f}', 'execute') ok`)).ok).toBe(true);
  });
});

describe('migration 0013 on PGlite: programs imported from the sheets', () => {
  const call = async (p: unknown) => (await one<{ r: { plan_id: number; cycle_no: number; previous_plan: number | null; units: number } }>(`select public.ic_plan_import($1::jsonb, 'test') r`, [JSON.stringify(p)])).r;
  const sheet = async () => ({ ...(await draftPayload('2026-12-08', '2026-12-09')), hub_slug: 'mh-zapopan', generator_version: 'hoja-1', cycle_start: '2026-12-07' });
  const status = async (id: number) => (await one<{ status: string }>(`select status from public.ic_plans where id = $1`, [id])).status;

  it('becomes the active plan without touching the draft, and importing again replaces the import', async () => {
    const draft = (await one<{ r: { plan_id: number } }>(`select public.ic_plan_save_draft($1::jsonb, 'test') r`, [JSON.stringify({ ...(await sheet()), generator_version: 'v1.0.0' })])).r.plan_id;
    const a = await call(await sheet());
    expect(a).toMatchObject({ cycle_no: 1, previous_plan: null, units: 3 });
    const b = await call(await sheet());
    expect(b).toMatchObject({ cycle_no: 1, previous_plan: a.plan_id });
    expect([await status(draft), await status(a.plan_id), await status(b.plan_id)]).toEqual(['draft', 'closed', 'active']);

    await expect(db.query(`insert into public.ic_week_closes (plan_id, week, sorting_version) values ($1, 1, 'v1')`, [b.plan_id])).rejects.toThrow(/IC_SHEET_PLAN/);

    // Going live: the draft is activated, and from then on the sheet can't replace it.
    await db.query(`select public.ic_plan_activate($1, 'test')`, [draft]);
    expect(await status(b.plan_id)).toBe('closed');
    await expect(call(await sheet())).rejects.toThrow(/IC_ACTIVE_GENERATED/);
    expect(await status(draft)).toBe('active');
  });
  it('refuses a generated plan, an unknown hub and an empty program, and leaves nothing behind', async () => {
    const count = async () => Number((await one<{ n: string }>(`select count(*) n from public.ic_plans`)).n);
    const before = await count();
    const p = { ...(await sheet()), hub_slug: 'mh-condesa' };
    await expect(call({ ...p, generator_version: 'v1.0.0' })).rejects.toThrow(/IC_NOT_SHEET/);
    await expect(call({ ...p, hub_slug: 'mh-nada' })).rejects.toThrow(/IC_HUB_UNKNOWN/);
    await expect(call({ ...p, slots: p.slots.map((s) => ({ ...s, items: [] })) })).rejects.toThrow(/IC_EMPTY_PLAN/);
    expect(await count()).toBe(before);
  });
  it('is closed to anon', async () => {
    for (const f of ['ic_plan_import(jsonb, text)', 'ic_plan_insert_slots(bigint, text, jsonb)']) {
      expect((await one<{ ok: boolean }>(`select has_function_privilege('anon', 'public.${f}', 'execute') ok`)).ok).toBe(false);
    }
  });
});

describe('migration 0015 on PGlite: editing the active plan', () => {
  const rpc = async <T>(sql: string, args: unknown[]) => (await one<{ r: T }>(`select ${sql} r`, args)).r;
  const where = async (plan: number) => (await db.query<{ k: string; d: string; role: string; origin: string; id: number }>(
    `select u.unit_key k, s.day::text d, r.role_key role, u.origin, u.id from public.ic_slot_units u join public.ic_slots s on s.id = u.slot_id join public.ic_roles r on r.id = s.role_id where u.plan_id = $1 order by u.unit_key, u.id`, [plan])).rows;
  const setup = async () => {
    await db.exec(`delete from public.ic_plans where hub_slug = 'mh-guadalupe'`);
    const [d0, d1, d2] = [await today(), await plusDays(1), await plusDays(2)];
    const p = { ...(await draftPayload(d1, d2)), hub_slug: 'mh-guadalupe', generator_version: 'hoja-1' };
    p.slots.push({ ...p.slots[0]!, day: await plusDays(-1), items: [{ ...p.slots[0]!.items[0]!, unit_key: 'PAST' }] });
    const { plan_id: active } = await rpc<{ plan_id: number }>(`public.ic_plan_import($1::jsonb, 'test')`, [JSON.stringify(p)]);
    const { plan_id: draft } = await rpc<{ plan_id: number }>(`public.ic_plan_edit_start($1, false, 'test')`, [active]);
    const move = async (key: string, day: string, role: string) => rpc(`public.ic_plan_move($1, $2, $3, $4, 'test')`, [draft, (await where(draft)).find((u) => u.k === key)!.id, day, role]);
    return { active, draft, move, d0, d1, d2 };
  };

  it('publishes into the same plan: same id, cycle and visits; the draft is gone', async () => {
    const { active, draft, move, d1, d2 } = await setup();
    const before = await where(active);
    expect((await where(draft)).map((u) => [u.k, u.d])).toEqual(before.map((u) => [u.k, u.d]));
    await move('A-1', d2, 'lider_am');
    expect(await where(active)).toEqual(before); // nothing yet
    const r = await rpc<{ plan_id: number; moved: number; skipped: unknown[] }>(`public.ic_plan_edit_publish($1, 'test')`, [draft]);
    expect(r).toMatchObject({ plan_id: active, moved: 1, skipped: [] });
    const after = await where(active);
    expect(after.map((u) => u.id)).toEqual(before.map((u) => u.id));
    expect(after.find((u) => u.k === 'A-1')).toMatchObject({ d: d2, role: 'lider_am', origin: 'coordinator' });
    expect(after.find((u) => u.k === 'A-2')).toMatchObject({ d: d1, origin: 'generated' });
    expect((await db.query(`select status, cycle_no from public.ic_plans where hub_slug = 'mh-guadalupe'`)).rows).toEqual([{ status: 'active', cycle_no: 1 }]);
  });

  it('never rewrites a day that passed while the draft waited', async () => {
    const { active, draft, move, d1, d2 } = await setup();
    await move('A-1', d2, 'lider_am');
    await move('A-2', d2, 'lider_am');
    // The next day arrives for A-1 only: its visit in the active plan is now in the past.
    const past = await one<{ id: number }>(`select id from public.ic_slots where plan_id = $1 and day = $2`, [active, await plusDays(-1)]);
    await db.query(`update public.ic_slot_units set slot_id = $1 where plan_id = $2 and unit_key = 'A-1'`, [past.id, active]);
    const r = await rpc<{ moved: number; skipped: { unit_key: string }[] }>(`public.ic_plan_edit_publish($1, 'test')`, [draft]);
    expect([r.moved, r.skipped.map((s) => s.unit_key)]).toEqual([1, ['A-1']]);
    expect((await where(active)).find((u) => u.k === 'A-1')!.d).toBe(await plusDays(-1));
    expect(d1 < d2).toBe(true);
  });

  it('refuses to lose a draft unasked, to activate an edit, and to publish over another plan', async () => {
    const { active, draft } = await setup();
    await expect(rpc(`public.ic_plan_edit_start($1, false, 'test')`, [active])).rejects.toThrow(/IC_DRAFT_EXISTS/);
    await expect(rpc(`public.ic_plan_activate($1, 'test')`, [draft])).rejects.toThrow(/IC_IS_EDIT/);
    await db.query(`update public.ic_plans set status = 'closed' where id = $1`, [active]);
    await expect(rpc(`public.ic_plan_edit_publish($1, 'test')`, [draft])).rejects.toThrow(/IC_EDIT_STALE/);
    await rpc(`public.ic_plan_edit_discard($1, 'test')`, [draft]);
    expect(Number((await one<{ n: string }>(`select count(*) n from public.ic_plans where id = $1`, [draft])).n)).toBe(0);
  });

  it('only drafts copied from an active plan are published or discarded; all closed to anon', async () => {
    const own = (await rpc<{ plan_id: number }>(`public.ic_plan_save_draft($1::jsonb, 'test')`, [JSON.stringify(await draftPayload(await plusDays(1), await plusDays(2)))])).plan_id;
    await expect(rpc(`public.ic_plan_edit_publish($1, 'test')`, [own])).rejects.toThrow(/IC_NOT_EDIT/);
    await expect(rpc(`public.ic_plan_edit_discard($1, 'test')`, [own])).rejects.toThrow(/IC_NOT_EDIT/);
    for (const f of ['ic_plan_edit_start(bigint, boolean, text)', 'ic_plan_edit_publish(bigint, text)', 'ic_plan_edit_discard(bigint, text)']) {
      expect((await one<{ ok: boolean }>(`select has_function_privilege('anon', 'public.${f}', 'execute') ok`)).ok).toBe(false);
    }
  });
});

describe('migration 0014 on PGlite: flags, stock of a past day, half-loaded days', () => {
  const HUB = 'mh-guadalupe';
  const r = async <T>(sql: string, params: unknown[] = []) => (await one<{ r: T }>(`select ${sql} r`, params)).r;
  const add = async (o: Record<string, unknown> = {}) => r<{ id: number }>(`public.ic_flag_add($1::jsonb)`, [JSON.stringify({ hub_slug: HUB, sku: 'AAA111', rack: 'XX-1', place: 'nivel 1', qty: 3, role: 'aux_inv', due_day: await plusDays(-1), ...o })]);
  const list = () => r<{ id: number; name: string; open: boolean }[]>(`public.ic_flag_list('${HUB}')`);

  it('keeps one open flag per product and rack; undone ones disappear', async () => {
    const a = await add();
    expect((await add()).id).toBe(a.id);
    expect(await list()).toMatchObject([{ id: a.id, name: 'Aceite de oliva 500ml', open: true }]);
    await r(`public.ic_flag_undo('${HUB}', $1)`, [a.id]);
    expect(await list()).toEqual([]);
    await expect(r(`public.ic_flag_undo('${HUB}', $1)`, [a.id])).rejects.toThrow(/IC_FLAG_CLOSED/);
  });
  it('closes when solved, or by itself with a later confirmation', async () => {
    const a = await add();
    await expect(r(`public.ic_flag_solve('mh-contry', $1, 't')`, [a.id])).rejects.toThrow(/IC_FLAG_CLOSED/);
    await r(`public.ic_flag_solve('${HUB}', $1, 't')`, [a.id]);
    expect(await list()).toMatchObject([{ id: a.id, open: false }]);
    const b = await add({ sku: 'BBB222' });
    await db.query(`insert into public.ic_conf_events (hub_slug, sku, login, role_key, local_date, event_ts, src_key) values ('${HUB}', 'BBB222', 'x', 'aux_inv', $1, now() + interval '1 minute', 'f1')`, [await today()]);
    expect((await list()).find((f) => f.id === b.id)!.open).toBe(false);
    await db.query(`delete from public.ic_conf_events where src_key = 'f1'`);
  });
  it('refuses what does not exist, and anon only reads', async () => {
    await expect(add({ hub_slug: 'mh-nada' })).rejects.toThrow(/IC_HUB_UNKNOWN/);
    for (const bad of [{ sku: 'NADA' }, { role: 'jefe' }, { due_day: await plusDays(1) }, { due_day: null }]) await expect(add(bad)).rejects.toThrow(/IC_FLAG_INVALID/);
    const can = (f: string) => r<boolean>(`has_function_privilege('anon', 'public.${f}', 'execute')`);
    for (const f of ['ic_flag_add(jsonb)', 'ic_flag_undo(text, bigint)', 'ic_flag_solve(text, bigint, text)']) expect(await can(f)).toBe(false);
    for (const f of ['ic_flag_list(text)', 'ic_stock_on(text, jsonb)', 'ic_conf_for_plan(text, date, date)']) expect(await can(f)).toBe(true);
    expect(await r<boolean>(`has_table_privilege('anon', 'public.ic_flags', 'select, insert, update, delete')`)).toBe(false);
  });
  it('answers what had stock on each day, and which days have a file', async () => {
    const [d, e] = [await plusDays(-2), await plusDays(-3)];
    await db.query(`insert into public.ic_daily_files (hub_slug, local_date, route, rows_in, confirmed, with_stock, missed) values ('${HUB}', $1, 'upload', 2, 0, 1, 1)`, [d]);
    await db.query(`insert into public.ic_stock_missed values ('${HUB}', $1, 'AAA111', 4)`, [d]);
    expect(await r(`public.ic_stock_on('${HUB}', $1::jsonb)`, [JSON.stringify([[d, 'AAA111'], [d, 'BBB222'], [e, 'AAA111']])])).toEqual({ days: [d], had: [[d, 'AAA111']] });
    expect(await r(`public.ic_stock_on('${HUB}', '[]')`)).toEqual({ days: [], had: [] });
    await db.query(`delete from public.ic_daily_files where hub_slug = '${HUB}'`);
  });
  it('a day copied before it ended is not covered until the next copy', async () => {
    const [day, before] = [await plusDays(-1), await plusDays(-2)];
    const through = () => r<{ last_local_date: string }>(`public.ic_conf_for_plan('${HUB}', $1, $2)`, [before, await0]).then((x) => x.last_local_date);
    const await0 = await today();
    const imp = async (on: string) => (await one<{ id: number }>(`insert into public.ic_conf_imports (source, rows_in, at) values ('ic_confirmaciones', 1, ($1::date + time '23:52') at time zone 'America/Monterrey') returning id`, [on])).id;
    const conf = async (key: string, id: number) => db.query(`insert into public.ic_conf_events (hub_slug, sku, login, role_key, local_date, event_ts, src_key, import_id) values ('${HUB}', 'AAA111', 'x', 'aux_inv', $1, ($1::date + time '10:00') at time zone 'America/Monterrey', $2, $3)`, [day, key, id]);
    await conf('half', await imp(day));
    expect(await through()).toBe(before);
    await conf('rest', await imp(await0));
    expect(await through()).toBe(day);
  });
});

// ───────────── 0018, 0020: deltas ─────────────
describe('ic_deltas on PGlite (0020: daily files and Masterview prices)', () => {
  type R = { days: number; first: string; groups: Record<string, unknown>[]; rows: unknown[][]; names: Record<string, string>; fixed: { sku: string; halves: { money: number; note: string | null }[] }[] };
  const deltas = async (from: string, to: string) => (await one<{ r: R }>(`select public.ic_deltas('mh-condesa', $1, $2) r`, [from, to])).r;
  let k = 0;
  const add = (sku: string, day: string, conf: number | null, delta: number | null, o: { role?: string; login?: string; kg?: boolean; note?: string } = {}) =>
    db.query(`insert into public.ic_conf_events (hub_slug, sku, login, role_key, local_date, event_ts, qty_conf, delta, delta_money, kg_pz, notas, src_key)
      values ('mh-condesa', $1, $2, $3, $4, $4::date + interval '16 hours', $5, $6, 9999, $7, $8, $9)`,
    [sku, o.login ?? 'aux.inventario.x@x.test', o.role ?? 'aux_inv', day, conf, delta, o.kg ? 'Kg' : 'Pz', o.note ?? null, `dlt${k++}`]);

  it('uses the city price, the $ expected, and only rows of a daily file; no e-mails', async () => {
    await db.exec(`insert into public.mv_product_city (sku, city, raw) values
      ('DLT001', 'Monterrey', '{"Source Price (Sin IVA)":"99"}'), ('DLT001', 'CDMX', '{"Source Price (Sin IVA)":"10"}'),
      ('DLT002', 'Monterrey', '{"Source Price (Sin IVA)":"2.5"}'), ('DLT002', 'CDMX', '{"Source Price (Sin IVA)":"-"}')`);
    await add('DLT001', '2031-03-03', 24, -6);
    await add('DLT001', '2031-03-04', null, -50); // came through the Sheet: no qty_conf, not counted
    await add('DLT002', '2031-03-04', 0, 4); // the system had less than nothing: expected 0
    await add('DLT002', '2031-03-05', 10, 0.05, { kg: true, role: 'extra', login: 'ana.ruiz@x.test', note: 'avisar a jefe@x.test hoy' });
    await add('DLT003', '2031-03-05', 5, 1, { role: 'extra', login: 'ana.ruiz@x.test' });
    const r = await deltas('2031-03-01', '2031-03-05');
    expect(r).toMatchObject({ days: 3, first: '2031-03-03', fixed: [] });
    expect(r.groups).toEqual([
      { role: 'aux_inv', name: null, cat: null, n: 2, expected: 300, expected_qty: 30 },
      { role: 'extra', name: 'Ana Ruiz', cat: null, n: 2, expected: 24.88, expected_qty: 13.95 },
    ]);
    expect(r.rows).toEqual([
      ['DLT001', '2031-03-03', 'aux_inv', null, null, -6, 0, -60, null], ['DLT002', '2031-03-04', 'aux_inv', null, null, 4, 0, 10, null],
      ['DLT002', '2031-03-05', 'extra', 'Ana Ruiz', null, 0.05, 1, 0.13, 'avisar a  hoy'], ['DLT003', '2031-03-05', 'extra', 'Ana Ruiz', null, 1, 0, null, null],
    ]);
    expect(JSON.stringify(r)).not.toMatch(/@/);
  });
  it('an error and its correction leave the totals together, and are listed', async () => {
    await db.exec(`insert into public.mv_product_city (sku, city, raw) select s, 'CDMX', '{"Source Price (Sin IVA)":"10"}' from unnest(array['PAR1','PAR2','PAR3','PAR4','PAR5']) s`);
    await add('PAR1', '2031-05-05', 800, 750, { note: 'error de captura' }); // Monday
    await add('PAR1', '2031-05-06', 50, 2); // a small one in between doesn't break it
    await add('PAR1', '2031-05-07', 50, -735);
    await add('PAR1', '2031-05-08', 800, 740); // a third one: the 2nd is already used
    await add('PAR2', '2031-05-05', 10, 100); await add('PAR2', '2031-05-06', 10, -80); // not close enough
    await add('PAR3', '2031-05-05', 10, -14413, { note: 'se multiplicó por la caja' }); // no other half
    await add('PAR4', '2031-05-05', 10, 20); await add('PAR4', '2031-05-06', 10, -20); // under $300
    await add('PAR5', '2031-05-01', 100, 100); await add('PAR5', '2031-05-09', 1, -100); // 8 days
    const r = await deltas('2031-05-01', '2031-05-10');
    expect(r.fixed.map((f) => [f.sku, f.halves.map((h) => [h.money, h.note])])).toEqual([['PAR1', [[7500, 'error de captura'], [-7350, null]]]]);
    expect(r.rows.filter((x) => x[0] === 'PAR1').map((x) => x[7])).toEqual([20, 7400]);
    expect(r.rows.find((x) => x[0] === 'PAR3')).toEqual(['PAR3', '2031-05-05', 'aux_inv', null, null, -14413, 0, -144130, 'se multiplicó por la caja']);
    expect(r.rows).toHaveLength(9);
    expect(r.groups[0]).toMatchObject({ n: 11 });
    await add('PAR6', '2031-05-05', 10, 40); await add('PAR6', '2031-05-06', 10, -39); // no price: 30 pieces or more
    expect((await deltas('2031-05-01', '2031-05-10')).fixed.map((f) => f.sku)).toContain('PAR6');
    // The first half is before the window: the correction still leaves the totals.
    expect((await deltas('2031-05-07', '2031-05-07'))).toMatchObject({ groups: [{ n: 1, expected: 0 }], rows: [], fixed: [{ sku: 'PAR1' }] });
  });
  it("the daily file's numbers replace the ones the Sheet brought", async () => {
    const e = { sku: 'FIL1', barcode: null, login: 'x@x.test', role_key: 'aux_inv', event_ts: '2026-01-05T16:00:00.000Z', qty_manual: 2, qty_conf: 120, qty_auto: 117, qty_app: 117, delta: -7, categoria: null, tiers: null, kg_pz: 'Pz', notas: 'mna', src_key: 'fil1' };
    await db.query(`insert into public.ic_conf_events (hub_slug, sku, login, role_key, local_date, event_ts, qty_manual, delta, delta_money, src_key) values ('mh-condesa', 'FIL1', 'x', 'lider_am', '2026-01-05', $1, 2, -9, -90, 'fil1')`, [e.event_ts]);
    const p = JSON.stringify({ hub_slug: 'mh-condesa', local_date: '2026-01-05', route: 'auto', rows_in: 1, file_path: 'x', events: [e], stock: [] });
    expect((await one<{ r: unknown }>(`select public.ic_daily_load($1::jsonb) r`, [p])).r).toMatchObject({ confirmed: 1, new: 0 });
    expect(await one(`select role_key, qty_conf::float, delta::float, delta_money, notas from public.ic_conf_events where src_key = 'fil1'`)).toEqual({ role_key: 'lider_am', qty_conf: 120, delta: -7, delta_money: null, notas: 'mna' });
  });
});

describe('ic_coverage on PGlite (0022)', () => {
  const cover = async (ranges: string[][]) => (await one<{ r: { catalog: number; stock: number; by: Record<string, number[]> } }>(`select public.ic_coverage('mh-avicola', $1::jsonb) r`, [JSON.stringify(ranges)])).r;

  it('counts each product once, by role and for the hub; a zero or a day without file is not stock confirmed', async () => {
    const ev = (sku: string, role: string, day: string, auto: number) => ({ sku, role_key: role, login: 'x@calii.com', event_ts: `${day}T18:00:00Z`, qty_manual: auto, qty_conf: auto, qty_auto: auto, delta: 0, src_key: `cov|${sku}|${role}|${day}` });
    const load = (day: string, events: object[], stock: unknown[][]) =>
      one(`select public.ic_daily_load($1::jsonb)`, [JSON.stringify({ hub_slug: 'mh-avicola', local_date: day, route: 'auto', rows_in: 5, events, stock })]);
    const row = (sku: string, qty: number) => [sku, qty, null, null, null, null];
    await load('2026-10-05', [ev('CV1', 'aux_inv', '2026-10-05', 4), ev('CV2', 'aux_inv', '2026-10-05', 0)], [row('CV1', 4), row('CV2', 0), row('CV3', 2), row('CV4', 0), row('CV5', 0)]);
    await load('2026-10-06', [ev('CV1', 'aux_cal', '2026-10-06', 3)], [row('CV1', 3), row('CV2', 6), row('CV3', 2), row('CV4', 0), row('CV5', 0)]);
    await db.query(`insert into public.ic_conf_events (hub_slug, sku, role_key, local_date, event_ts, qty_auto, src_key) values ('mh-avicola', 'CV4', 'aux_inv', '2026-10-07', '2026-10-07T18:00:00Z', 9, 'cov|nofile')`);

    // CV2 was confirmed as 0 one day and had units the next: it had stock, and nobody confirmed it.
    expect(await cover([['2026-10-05', '2026-10-06']])).toEqual({ catalog: 5, stock: 3, by: { '': [2, 1], aux_inv: [2, 1], aux_cal: [1, 1] } });
    expect(await cover([['2026-10-05', '2026-10-05'], ['2026-10-07', '2026-10-07']])).toEqual({ catalog: 5, stock: 2, by: { '': [3, 1], aux_inv: [3, 1] } });
    expect((await cover([['2026-10-01', '2026-10-02']])).by).toEqual({ '': [0, 0] });
    await expect(cover([['2026-10-05', '2026-10-01']])).rejects.toThrow('IC_RANGE');
  });
});

describe('ic_history on PGlite (0024)', () => {
  const HUB = 'mh-san-nicolas';
  const file = (from: string, to: string) => db.query(`insert into public.ic_daily_files (hub_slug, local_date, route, rows_in, confirmed, with_stock, missed) select '${HUB}', d::date, 'auto', 1, 0, 1, 1 from generate_series($1::date, $2::date, '1 day') d on conflict do nothing`, [from, to]);
  const save = async (days: unknown[][], force = false, start = '2032-03-01') => (await one<{ r: Record<string, number> }>(`select public.ic_history_save($1::jsonb) r`, [JSON.stringify({
    hub_slug: HUB, cycle_no: 3, cycle_start: start, cycle_weeks: 4, force, days: days.map(([day, role, assigned, done, confirmed, delta]) => ({ day, role, assigned, done, confirmed, delta })) })])).r;
  const read = async () => (await one<{ r: unknown[][] }>(`select public.ic_history_days() r`)).r.filter((x) => x[0] === HUB);

  it('recalculates a day until its files run 7 days past it, then keeps it; force rewrites it', async () => {
    await file('2032-03-01', '2032-03-08'); // Monday to Monday
    const days = [['2032-03-01', 'aux_inv', 10, 8, 9, 50], ['2032-03-01', 'extra', 0, 0, 2, null], ['2032-03-02', 'aux_inv', 10, 5, 5, 1], ['2032-03-10', 'aux_inv', 10, 0, 0, 0]];
    // March 10 has no file: it isn't saved as a day without work.
    expect(await save(days)).toEqual({ ok: true, saved: 3, days: 2, final: 1 });
    expect(await read()).toEqual([[HUB, '2032-03-01', 3, '2032-03-01', 4, 10, 8, 11, 50], [HUB, '2032-03-02', 3, '2032-03-01', 4, 10, 5, 5, 1]]);
    const again = [['2032-03-01', 'aux_inv', 99, 1, 1, 1], ['2032-03-01', 'aux_cal', 5, 5, 5, 0], ['2032-03-02', 'aux_inv', 10, 7, 7, 3]];
    await save(again);
    expect((await read()).map((x) => x.slice(5))).toEqual([[10, 8, 11, 50], [10, 7, 7, 3]]);
    await save(again, true);
    expect((await read()).map((x) => x.slice(5))).toEqual([[104, 6, 6, 1], [10, 7, 7, 3]]);
  });
  it('a missing file keeps the day open', async () => {
    await file('2032-03-09', '2032-03-10');
    await db.query(`delete from public.ic_daily_files where hub_slug = '${HUB}' and local_date = '2032-03-05'`);
    expect(await save([['2032-03-02', 'aux_inv', 10, 7, 7, 3]])).toMatchObject({ final: 1 }); // only March 1, already final
  });
  it('rejects empty or foreign days, and only the service writes', async () => {
    await expect(save([])).rejects.toThrow('IC_HISTORY_INVALID');
    await expect(save([['2032-04-01', 'aux_inv', 1, 1, 1, 0]])).rejects.toThrow('IC_HISTORY_INVALID');
    const can = await one(`select has_function_privilege('anon', 'public.ic_history_save(jsonb)', 'execute') w, has_table_privilege('anon', 'public.ic_history', 'select, insert, update, delete') t, has_function_privilege('anon', 'public.ic_history_days()', 'execute') r`);
    expect(can).toEqual({ w: false, t: false, r: true });
  });
});

describe('the next cycle on PGlite (0025)', () => {
  const HUB = 'mh-guadalupe';
  const item = { unit_key: 'A-1', unit_kind: 'shelf', layer: 'rotation', load: 1, sku_count: 1, loose_count: 0, positive_est: 1, walk_rank: 0 };
  const plan = (start: string) => JSON.stringify({ hub_slug: HUB, cycle_start: start, cycle_weeks: 4, rotation_mode: 'physical', generator_version: 'v2', params: {}, report: {},
    slots: [{ week: 1, global_week: 1, day: start, role: 'aux_inv', capacity: 10, extra: false, notes: [], items: [item] }] });
  const save = (start: string, today: string) => one<{ r: { plan_id: number; cycle_no: number } }>(`select public.ic_cycle_save($1::jsonb, $2::date) r`, [plan(start), today]);
  const activate = (today: string) => one<{ r: { plan_id: number; previous_plan: number } }>(`select public.ic_cycle_activate($1, $2::date) r`, [HUB, today]);

  it('saves from Friday, never twice, and activates from Sunday', async () => {
    await db.query(`delete from public.ic_plans where hub_slug = $1`, [HUB]);
    await expect(save('2034-01-30', '2034-01-27')).rejects.toThrow('IC_NO_ACTIVE');
    const first = (await one<{ r: { plan_id: number } }>(`select public.ic_plan_save_draft($1::jsonb, 'test') r`, [plan('2034-01-02')])).r.plan_id; // ends Sunday Jan 29
    await db.query(`select public.ic_plan_activate($1, 'test')`, [first]);
    await expect(save('2034-01-30', '2034-01-26')).rejects.toThrow('IC_CYCLE_RUNNING');
    await expect(save('2034-01-23', '2034-01-27')).rejects.toThrow('IC_CYCLE_START');
    await expect(activate('2034-01-29')).rejects.toThrow('IC_PLAN_NOT_FOUND');
    const next = (await save('2034-01-30', '2034-01-27')).r;
    expect(next.cycle_no).toBe(2);
    await expect(save('2034-01-30', '2034-01-28')).rejects.toThrow('IC_DRAFT_EXISTS');
    await expect(activate('2034-01-28')).rejects.toThrow('IC_CYCLE_RUNNING');
    expect((await activate('2034-01-29')).r).toMatchObject({ plan_id: next.plan_id, previous_plan: first });
    await expect(activate('2034-01-29')).rejects.toThrow('IC_CYCLE_RUNNING'); // the new one has just begun
  });
  it('an edit of the active plan waits until the cycle is over', async () => {
    const { id } = await one<{ id: number }>(`select id from public.ic_plans where hub_slug = $1 and status = 'active'`, [HUB]); // ends Feb 26
    await db.query(`select public.ic_plan_edit_start($1, false, 'test')`, [id]);
    await expect(save('2034-02-27', '2034-02-24')).rejects.toThrow('IC_DRAFT_EXISTS');
    await expect(activate('2034-02-26')).rejects.toThrow('IC_PLAN_NOT_FOUND');
    expect((await save('2034-02-27', '2034-02-26')).r.cycle_no).toBe(3);
  });
  it('gives the morning lead no Monday, and only the service can call it', async () => {
    expect(await one(`select days, weekly_capacity, capacity_by_day from public.ic_roles where hub_slug = 'mh-cumbres' and role_key = 'lider_am'`)).toEqual({ days: [2, 3, 4, 5], weekly_capacity: 245, capacity_by_day: [0, 60, 75, 50, 60, 0, 0] });
    expect(await one(`select has_function_privilege('anon', 'public.ic_cycle_save(jsonb, date)', 'execute') s, has_function_privilege('anon', 'public.ic_cycle_activate(text, date)', 'execute') a`)).toEqual({ s: false, a: false });
  });
});

describe('new racks during a cycle on PGlite (0026)', () => {
  const HUB = 'mh-avicola';
  const item = (unit_key: string) => ({ unit_key, unit_kind: 'shelf', layer: 'rotation', load: 1, sku_count: 1, loose_count: 0, positive_est: 1, walk_rank: 0 });
  const slot = (day: string, keys: string[]) => ({ week: 1, global_week: 1, day, role: 'aux_inv', capacity: 10, extra: false, notes: [], items: keys.map(item) });
  const sync = async (plan_id: number, add: unknown[], remove: string[], today: string) => (await one<{ r: unknown }>(`select public.ic_plan_new_racks($1::jsonb, $2::date) r`, [JSON.stringify({ hub_slug: HUB, plan_id, add, remove }), today])).r;
  const keys = async (id: number) => (await db.query<{ k: string }>(`select s.day || ' ' || u.unit_key || ' ' || u.origin k from public.ic_slot_units u join public.ic_slots s on s.id = u.slot_id where u.plan_id = $1 order by 1`, [id])).rows.map((x) => x.k);

  it('adds once, only after today, and removes only what it added', async () => {
    await db.query(`delete from public.ic_plans where hub_slug = $1`, [HUB]);
    const p = (version: string) => JSON.stringify({ hub_slug: HUB, cycle_start: '2034-05-01', cycle_weeks: 4, rotation_mode: 'physical', generator_version: version, params: {}, report: {}, slots: [slot('2034-05-01', ['A-1']), slot('2034-05-02', ['A-2']), slot('2034-05-03', [])] });
    const { id } = await one<{ id: number }>(`select (public.ic_plan_save_draft($1::jsonb, 'test')->>'plan_id')::bigint id`, [p('v2')]);
    const add = (unit_key: string, day: string) => ({ ...item(unit_key), day, role: 'aux_inv' });
    await expect(sync(id, [add('N-1', '2034-05-03')], [], '2034-05-01')).rejects.toThrow('IC_NOT_ACTIVE');
    await db.query(`select public.ic_plan_activate($1, 'test')`, [id]);
    await expect(sync(id, [add('N-1', '2034-05-01')], [], '2034-05-01')).rejects.toThrow('IC_PAST_DAY');
    await expect(sync(id, [add('N-1', '2034-05-04')], [], '2034-05-01')).rejects.toThrow('IC_NO_SLOT');
    expect(await sync(id, [add('N-1', '2034-05-03'), add('A-1', '2034-05-03')], [], '2034-05-01')).toEqual({ added: 1, removed: 0 }); // A-1 had its visit
    expect(await sync(id, [add('N-1', '2034-05-02')], [], '2034-05-01')).toEqual({ added: 0, removed: 0 });
    expect(await keys(id)).toEqual(['2034-05-01 A-1 generated', '2034-05-02 A-2 generated', '2034-05-03 N-1 auto_new_unit']);
    expect(await sync(id, [], ['A-2', 'N-1'], '2034-05-03')).toEqual({ added: 0, removed: 0 }); // its day came
    expect(await sync(id, [], ['A-2', 'N-1'], '2034-05-01')).toEqual({ added: 0, removed: 1 });
    expect((await db.query(`select 1 from public.ic_plan_log where plan_id = $1 and action = 'new_racks'`, [id])).rows).toHaveLength(2);
    expect(await one(`select has_function_privilege('anon', 'public.ic_plan_new_racks(jsonb, date)', 'execute') a`)).toEqual({ a: false });
  });
});

describe('floor maps on PGlite (0027)', () => {
  const save = async (hub: string, base: number) => (await one<{ r: unknown }>(`select public.ic_layout_save($1, $2, '{"items":[{"id":"1"}]}'::jsonb, 'test') r`, [hub, base])).r;

  it('starts with a valid map for Contry and no other hub', async () => {
    const { rows } = await db.query<{ hub_slug: string; layout: unknown }>(`select hub_slug, layout from public.ic_layouts`);
    expect(rows.map((r) => r.hub_slug)).toEqual(['mh-contry']);
    expect(parseLayout(rows[0]!.layout)).toEqual(rows[0]!.layout);
  });
  it('each save is a new version, never over someone else\'s, and only through the service', async () => {
    expect(await save('mh-contry', 1)).toEqual({ ok: true, version: 2 });
    await expect(save('mh-contry', 1)).rejects.toThrow('IC_LAYOUT_CHANGED');
    await expect(save('mh-cumbres', 1)).rejects.toThrow('IC_LAYOUT_MISSING');
    await expect(save('nada', 1)).rejects.toThrow('IC_HUB_UNKNOWN');
    expect(await one(`select count(*)::int n from public.ic_layouts`)).toEqual({ n: 2 });
    expect(await one(`select detail from public.ic_config_log where action = 'layout_save'`)).toEqual({ detail: { version: 2 } });
    expect(await one(`select has_function_privilege('anon', 'public.ic_layout_save(text, int, jsonb, text)', 'execute') f, has_table_privilege('anon', 'public.ic_layouts', 'insert') i, has_table_privilege('anon', 'public.ic_layouts', 'select') s`)).toEqual({ f: false, i: false, s: true });
  });
});

describe('product photos on PGlite (0028)', () => {
  it('returns only new and changed links, and the app may ask', async () => {
    await db.exec(`insert into public.mv_products (sku, name, raw) values
      ('PHA001', 'same', '{"Image URL": "https://x/a.png"}'), ('PHA002', 'changed', '{"Image URL": "https://x/b2.png"}'),
      ('PHA003', 'new', '{"Image URL": "https://x/c.png"}'), ('PHA004', 'none', '{"Image URL": ""}'), ('PHA005', 'odd', '{"Image URL": "javascript:1"}')`);
    const { known } = await one<{ known: unknown }>(`select jsonb_build_object('PHA001', left(md5('https://x/a.png'), 8), 'PHA002', left(md5('https://x/b.png'), 8)) known`);
    expect(await one(`select public.ic_product_photos($1::jsonb) r`, [JSON.stringify(known)])).toEqual({ r: [['PHA002', 'https://x/b2.png'], ['PHA003', 'https://x/c.png']] });
    expect(await one(`select has_function_privilege('anon', 'public.ic_product_photos(jsonb)', 'execute') a`)).toEqual({ a: true });
  });
});
