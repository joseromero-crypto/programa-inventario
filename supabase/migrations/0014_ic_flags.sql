-- Mi día after Jose's first test. Only ic_ objects are created or changed.
--   * ic_flags: products a person didn't find on their rack ("No está ahí"). No names or e-mails: only the role.
--   * ic_flag_add / ic_flag_undo: ic-flag Edge Function, no PIN. ic_flag_solve: ic-admin, admin PIN.
--   * ic_flag_list(hub | null): what Mi día, Administración and the sorting app read.
--   * ic_stock_on(hub, pairs): which products had stock on the day their rack was due.
--   * ic_conf_for_plan: a half-loaded day no longer counts as covered.

create table public.ic_flags (
  id         bigint generated always as identity primary key,
  hub_slug   text not null references public.ic_hub_config(hub_slug) on update cascade,
  sku        text not null,
  name       text not null,
  rack       text not null check (length(rack) between 1 and 80),
  place      text not null default '' check (length(place) <= 80),
  qty        numeric,
  role_key   text not null,
  due_day    date not null,   -- the day the rack was due
  created_at timestamptz not null default now(),
  status     text not null default 'open' check (status in ('open','undone','solved')),
  closed_at  timestamptz,
  closed_by  text
);
create unique index ic_flags_open on public.ic_flags (hub_slug, sku, rack) where status = 'open';
create index ic_flags_hub on public.ic_flags (hub_slug, created_at);
alter table public.ic_flags enable row level security;
revoke all on public.ic_flags from anon, authenticated;
grant all on public.ic_flags to service_role;

-- p: { hub_slug, sku, rack, place, qty, role, due_day }. Flagging the same thing twice keeps the first.
create function public.ic_flag_add(p jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_hub   text := p->>'hub_slug';
  v_day   date := (p->>'due_day')::date;
  v_today date := (now() at time zone 'America/Monterrey')::date;
  v_name  text;
  v_id    bigint;
begin
  if not exists (select 1 from public.ic_hub_config where hub_slug = v_hub and in_plan) then raise exception 'IC_HUB_UNKNOWN'; end if;
  if not exists (select 1 from public.ic_roles where hub_slug = v_hub and role_key = p->>'role') then raise exception 'IC_FLAG_INVALID'; end if;
  if v_day is null or v_day > v_today or v_day < v_today - 90 then raise exception 'IC_FLAG_INVALID'; end if;
  select coalesce(name, sku) into v_name from public.mv_products where sku = p->>'sku';
  if v_name is null then raise exception 'IC_FLAG_INVALID'; end if;
  perform pg_advisory_xact_lock(hashtext('ic_flags:' || v_hub));
  -- Open to anyone with the link, so a hub can't be flooded.
  if (select count(*) from public.ic_flags where hub_slug = v_hub and created_at > now() - interval '1 day') >= 1000 then raise exception 'IC_FLAG_LIMIT'; end if;
  insert into public.ic_flags (hub_slug, sku, name, rack, place, qty, role_key, due_day)
  values (v_hub, p->>'sku', v_name, p->>'rack', coalesce(p->>'place', ''), (p->>'qty')::numeric, p->>'role', v_day)
  on conflict (hub_slug, sku, rack) where status = 'open' do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.ic_flags where hub_slug = v_hub and sku = p->>'sku' and rack = p->>'rack' and status = 'open';
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end
$$;

create function public.ic_flag_undo(p_hub text, p_id bigint)
returns jsonb
language plpgsql
set search_path = ''
as $$
begin
  update public.ic_flags set status = 'undone', closed_at = now() where id = p_id and hub_slug = p_hub and status = 'open';
  if not found then raise exception 'IC_FLAG_CLOSED'; end if;
  return jsonb_build_object('ok', true);
end
$$;

create function public.ic_flag_solve(p_hub text, p_id bigint, p_actor text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_sku text;
begin
  update public.ic_flags set status = 'solved', closed_at = now(), closed_by = p_actor where id = p_id and hub_slug = p_hub and status = 'open' returning sku into v_sku;
  if v_sku is null then raise exception 'IC_FLAG_CLOSED'; end if;
  insert into public.ic_config_log (hub_slug, actor, action, detail) values (p_hub, p_actor, 'solve_flag', jsonb_build_object('id', p_id, 'sku', v_sku));
  return jsonb_build_object('ok', true);
end
$$;

-- Flags of the last 90 days, newest first. One is no longer open once Retool shows the product confirmed after it.
create function public.ic_flag_list(p_hub text)
returns jsonb
language sql
stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'hub_slug', f.hub_slug, 'sku', f.sku, 'name', f.name, 'rack', f.rack, 'place', f.place,
    'qty', f.qty, 'role', f.role_key, 'due_day', f.due_day, 'created_at', f.created_at,
    'open', f.status = 'open' and not exists (
      select 1 from public.ic_conf_events e where e.hub_slug = f.hub_slug and e.sku = f.sku and e.event_ts > f.created_at)
  ) order by f.created_at desc, f.id desc), '[]'::jsonb)
  from public.ic_flags f
  where (p_hub is null or f.hub_slug = p_hub) and f.status <> 'undone' and f.created_at > now() - interval '90 days'
$$;

-- p_pairs: [[day, sku], ...] of products nobody confirmed. Answers the days whose file is loaded, and the
-- pairs that had stock and no confirmation that day.
create function public.ic_stock_on(p_hub text, p_pairs jsonb)
returns jsonb
language plpgsql
stable security definer
set search_path = ''
as $$
begin
  if jsonb_typeof(p_pairs) <> 'array' or jsonb_array_length(p_pairs) > 10000 then raise exception 'IC_RANGE'; end if;
  return (
    with q as (select distinct (x->>0)::date as d, x->>1 as sku from jsonb_array_elements(p_pairs) x)
    select jsonb_build_object(
      'days', coalesce((select jsonb_agg(f.local_date order by f.local_date) from public.ic_daily_files f where f.hub_slug = p_hub and f.local_date in (select d from q)), '[]'::jsonb),
      'had', coalesce((select jsonb_agg(jsonb_build_array(m.local_date, m.sku)) from public.ic_stock_missed m join q on q.d = m.local_date and q.sku = m.sku where m.hub_slug = p_hub), '[]'::jsonb))
  );
end
$$;

revoke all on function public.ic_flag_add(jsonb), public.ic_flag_undo(text, bigint), public.ic_flag_solve(text, bigint, text) from public, anon, authenticated;
grant execute on function public.ic_flag_add(jsonb), public.ic_flag_undo(text, bigint), public.ic_flag_solve(text, bigint, text) to service_role;
revoke all on function public.ic_flag_list(text), public.ic_stock_on(text, jsonb) from public;
grant execute on function public.ic_flag_list(text), public.ic_stock_on(text, jsonb) to anon, authenticated;

-- As in 0012; last_local_date is the last COMPLETE day. The Sheet is filled during the day, so the nightly
-- copy can bring half of today: a day only counts once something was imported after it ended, or its file is loaded.
create or replace function public.ic_conf_for_plan(p_hub text, p_from date, p_to date)
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $$
declare
  v      jsonb;
  v_last timestamptz;
  v_day  date;
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 70 then
    raise exception 'IC_RANGE';
  end if;
  select max(e.event_ts) into v_last from public.ic_conf_events e where e.hub_slug = p_hub;
  v_day := (v_last at time zone 'America/Monterrey')::date;
  if (select max((i.at at time zone 'America/Monterrey')::date) from public.ic_conf_events e join public.ic_conf_imports i on i.id = e.import_id
      where e.hub_slug = p_hub and e.local_date = v_day) <= v_day then
    v_day := v_day - 1;
  end if;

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
    'last_local_date', greatest(v_day, (select max(f.local_date) from public.ic_daily_files f where f.hub_slug = p_hub)),
    'last_import_at', (select max(i.at) from public.ic_conf_imports i),
    'who', coalesce((select jsonb_agg(jsonb_build_array(w.role_key, w.name) order by w.i) from w), '[]'::jsonb),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_array(ev.sku, ev.local_date, w.i, to_char(ev.event_ts at time zone 'America/Monterrey', 'HH24:MI')) order by ev.event_ts)
      from ev join w on w.role_key = ev.role_key and w.name is not distinct from ev.name), '[]'::jsonb)
  ) into v;
  return v;
end
$$;
