-- Histórico (Jose, 2026-12-29): each day's result per person, saved so later sorting changes, prices or cycles don't rewrite it.
-- Only ic_ objects. No names or e-mails: only the role ('extra' = coordinators and other logins).
-- The numbers come from the app's own code (src/lib/historico/save.ts, run by scripts/registros.mjs after each daily file).
-- A day is recalculated until it is final: the files from its Monday to 7 days after it are all loaded (late work and the
-- correction of an error can still arrive until then). A final day only changes with force.

create table public.ic_history (
  hub_slug    text not null references public.ic_hub_config(hub_slug) on update cascade,
  day         date not null,
  role_key    text not null check (length(role_key) between 1 and 20),
  cycle_no    int  not null,
  cycle_start date not null,
  cycle_weeks int  not null check (cycle_weeks between 1 and 12),
  assigned    numeric(10,2) not null check (assigned >= 0), -- products with stock on the racks of that day
  done        numeric(10,2) not null check (done >= 0),     -- of those, the ones they confirmed
  confirmed   int  not null check (confirmed >= 0),         -- different products confirmed that day, on any rack
  delta       numeric(14,2) check (delta >= 0),             -- differences found, absolute, in money; null = no prices
  final       boolean not null default false,
  saved_at    timestamptz not null default now(),
  primary key (hub_slug, day, role_key)
);
alter table public.ic_history enable row level security;
revoke all on public.ic_history from anon, authenticated;
grant all on public.ic_history to service_role;

-- p: { hub_slug, cycle_no, cycle_start, cycle_weeks, force, days: [{ day, role, assigned, done, confirmed, delta }] }, the whole cycle so far.
create function public.ic_history_save(p jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_hub   text := p->>'hub_slug';
  v_start date := (p->>'cycle_start')::date;
  v_weeks int  := (p->>'cycle_weeks')::int;
  v_end   date := v_start + v_weeks * 7 - 1;
  v_force boolean := coalesce((p->>'force')::boolean, false);
  v_saved int;
begin
  if not exists (select 1 from public.ic_hub_config where hub_slug = v_hub) then raise exception 'IC_HUB_UNKNOWN: %', v_hub; end if;
  if v_start is null or v_weeks is null or jsonb_typeof(p->'days') is distinct from 'array' or jsonb_array_length(p->'days') = 0
     or exists (select 1 from jsonb_array_elements(p->'days') x where (x->>'day')::date not between v_start and v_end) then raise exception 'IC_HISTORY_INVALID'; end if;
  perform pg_advisory_xact_lock(hashtext('ic_history:' || v_hub));

  delete from public.ic_history where hub_slug = v_hub and day between v_start and v_end and (v_force or not final);
  insert into public.ic_history (hub_slug, day, role_key, cycle_no, cycle_start, cycle_weeks, assigned, done, confirmed, delta, final)
  select v_hub, r.day, r.role, (p->>'cycle_no')::int, v_start, v_weeks, r.assigned, r.done, r.confirmed, r.delta,
         (select count(*) from public.ic_daily_files f where f.hub_slug = v_hub and f.local_date between date_trunc('week', r.day)::date and r.day + 7)
           = r.day + 8 - date_trunc('week', r.day)::date
  from jsonb_to_recordset(p->'days') as r(day date, role text, assigned numeric, done numeric, confirmed int, delta numeric)
  -- A day whose file is missing isn't a day without work.
  where exists (select 1 from public.ic_daily_files f where f.hub_slug = v_hub and f.local_date = r.day)
    -- A final day stays whole: no new people in it.
    and not exists (select 1 from public.ic_history h where h.hub_slug = v_hub and h.day = r.day and h.final);
  get diagnostics v_saved = row_count;
  return jsonb_build_object('ok', true, 'saved', v_saved,
    'days', (select count(distinct day) from public.ic_history where hub_slug = v_hub and day between v_start and v_end),
    'final', (select count(distinct day) from public.ic_history where hub_slug = v_hub and day between v_start and v_end and final));
end
$$;
revoke all on function public.ic_history_save(jsonb) from public, anon, authenticated;
grant execute on function public.ic_history_save(jsonb) to service_role;

-- What the Histórico tab reads: a line per hub and day, everyone added up.
-- days: [hub, day, cycle_no, cycle_start, cycle_weeks, assigned, done, confirmed, delta]
create function public.ic_history_days()
returns jsonb
language sql
stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_array(hub_slug, day, cycle_no, cycle_start, cycle_weeks, a, d, c, m) order by hub_slug, day), '[]'::jsonb)
  from (select hub_slug, day, max(cycle_no) as cycle_no, max(cycle_start) as cycle_start, max(cycle_weeks) as cycle_weeks,
               sum(assigned) as a, sum(done) as d, sum(confirmed) as c, sum(delta) as m
        from public.ic_history group by hub_slug, day) x
$$;
revoke all on function public.ic_history_days() from public;
grant execute on function public.ic_history_days() to anon, authenticated, service_role;
