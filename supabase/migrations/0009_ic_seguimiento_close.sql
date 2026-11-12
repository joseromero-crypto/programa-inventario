-- Phase 3: Seguimiento and the weekly close. Only ic_ objects are created or changed.
--   * ic_conf_for_plan(hub, from, to): confirmations for matching, without e-mails (anon).
--     Each row names a role; coordinators ("extra") get a display name derived from the login's
--     local part ("daniel.cuellar" → "Daniel Cuellar"). The login itself never leaves the database.
--   * ic_unit_snapshots: SKUs per location at the last close, so the next close can tell which
--     SKUs moved onto a location after its visit (service role only).
--   * ic_close_context / ic_week_close_apply: called by ic-admin (service role) after the PIN check.
--   * ic_slot_units.origin gains 'revisit' and 'rescheduled'.

alter table public.ic_slot_units drop constraint ic_slot_units_origin_check;
alter table public.ic_slot_units add constraint ic_slot_units_origin_check
  check (origin in ('generated','coordinator','auto_new_unit','rebalance','revisit','rescheduled'));

-- ───────────── snapshot of the sorting per location ─────────────
create table public.ic_unit_snapshots (
  plan_id          bigint not null references public.ic_plans(id) on delete cascade,
  unit_key         text not null,
  skus             text[] not null default '{}',
  sorting_version  text,
  taken_at         timestamptz not null default now(),
  primary key (plan_id, unit_key)
);
alter table public.ic_unit_snapshots enable row level security;
revoke all on public.ic_unit_snapshots from anon, authenticated;

-- ───────────── confirmations for Seguimiento (anon, no e-mails) ─────────────
-- { last_event_ts, last_local_date, last_import_at, who: [[role_key, name|null], ...],
--   rows: [[sku, local_date, who index, 'HH:MM'], ...] }   at most 70 days per call.
create function public.ic_conf_for_plan(p_hub text, p_from date, p_to date)
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $$
declare
  v      jsonb;
  v_last timestamptz;
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 70 then
    raise exception 'IC_RANGE';
  end if;
  select max(e.event_ts) into v_last from public.ic_conf_events e where e.hub_slug = p_hub;

  with ev as (
    select e.sku, e.local_date, e.event_ts, e.role_key,
           case when e.role_key = 'extra' then
             nullif(initcap(trim(regexp_replace(split_part(coalesce(e.login, ''), '@', 1), '[._-]+', ' ', 'g'))), '')
           end as name
    from public.ic_conf_events e
    where e.hub_slug = p_hub and e.local_date between p_from and p_to
  ),
  w as (
    select d.role_key, d.name, (row_number() over (order by d.role_key, d.name nulls first) - 1)::int as i
    from (select distinct role_key, name from ev) d
  )
  select jsonb_build_object(
    'last_event_ts', v_last,
    'last_local_date', (v_last at time zone 'America/Monterrey')::date,
    'last_import_at', (select max(i.at) from public.ic_conf_imports i),
    'who', coalesce((select jsonb_agg(jsonb_build_array(w.role_key, w.name) order by w.i) from w), '[]'::jsonb),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_array(ev.sku, ev.local_date, w.i, to_char(ev.event_ts at time zone 'America/Monterrey', 'HH24:MI')) order by ev.event_ts)
      from ev join w on w.role_key = ev.role_key and w.name is not distinct from ev.name), '[]'::jsonb)
  ) into v;
  return v;
end
$$;
revoke all on function public.ic_conf_for_plan(text, date, date) from public;
grant execute on function public.ic_conf_for_plan(text, date, date) to anon, authenticated, service_role;

-- ───────────── weekly close (service role only) ─────────────

-- Everything the close needs about one plan, in one read.
create function public.ic_close_context(p_plan_id bigint)
returns jsonb
language sql
stable
set search_path to ''
as $$
  select jsonb_build_object(
    'plan', jsonb_build_object('id', p.id, 'hub_slug', p.hub_slug, 'status', p.status, 'cycle_start', p.cycle_start, 'cycle_weeks', p.cycle_weeks),
    'cfg', jsonb_build_object('done_ratio', h.done_ratio, 'late_window_days', h.late_window_days, 'workdays', to_jsonb(h.workdays), 'moved_threshold', h.moved_threshold),
    'today', (now() at time zone 'America/Monterrey')::date,
    'slots', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', s.id, 'week', s.week, 'day', s.day, 'role', r.role_key, 'capacity', s.capacity, 'extra', s.extra,
               'units', coalesce((
                 select jsonb_agg(jsonb_build_array(su.id, su.unit_key, su.unit_kind, su.layer, su.load, su.sku_count, su.loose_count, su.positive_est, su.walk_rank) order by su.walk_rank, su.id)
                 from public.ic_slot_units su where su.slot_id = s.id), '[]'::jsonb))
             order by s.day, s.id)
      from public.ic_slots s join public.ic_roles r on r.id = s.role_id
      where s.plan_id = p.id), '[]'::jsonb),
    'closed_weeks', coalesce((select jsonb_agg(c.week order by c.week) from public.ic_week_closes c where c.plan_id = p.id), '[]'::jsonb),
    'baseline', (select jsonb_object_agg(x.unit_key, to_jsonb(x.skus)) from public.ic_unit_snapshots x where x.plan_id = p.id)
  )
  from public.ic_plans p join public.ic_hub_config h on h.hub_slug = p.hub_slug
  where p.id = p_plan_id
$$;

-- Apply a computed close. Re-checks every lock: only an active plan, weeks in order, the week is
-- over, and every change lands in a week after both the closed week and the current week, on a
-- day after today. Past and current weeks are never rewritten.
-- p: { plan_id, week, sorting_version, fingerprint, summary,
--      remove: [{ slot_unit_id }], add: [{ slot_id, unit_key, unit_kind, layer, load, sku_count, loose_count, positive_est, walk_rank, origin }],
--      unit_states: [{ unit_key, skus_at_close, skus_confirmed, skus_pending, moved_in_after_visit }],
--      snapshot: { unit_key: [sku, ...] } }
create function public.ic_week_close_apply(p jsonb, p_actor text)
returns jsonb
language plpgsql
set search_path to ''
as $$
declare
  v_plan    bigint := (p->>'plan_id')::bigint;
  v_week    int := (p->>'week')::int;
  v_today   date := (now() at time zone 'America/Monterrey')::date;
  v_status  text;
  v_cur     int;
  v_lock    int;
  v_last    date;
  r         jsonb;
  v_slot    bigint;
  v_seq     int;
  v_added   int := 0;
  v_removed int := 0;
begin
  select status into v_status from public.ic_plans where id = v_plan for update;
  if v_status is null then raise exception 'IC_PLAN_NOT_FOUND'; end if;
  if v_status <> 'active' then raise exception 'IC_NOT_ACTIVE'; end if;
  if exists (select 1 from public.ic_week_closes where plan_id = v_plan and week = v_week) then raise exception 'IC_WEEK_CLOSED'; end if;
  if exists (select 1 from public.ic_slots s where s.plan_id = v_plan and s.week < v_week
             and not exists (select 1 from public.ic_week_closes c where c.plan_id = v_plan and c.week = s.week)) then
    raise exception 'IC_PREV_OPEN';
  end if;
  select max(day) into v_last from public.ic_slots where plan_id = v_plan and week = v_week;
  if v_last is null then raise exception 'IC_NO_WEEK'; end if;
  if v_last > v_today then raise exception 'IC_WEEK_NOT_OVER'; end if;

  select coalesce(max(week), 0) into v_cur from public.ic_slots where plan_id = v_plan and day <= v_today;
  v_lock := greatest(v_week, v_cur);

  for r in select * from jsonb_array_elements(coalesce(p->'remove', '[]')) loop
    delete from public.ic_slot_units su using public.ic_slots s
    where su.id = (r->>'slot_unit_id')::bigint and su.plan_id = v_plan and s.id = su.slot_id
      and s.day > v_today and s.week > v_lock and not s.extra;
    if not found then raise exception 'IC_LOCKED'; end if;
    v_removed := v_removed + 1;
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p->'add', '[]')) loop
    select s.id into v_slot from public.ic_slots s
    where s.id = (r->>'slot_id')::bigint and s.plan_id = v_plan and s.day > v_today and s.week > v_lock and not s.extra;
    if v_slot is null then raise exception 'IC_LOCKED'; end if;
    select coalesce(max(seq), 0) + 1 into v_seq from public.ic_slot_units where slot_id = v_slot;
    insert into public.ic_slot_units (plan_id, slot_id, unit_key, unit_kind, seq, origin, layer, load, sku_count, loose_count, positive_est, walk_rank)
    values (v_plan, v_slot, r->>'unit_key', r->>'unit_kind', v_seq, r->>'origin', r->>'layer', (r->>'load')::numeric,
            (r->>'sku_count')::int, (r->>'loose_count')::numeric, (r->>'positive_est')::numeric, (r->>'walk_rank')::int);
    v_added := v_added + 1;
    v_slot := null;
  end loop;

  insert into public.ic_week_closes (plan_id, week, sorting_version, summary)
  values (v_plan, v_week, coalesce(p->>'sorting_version', ''), coalesce(p->'summary', '{}'));

  insert into public.ic_unit_week_state (plan_id, week, unit_key, skus_at_close, skus_confirmed, skus_pending, moved_in_after_visit)
  select v_plan, v_week, x.unit_key, x.skus_at_close, x.skus_confirmed, x.skus_pending, x.moved_in_after_visit
  from jsonb_to_recordset(coalesce(p->'unit_states', '[]')) as x(unit_key text, skus_at_close int, skus_confirmed int, skus_pending int, moved_in_after_visit int);

  delete from public.ic_unit_snapshots where plan_id = v_plan;
  insert into public.ic_unit_snapshots (plan_id, unit_key, skus, sorting_version)
  select v_plan, e.key, array(select jsonb_array_elements_text(e.value)), p->>'sorting_version'
  from jsonb_each(coalesce(p->'snapshot', '{}')) e;

  insert into public.ic_plan_log (plan_id, actor, action, detail)
  values (v_plan, p_actor, 'week_close', jsonb_build_object('week', v_week, 'fingerprint', p->>'fingerprint',
          'added', v_added, 'removed', v_removed, 'summary', coalesce(p->'summary', '{}')));

  return jsonb_build_object('ok', true, 'week', v_week, 'added', v_added, 'removed', v_removed);
end
$$;

revoke all on function public.ic_close_context(bigint) from public, anon, authenticated;
revoke all on function public.ic_week_close_apply(jsonb, text) from public, anon, authenticated;
grant execute on function public.ic_close_context(bigint) to service_role;
grant execute on function public.ic_week_close_apply(jsonb, text) to service_role;
