-- "Editar plan activo". Only ic_ objects.
--   * ic_plan_edit_start: copies the active plan into a draft (params.edit_of = the plan it came from).
--     Locations are moved there with ic_plan_move, like in any draft: from today on only.
--   * ic_plan_edit_publish: applies those moves to the active plan itself, so its id, cycle number, past
--     days, closed weeks and everything that points to it stay. Then the draft is gone.
--   * ic_plan_edit_discard: drops the draft without changing the active plan.
--   * ic_plan_activate refuses these drafts: activating one would open a second plan for the same cycle.

alter table public.ic_slot_units
  add column copied_from bigint references public.ic_slot_units(id) on delete set null;
create index ic_slot_units_copied on public.ic_slot_units (copied_from) where copied_from is not null;

-- A hub has one draft. p_replace: the person already accepted losing the saved one.
create function public.ic_plan_edit_start(p_plan_id bigint, p_replace boolean, p_actor text)
returns jsonb
language plpgsql
set search_path to ''
as $$
declare
  v_src      public.ic_plans;
  v_plan     bigint;
  v_replaced int;
begin
  select * into v_src from public.ic_plans where id = p_plan_id for update;
  if v_src.id is null then raise exception 'IC_PLAN_NOT_FOUND'; end if;
  if v_src.status <> 'active' then raise exception 'IC_EDIT_STALE'; end if;
  if not p_replace and exists (select 1 from public.ic_plans where hub_slug = v_src.hub_slug and status = 'draft') then
    raise exception 'IC_DRAFT_EXISTS';
  end if;
  delete from public.ic_plans where hub_slug = v_src.hub_slug and status = 'draft';
  get diagnostics v_replaced = row_count;

  insert into public.ic_plans (hub_slug, cycle_no, cycle_start, status, generator_version, params, cycle_weeks, rotation_mode, report)
  values (v_src.hub_slug, v_src.cycle_no, v_src.cycle_start, 'draft', v_src.generator_version,
          v_src.params || jsonb_build_object('edit_of', v_src.id), v_src.cycle_weeks, v_src.rotation_mode, v_src.report)
  returning id into v_plan;

  insert into public.ic_slots (plan_id, week, global_week, day, role_id, capacity, extra, notes)
  select v_plan, week, global_week, day, role_id, capacity, extra, notes from public.ic_slots where plan_id = v_src.id;

  insert into public.ic_slot_units (plan_id, slot_id, unit_key, unit_kind, seq, origin, layer, load, sku_count, loose_count, positive_est, walk_rank, copied_from)
  select v_plan, n.id, u.unit_key, u.unit_kind, u.seq, u.origin, u.layer, u.load, u.sku_count, u.loose_count, u.positive_est, u.walk_rank, u.id
  from public.ic_slot_units u
  join public.ic_slots o on o.id = u.slot_id
  join public.ic_slots n on n.plan_id = v_plan and n.day = o.day and n.role_id = o.role_id and n.extra = o.extra
  where u.plan_id = v_src.id;

  insert into public.ic_plan_log (plan_id, actor, action, detail)
  values (v_src.id, p_actor, 'edit_start', jsonb_build_object('draft', v_plan, 'replaced_drafts', v_replaced));
  return jsonb_build_object('plan_id', v_plan, 'replaced_drafts', v_replaced);
end
$$;

-- A move whose day passed while the draft waited is not applied: history is never rewritten. It comes back in 'skipped'.
create function public.ic_plan_edit_publish(p_plan_id bigint, p_actor text)
returns jsonb
language plpgsql
set search_path to ''
as $$
declare
  v_today   date := (now() at time zone 'America/Monterrey')::date;
  v_draft   public.ic_plans;
  v_of      bigint;
  v_status  text;
  v_target  bigint;
  v_seq     int;
  v_moved   jsonb := '[]';
  v_skipped jsonb := '[]';
  v_line    jsonb;
  r         record;
begin
  select * into v_draft from public.ic_plans where id = p_plan_id for update;
  if v_draft.id is null then raise exception 'IC_PLAN_NOT_FOUND'; end if;
  v_of := (v_draft.params->>'edit_of')::bigint;
  if v_draft.status <> 'draft' or v_of is null then raise exception 'IC_NOT_EDIT'; end if;
  select status into v_status from public.ic_plans where id = v_of for update;
  if v_status is distinct from 'active' then raise exception 'IC_EDIT_STALE'; end if;

  for r in
    select d.unit_key, d.copied_from, ds.day as to_day, ds.role_id as to_role_id, dr.role_key as to_role,
           a.id as active_id, s.day as from_day, ar.role_key as from_role
    from public.ic_slot_units d
    join public.ic_slots ds on ds.id = d.slot_id
    join public.ic_roles dr on dr.id = ds.role_id
    left join public.ic_slot_units a on a.id = d.copied_from and a.plan_id = v_of
    left join public.ic_slots s on s.id = a.slot_id
    left join public.ic_roles ar on ar.id = s.role_id
    where d.plan_id = p_plan_id and not ds.extra
      and d.added_at > v_draft.created_at  -- moved in this draft (ic_plan_move stamps it)
      and (a.id is null or s.day <> ds.day or s.role_id <> ds.role_id or s.extra)
    order by ds.day, d.unit_key
  loop
    v_line := jsonb_build_object('unit_key', r.unit_key, 'from', jsonb_build_object('day', r.from_day, 'role', r.from_role),
                                 'to', jsonb_build_object('day', r.to_day, 'role', r.to_role));
    v_target := null;
    if r.active_id is not null and r.from_day >= v_today and r.to_day >= v_today then
      select id into v_target from public.ic_slots where plan_id = v_of and day = r.to_day and role_id = r.to_role_id and not extra;
    end if;
    if v_target is null then
      v_skipped := v_skipped || jsonb_build_array(v_line);
      continue;
    end if;
    select coalesce(max(seq), 0) + 1 into v_seq from public.ic_slot_units where slot_id = v_target;
    update public.ic_slot_units set slot_id = v_target, seq = v_seq, origin = 'coordinator', added_at = now() where id = r.active_id;
    v_moved := v_moved || jsonb_build_array(v_line);
  end loop;

  insert into public.ic_plan_log (plan_id, actor, action, detail)
  values (v_of, p_actor, 'edit_publish', jsonb_build_object('moved', v_moved, 'skipped', v_skipped));
  delete from public.ic_plans where id = p_plan_id;
  return jsonb_build_object('ok', true, 'plan_id', v_of, 'moved', jsonb_array_length(v_moved), 'skipped', v_skipped);
end
$$;

create function public.ic_plan_edit_discard(p_plan_id bigint, p_actor text)
returns jsonb
language plpgsql
set search_path to ''
as $$
declare
  v_of bigint;
begin
  select (params->>'edit_of')::bigint into v_of from public.ic_plans where id = p_plan_id and status = 'draft' for update;
  if not found then raise exception 'IC_PLAN_NOT_FOUND'; end if;
  if v_of is null then raise exception 'IC_NOT_EDIT'; end if;
  delete from public.ic_plans where id = p_plan_id;
  insert into public.ic_plan_log (plan_id, actor, action, detail)
  select v_of, p_actor, 'edit_discard', '{}' where exists (select 1 from public.ic_plans where id = v_of);
  return jsonb_build_object('ok', true);
end
$$;

create function public.ic_plan_activate_not_edit()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if old.status = 'draft' and new.status = 'active' and new.params ? 'edit_of' then raise exception 'IC_IS_EDIT'; end if;
  return new;
end
$$;
create trigger ic_plan_activate_not_edit before update of status on public.ic_plans
  for each row execute function public.ic_plan_activate_not_edit();

revoke all on function public.ic_plan_edit_start(bigint, boolean, text) from public, anon, authenticated;
revoke all on function public.ic_plan_edit_publish(bigint, text) from public, anon, authenticated;
revoke all on function public.ic_plan_edit_discard(bigint, text) from public, anon, authenticated;
revoke all on function public.ic_plan_activate_not_edit() from public, anon, authenticated;
grant execute on function public.ic_plan_edit_start(bigint, boolean, text) to service_role;
grant execute on function public.ic_plan_edit_publish(bigint, text) to service_role;
grant execute on function public.ic_plan_edit_discard(bigint, text) to service_role;
