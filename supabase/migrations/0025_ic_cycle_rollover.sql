-- The next cycle starts by itself (Jose, 2026-12-29): the morning script generates each hub's plan with the app's own code,
-- saves it as a draft from the Friday before, and activates it on the cycle's last day (Sunday) or later.
-- Only ic_ objects. The dates are checked here too, so a mistake in the script can't close a cycle that is still running.

-- The hub's cycle, and its draft if it is the plan that comes next. null = no active plan.
create function public.ic_cycle_state(p_hub text, p_today date)
returns table (last_day date, draft_id bigint, is_edit boolean, is_next boolean)
language sql
stable
set search_path = ''
as $$
  select a.cycle_start + a.cycle_weeks * 7 - 1, d.id, coalesce(d.params ? 'edit_of', false),
         coalesce(not d.params ? 'edit_of' and d.cycle_start > a.cycle_start + a.cycle_weeks * 7 - 1 and d.cycle_start + d.cycle_weeks * 7 > p_today, false)
  from public.ic_plans a
  left join lateral (select * from public.ic_plans x where x.hub_slug = a.hub_slug and x.status = 'draft' order by x.id desc limit 1) d on true
  where a.hub_slug = p_hub and a.status = 'active'
$$;

-- p: the same plan ic_plan_save_draft takes. p_today only for the tests.
create function public.ic_cycle_save(p jsonb, p_today date default (now() at time zone 'America/Monterrey')::date)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_hub   text := p->>'hub_slug';
  v_start date := (p->>'cycle_start')::date;
  s       record;
begin
  perform 1 from public.ic_hub_config where hub_slug = v_hub for update;
  select * into s from public.ic_cycle_state(v_hub, p_today);
  if s.last_day is null then raise exception 'IC_NO_ACTIVE'; end if;
  if p_today < s.last_day - 2 then raise exception 'IC_CYCLE_RUNNING'; end if;
  if v_start is null or v_start <= s.last_day or v_start > p_today + 7 then raise exception 'IC_CYCLE_START'; end if;
  -- It may have changes made by hand.
  if s.is_next or (s.is_edit and p_today < s.last_day) then raise exception 'IC_DRAFT_EXISTS'; end if;
  return public.ic_plan_save_draft(p, 'auto');
end
$$;

create function public.ic_cycle_activate(p_hub text, p_today date default (now() at time zone 'America/Monterrey')::date)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  s record;
begin
  perform 1 from public.ic_hub_config where hub_slug = p_hub for update;
  select * into s from public.ic_cycle_state(p_hub, p_today);
  if s.last_day is null then raise exception 'IC_NO_ACTIVE'; end if;
  if p_today < s.last_day then raise exception 'IC_CYCLE_RUNNING'; end if;
  if not s.is_next then raise exception 'IC_PLAN_NOT_FOUND'; end if;
  return public.ic_plan_activate(s.draft_id, 'auto');
end
$$;

revoke all on function public.ic_cycle_state(text, date) from public, anon, authenticated;
revoke all on function public.ic_cycle_save(jsonb, date) from public, anon, authenticated;
revoke all on function public.ic_cycle_activate(text, date) from public, anon, authenticated;
grant execute on function public.ic_cycle_state(text, date) to service_role;
grant execute on function public.ic_cycle_save(jsonb, date) to service_role;
grant execute on function public.ic_cycle_activate(text, date) to service_role;

-- Capacities: the starting ones were guesses (48 a day for a lead). These are what cycle 1's programs gave each person per
-- weekday, rounded to 5; the morning lead has no Monday in the 5-day hubs. aux_inv never goes below what it had, and keeps
-- it on the priority days, so the weekly priority racks don't grow. Only where nobody has typed other numbers.
update public.ic_roles r
set capacity_by_day = v.cap,
    weekly_capacity = (select sum(c) from unnest(v.cap) c),
    days = array(select n::int from unnest(v.cap) with ordinality t(c, n) where c > 0 order by n)
from (values
  ('mh-contry',      'aux_inv',  '{0,175,240,240,190,0,0}'::int[], '{0,175,175,175,175,0,0}'::int[]),
  ('mh-contry',      'lider_am', '{0,75,70,65,60,0,0}',            '{0,60,60,60,60,0,0}'),
  ('mh-contry',      'lider_pm', '{0,80,75,55,70,0,0}',            '{0,60,60,60,60,0,0}'),
  ('mh-contry',      'aux_rec',  '{0,60,60,40,75,0,0}',            '{0,75,75,75,75,0,0}'),
  ('mh-cumbres',     'aux_inv',  '{140,140,205,205,165,0,0}',      '{140,140,140,140,140,0,0}'),
  ('mh-cumbres',     'lider_am', '{0,60,75,50,60,0,0}',            '{48,48,48,48,48,0,0}'),
  ('mh-cumbres',     'lider_pm', '{70,55,65,60,50,0,0}',           '{48,48,48,48,48,0,0}'),
  ('mh-guadalupe',   'aux_inv',  '{140,140,175,175,175,0,0}',      '{140,140,140,140,140,0,0}'),
  ('mh-guadalupe',   'lider_am', '{0,75,65,75,65,0,0}',            '{48,48,48,48,48,0,0}'),
  ('mh-guadalupe',   'lider_pm', '{65,70,75,65,75,0,0}',           '{48,48,48,48,48,0,0}'),
  ('mh-san-nicolas', 'aux_inv',  '{140,140,180,180,160,0,0}',      '{140,140,140,140,140,0,0}'),
  ('mh-san-nicolas', 'lider_am', '{0,70,65,60,65,0,0}',            '{48,48,48,48,48,0,0}'),
  ('mh-san-nicolas', 'lider_pm', '{65,65,75,65,65,0,0}',           '{48,48,48,48,48,0,0}'),
  ('mh-avicola',     'aux_inv',  '{140,140,170,170,160,0,0}',      '{140,140,140,140,140,0,0}'),
  ('mh-avicola',     'lider_am', '{0,60,70,50,60,0,0}',            '{48,48,48,48,48,0,0}'),
  ('mh-avicola',     'lider_pm', '{70,70,65,75,60,0,0}',           '{48,48,48,48,48,0,0}'),
  ('mh-condesa',     'lider_am', '{0,55,35,30,20,0,0}',            '{48,48,48,48,48,0,0}'),
  ('mh-condesa',     'lider_pm', '{60,45,45,40,45,0,0}',           '{48,48,48,48,48,0,0}'),
  ('mh-condesa',     'aux_rec',  '{45,35,30,35,25,0,0}',           '{60,60,60,60,60,0,0}'),
  ('mh-zapopan',     'aux_inv',  '{140,140,195,195,140,0,0}',      '{140,140,140,140,140,0,0}'),
  ('mh-zapopan',     'lider_am', '{0,35,35,45,20,0,0}',            '{48,48,48,48,48,0,0}'),
  ('mh-zapopan',     'lider_pm', '{95,60,35,35,25,0,0}',           '{48,48,48,48,48,0,0}'),
  ('mh-zapopan',     'aux_rec',  '{75,65,30,40,45,0,0}',           '{60,60,60,60,60,0,0}')
) as v(hub, role, cap, was)
where r.hub_slug = v.hub and r.role_key = v.role and r.capacity_by_day = v.was;
