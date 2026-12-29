-- Racks that appear in the sorting while a cycle runs (Jose, 2026-12-29): the morning script adds a visit for each to the
-- active plan (src/lib/plan/newRacks.ts chooses the day). Only ic_ objects.
-- It can only add a rack that has no visit in the cycle, and only remove what it added, always on days after today.
-- p: { hub_slug, plan_id, add: [{ day, role, unit_key, unit_kind, layer, load, sku_count, loose_count, positive_est, walk_rank }], remove: [unit_key] }
-- p_today only for the tests.
create function public.ic_plan_new_racks(p jsonb, p_today date default (now() at time zone 'America/Monterrey')::date)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_plan    public.ic_plans;
  v_slot    bigint;
  v_added   int := 0;
  v_removed int := 0;
  r         jsonb;
begin
  select * into v_plan from public.ic_plans where id = (p->>'plan_id')::bigint for update;
  if v_plan.id is null or v_plan.hub_slug is distinct from p->>'hub_slug' then raise exception 'IC_PLAN_NOT_FOUND'; end if;
  if v_plan.status <> 'active' then raise exception 'IC_NOT_ACTIVE'; end if;
  if v_plan.generator_version like 'hoja-%' then raise exception 'IC_SHEET_PLAN'; end if;

  delete from public.ic_slot_units u using public.ic_slots s
  where u.plan_id = v_plan.id and s.id = u.slot_id and s.day > p_today and u.origin = 'auto_new_unit'
    and u.unit_key in (select jsonb_array_elements_text(coalesce(p->'remove', '[]')));
  get diagnostics v_removed = row_count;

  for r in select * from jsonb_array_elements(coalesce(p->'add', '[]')) loop
    if (r->>'day')::date <= p_today then raise exception 'IC_PAST_DAY'; end if;
    -- Already added by an earlier run.
    continue when exists (select 1 from public.ic_slot_units u join public.ic_slots s on s.id = u.slot_id where u.plan_id = v_plan.id and not s.extra and u.unit_key = r->>'unit_key');
    select s.id into v_slot from public.ic_slots s join public.ic_roles o on o.id = s.role_id
    where s.plan_id = v_plan.id and s.day = (r->>'day')::date and o.role_key = r->>'role' and not s.extra;
    if v_slot is null then raise exception 'IC_NO_SLOT'; end if;
    insert into public.ic_slot_units (plan_id, slot_id, unit_key, unit_kind, seq, origin, layer, load, sku_count, loose_count, positive_est, walk_rank)
    values (v_plan.id, v_slot, r->>'unit_key', r->>'unit_kind', (select coalesce(max(seq), 0) + 1 from public.ic_slot_units where slot_id = v_slot), 'auto_new_unit', r->>'layer',
            (r->>'load')::numeric, (r->>'sku_count')::int, (r->>'loose_count')::numeric, (r->>'positive_est')::numeric, (r->>'walk_rank')::int);
    v_added := v_added + 1;
  end loop;

  if v_added + v_removed > 0 then
    insert into public.ic_plan_log (plan_id, actor, action, detail)
    values (v_plan.id, 'auto', 'new_racks', jsonb_build_object('added', v_added, 'removed', v_removed, 'add', p->'add', 'remove', p->'remove'));
  end if;
  return jsonb_build_object('added', v_added, 'removed', v_removed);
end
$$;
revoke all on function public.ic_plan_new_racks(jsonb, date) from public, anon, authenticated;
grant execute on function public.ic_plan_new_racks(jsonb, date) to service_role;
