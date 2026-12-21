-- Import a hub's hand-built program (its "Control estantes" sheet) as the active plan. Only ic_ objects.
--   * ic_plan_insert_slots: the days and locations of a plan, shared by saving a draft and importing.
--   * ic_plan_save_draft: same behavior as in 0008, now through that function.
--   * ic_plan_import: called by ic-admin (service role) after the admin PIN. Drafts are never touched.
--   * Imported plans (generator_version 'hoja-…') can't have their weeks closed: the sheet decides.

create function public.ic_plan_insert_slots(p_plan_id bigint, p_hub text, p jsonb)
returns jsonb
language plpgsql
set search_path to ''
as $$
declare
  v_slot    jsonb;
  v_slot_id bigint;
  v_role_id bigint;
  v_slots   int := 0;
  v_units   int := 0;
begin
  for v_slot in select * from jsonb_array_elements(p->'slots') loop
    select id into v_role_id from public.ic_roles where hub_slug = p_hub and role_key = v_slot->>'role';
    if v_role_id is null then
      raise exception 'IC_ROLE_UNKNOWN: %', v_slot->>'role';
    end if;
    insert into public.ic_slots (plan_id, week, global_week, day, role_id, capacity, extra, notes)
    values (p_plan_id, (v_slot->>'week')::int, (v_slot->>'global_week')::int, (v_slot->>'day')::date, v_role_id,
            (v_slot->>'capacity')::numeric, coalesce((v_slot->>'extra')::boolean, false),
            coalesce(array(select jsonb_array_elements_text(v_slot->'notes')), '{}'))
    returning id into v_slot_id;
    v_slots := v_slots + 1;

    insert into public.ic_slot_units (plan_id, slot_id, unit_key, unit_kind, seq, origin, layer, load, sku_count, loose_count, positive_est, walk_rank)
    select p_plan_id, v_slot_id, i->>'unit_key', i->>'unit_kind', (n)::int, 'generated', i->>'layer',
           (i->>'load')::numeric, (i->>'sku_count')::int, (i->>'loose_count')::numeric,
           (i->>'positive_est')::numeric, (i->>'walk_rank')::int
    from jsonb_array_elements(coalesce(v_slot->'items', '[]')) with ordinality as t(i, n);
    v_units := v_units + (select jsonb_array_length(coalesce(v_slot->'items', '[]')));
  end loop;

  return jsonb_build_object('slots', v_slots, 'units', v_units);
end
$$;

create or replace function public.ic_plan_save_draft(p jsonb, p_actor text)
returns jsonb
language plpgsql
set search_path to ''
as $$
declare
  v_hub      text := p->>'hub_slug';
  v_plan     bigint;
  v_cycle    int;
  v_replaced int;
  v_n        jsonb;
begin
  if not exists (select 1 from public.ic_hub_config where hub_slug = v_hub) then
    raise exception 'IC_HUB_UNKNOWN: %', v_hub;
  end if;

  delete from public.ic_plans where hub_slug = v_hub and status = 'draft';
  get diagnostics v_replaced = row_count;

  select coalesce(max(cycle_no), 0) + 1 into v_cycle
  from public.ic_plans where hub_slug = v_hub and status in ('active', 'closed');

  insert into public.ic_plans (hub_slug, cycle_no, cycle_start, status, generator_version, params, cycle_weeks, rotation_mode, report)
  values (v_hub, v_cycle, (p->>'cycle_start')::date, 'draft', p->>'generator_version',
          coalesce(p->'params', '{}'), (p->>'cycle_weeks')::int, p->>'rotation_mode', coalesce(p->'report', '{}'))
  returning id into v_plan;

  v_n := public.ic_plan_insert_slots(v_plan, v_hub, p);
  insert into public.ic_plan_log (plan_id, actor, action, detail)
  values (v_plan, p_actor, 'save_draft', v_n || jsonb_build_object('replaced_drafts', v_replaced,
          'cycle_start', p->>'cycle_start', 'generator_version', p->>'generator_version'));

  return v_n || jsonb_build_object('plan_id', v_plan, 'cycle_no', v_cycle, 'replaced_drafts', v_replaced);
end
$$;

-- p: the same payload as a draft, with generator_version 'hoja-…'. Importing again (a corrected sheet or
-- another start) closes the earlier import and keeps its cycle number. A generated active plan is never
-- replaced: once a hub runs on the app, its sheet is history.
create function public.ic_plan_import(p jsonb, p_actor text)
returns jsonb
language plpgsql
set search_path to ''
as $$
declare
  v_hub   text := p->>'hub_slug';
  v_prev  record;
  v_plan  bigint;
  v_cycle int;
  v_n     jsonb;
begin
  if p->>'generator_version' is null or p->>'generator_version' not like 'hoja-%' then raise exception 'IC_NOT_SHEET'; end if;
  -- The hub's row is the lock: two imports at once run one after the other.
  perform 1 from public.ic_hub_config where hub_slug = v_hub for update;
  if not found then raise exception 'IC_HUB_UNKNOWN: %', v_hub; end if;

  select id, cycle_no, generator_version into v_prev from public.ic_plans where hub_slug = v_hub and status = 'active' for update;
  if v_prev.id is not null then
    if v_prev.generator_version not like 'hoja-%' then raise exception 'IC_ACTIVE_GENERATED'; end if;
    v_cycle := v_prev.cycle_no;
    update public.ic_plans set status = 'closed' where id = v_prev.id;
  else
    select coalesce(max(cycle_no), 0) + 1 into v_cycle from public.ic_plans where hub_slug = v_hub and status = 'closed';
  end if;

  insert into public.ic_plans (hub_slug, cycle_no, cycle_start, status, activated_at, generator_version, params, cycle_weeks, rotation_mode, report)
  values (v_hub, v_cycle, (p->>'cycle_start')::date, 'active', now(), p->>'generator_version',
          coalesce(p->'params', '{}'), (p->>'cycle_weeks')::int, p->>'rotation_mode', coalesce(p->'report', '{}'))
  returning id into v_plan;

  v_n := public.ic_plan_insert_slots(v_plan, v_hub, p);
  if (v_n->>'units')::int = 0 then raise exception 'IC_EMPTY_PLAN'; end if;
  if v_prev.id is not null then
    insert into public.ic_plan_log (plan_id, actor, action, detail) values (v_prev.id, p_actor, 'close', jsonb_build_object('replaced_by', v_plan));
  end if;
  insert into public.ic_plan_log (plan_id, actor, action, detail)
  values (v_plan, p_actor, 'import', v_n || jsonb_build_object('previous_plan', v_prev.id, 'cycle_start', p->>'cycle_start'));

  return v_n || jsonb_build_object('plan_id', v_plan, 'cycle_no', v_cycle, 'previous_plan', v_prev.id);
end
$$;

create function public.ic_week_close_not_sheet()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if exists (select 1 from public.ic_plans where id = new.plan_id and generator_version like 'hoja-%') then raise exception 'IC_SHEET_PLAN'; end if;
  return new;
end
$$;
create trigger ic_week_close_not_sheet before insert on public.ic_week_closes
  for each row execute function public.ic_week_close_not_sheet();

revoke all on function public.ic_plan_insert_slots(bigint, text, jsonb) from public, anon, authenticated;
revoke all on function public.ic_plan_import(jsonb, text) from public, anon, authenticated;
revoke all on function public.ic_week_close_not_sheet() from public, anon, authenticated;
grant execute on function public.ic_plan_insert_slots(bigint, text, jsonb) to service_role;
grant execute on function public.ic_plan_import(jsonb, text) to service_role;
