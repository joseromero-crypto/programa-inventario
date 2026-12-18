-- Phase 3: the daily Registro de inventario file of each hub. Only ic_ objects are created or changed,
-- plus one private Storage bucket for the original files (they hold e-mails).
--   * ic_daily_files: one row per hub and day loaded.
--   * ic_stock_current: the hub's latest stock, one row per SKU, replaced by each newer file.
--   * ic_stock_missed: products with stock nobody confirmed that day, kept 90 days.
--   * ic_daily_load(p): stores one parsed file in one transaction (ic-daily Edge Function, service role).
--   * ic_sku_stock uses the file's stock when it is at least as new as the SKU's last confirmation.
--   * ic_conf_for_plan: a day with its file loaded counts as covered, also with no confirmations.
--   * ic_source_freshness adds the daily files and the database size.

alter table public.ic_conf_events add column notas text;

create table public.ic_daily_files (
  hub_slug    text not null references public.ic_hub_config(hub_slug) on update cascade,
  local_date  date not null,
  loaded_at   timestamptz not null default now(),
  route       text not null check (route in ('upload','auto')),
  rows_in     int  not null,
  confirmed   int  not null,
  with_stock  int  not null,
  missed      int  not null,  -- with stock and not confirmed
  file_path   text,           -- original file in the private bucket ic-registros
  primary key (hub_slug, local_date)
);

create table public.ic_stock_current (
  hub_slug   text not null references public.ic_hub_config(hub_slug) on update cascade,
  sku        text not null,
  qty        numeric,         -- Final [AUTO]
  posicion   text,            -- Posición armado
  recepcion  numeric,
  merma      numeric,
  pedidos    numeric,         -- Pedidos (total)
  as_of      date not null,
  primary key (hub_slug, sku)
);

create table public.ic_stock_missed (
  hub_slug    text not null references public.ic_hub_config(hub_slug) on update cascade,
  local_date  date not null,
  sku         text not null,
  qty         numeric not null,
  primary key (hub_slug, local_date, sku)
);
create index ic_stock_missed_date on public.ic_stock_missed (local_date);

alter table public.ic_daily_files   enable row level security;
alter table public.ic_stock_current enable row level security;
alter table public.ic_stock_missed  enable row level security;
revoke all on public.ic_daily_files, public.ic_stock_current, public.ic_stock_missed from anon, authenticated;
grant all on public.ic_daily_files, public.ic_stock_current, public.ic_stock_missed to service_role;

-- Private: no policies, so only the service role reads it.
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public) values ('ic-registros', 'ic-registros', false) on conflict (id) do nothing;
  end if;
end $$;

-- ───────────── load one file (service role only) ─────────────
-- p: { hub_slug, local_date, route, rows_in, file_path,
--      events: [{ sku, barcode, login, role_key, event_ts, qty_manual, qty_auto, qty_app, delta, categoria, tiers, kg_pz, notas, src_key }],
--      stock:  [[sku, qty, posicion, recepcion, merma, pedidos], ...] }   the whole catalogue
-- Loading the same day again replaces that day's stock; confirmations are never removed, and one that
-- already came through the Sheet is kept once (src_key). An older day never replaces newer stock.
create function public.ic_daily_load(p jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_hub     text := p->>'hub_slug';
  v_date    date := (p->>'local_date')::date;
  v_events  int  := jsonb_array_length(p->'events');
  v_import  bigint;
  v_new     int;
  v_missed  int;
  v_stock   int;
  v_current boolean;
begin
  if v_date is null or v_date > (now() at time zone 'America/Monterrey')::date then raise exception 'IC_DATE'; end if;
  perform pg_advisory_xact_lock(hashtext('ic_daily_load:' || v_hub));

  insert into public.ic_conf_imports (source, rows_in, max_event_ts)
  values ('registro', v_events, (select max((e->>'event_ts')::timestamptz) from jsonb_array_elements(p->'events') e))
  returning id into v_import;

  insert into public.ic_conf_events (hub_slug, sku, barcode, login, role_key, local_date, event_ts,
    qty_manual, qty_auto, qty_app, delta, categoria, tiers, kg_pz, notas, src_key, import_id)
  select v_hub, r.sku, r.barcode, r.login, r.role_key, v_date, r.event_ts,
    r.qty_manual, r.qty_auto, r.qty_app, r.delta, r.categoria, r.tiers, r.kg_pz, r.notas, r.src_key, v_import
  from jsonb_to_recordset(p->'events') as r(sku text, barcode text, login text, role_key text, event_ts timestamptz,
    qty_manual numeric, qty_auto numeric, qty_app numeric, delta numeric, categoria text, tiers text, kg_pz text, notas text, src_key text)
  on conflict (src_key) do nothing;
  get diagnostics v_new = row_count;
  update public.ic_conf_imports set rows_new = v_new, duplicates = v_events - v_new where id = v_import;

  delete from public.ic_stock_missed where hub_slug = v_hub and local_date = v_date;
  insert into public.ic_stock_missed (hub_slug, local_date, sku, qty)
  select v_hub, v_date, s->>0, (s->>1)::numeric
  from jsonb_array_elements(p->'stock') s
  where (s->>1)::numeric > 0
    and not exists (select 1 from public.ic_conf_events e where e.hub_slug = v_hub and e.local_date = v_date and e.sku = s->>0);
  get diagnostics v_missed = row_count;
  delete from public.ic_stock_missed where local_date < (now() at time zone 'America/Monterrey')::date - 90;

  v_current := not exists (select 1 from public.ic_stock_current where hub_slug = v_hub and as_of > v_date);
  if v_current then
    delete from public.ic_stock_current where hub_slug = v_hub;
    insert into public.ic_stock_current (hub_slug, sku, qty, posicion, recepcion, merma, pedidos, as_of)
    select v_hub, s->>0, (s->>1)::numeric, s->>2, (s->>3)::numeric, (s->>4)::numeric, (s->>5)::numeric, v_date
    from jsonb_array_elements(p->'stock') s;
  end if;

  select count(*) into v_stock from jsonb_array_elements(p->'stock') s where (s->>1)::numeric > 0;
  insert into public.ic_daily_files as f (hub_slug, local_date, route, rows_in, confirmed, with_stock, missed, file_path)
  values (v_hub, v_date, p->>'route', (p->>'rows_in')::int, v_events, v_stock, v_missed, p->>'file_path')
  on conflict (hub_slug, local_date) do update set loaded_at = now(), route = excluded.route, rows_in = excluded.rows_in,
    confirmed = excluded.confirmed, with_stock = excluded.with_stock, missed = excluded.missed, file_path = excluded.file_path;

  return jsonb_build_object('ok', true, 'hub_slug', v_hub, 'local_date', v_date, 'rows', (p->>'rows_in')::int, 'confirmed', v_events,
    'new', v_new, 'with_stock', v_stock, 'missed', v_missed, 'stock_updated', v_current);
end
$$;
revoke all on function public.ic_daily_load(jsonb) from public, anon, authenticated;
grant execute on function public.ic_daily_load(jsonb) to service_role;

-- ───────────── reads ─────────────

-- [[sku, qty], ...]: the daily file's stock, or the last confirmed quantity (60 days) when it is newer.
create or replace function public.ic_sku_stock(p_hub text)
returns jsonb
language sql
stable security definer
set search_path to ''
as $$
  select coalesce(jsonb_agg(jsonb_build_array(x.sku, x.qty) order by x.sku), '[]'::jsonb)
  from (
    select coalesce(c.sku, s.sku) as sku,
           case when c.qty is not null and (s.sku is null or c.as_of >= (s.last_conf_at at time zone 'America/Monterrey')::date)
                then c.qty else coalesce(s.last_qty, c.qty) end as qty
    from (select * from public.ic_stock_current where hub_slug = p_hub) c
    full join (select * from public.ic_sku_stock_est where hub_slug = p_hub and last_qty is not null) s on s.sku = c.sku
  ) x
  where x.qty is not null
$$;

-- The day of the hub's current stock; null = no file loaded yet, the stock is the last confirmed quantity.
create function public.ic_stock_date(p_hub text)
returns date
language sql
stable security definer
set search_path to ''
as $$
  select max(as_of) from public.ic_stock_current where hub_slug = p_hub
$$;
revoke all on function public.ic_stock_date(text) from public;
grant execute on function public.ic_stock_date(text) to anon, authenticated;

-- As in 0009; last_local_date also counts the days whose file is loaded.
create or replace function public.ic_conf_for_plan(p_hub text, p_from date, p_to date)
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
    'last_local_date', greatest((v_last at time zone 'America/Monterrey')::date, (select max(f.local_date) from public.ic_daily_files f where f.hub_slug = p_hub)),
    'last_import_at', (select max(i.at) from public.ic_conf_imports i),
    'who', coalesce((select jsonb_agg(jsonb_build_array(w.role_key, w.name) order by w.i) from w), '[]'::jsonb),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_array(ev.sku, ev.local_date, w.i, to_char(ev.event_ts at time zone 'America/Monterrey', 'HH24:MI')) order by ev.event_ts)
      from ev join w on w.role_key = ev.role_key and w.name is not distinct from ev.name), '[]'::jsonb)
  ) into v;
  return v;
end
$$;

-- As in 0003, plus db_bytes and each hub's latest daily file.
create or replace function public.ic_source_freshness()
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  with today as (select (now() at time zone 'America/Monterrey')::date as d)
  select jsonb_build_object(
    'now', now(),
    'today_local', (select d from today),
    'db_bytes', pg_database_size(current_database()),
    'mv', jsonb_build_object(
      'last_import', (select max(uploaded_at) from public.mv_imports),
      'products', (select count(*) from public.mv_products where raw->>'retired_at' is null)),
    'cursors', (select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb) from public.ic_ingest_cursors c),
    'last_import', (select to_jsonb(i) from public.ic_conf_imports i order by at desc limit 1),
    'hubs', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'hub_slug', h.hub_slug,
        'display_name', h.display_name,
        'in_plan', h.in_plan,
        'file', (
          select jsonb_build_object('date', f.local_date, 'loaded_at', f.loaded_at, 'rows', f.rows_in, 'confirmed', f.confirmed, 'with_stock', f.with_stock, 'missed', f.missed)
          from public.ic_daily_files f where f.hub_slug = h.hub_slug order by f.local_date desc limit 1),
        'last_event_ts', (select max(e.event_ts) from public.ic_conf_events e where e.hub_slug = h.hub_slug),
        'total', (select count(*) from public.ic_conf_events e where e.hub_slug = h.hub_slug),
        'daily', (
          select coalesce(jsonb_agg(jsonb_build_object('d', g.d, 'n', coalesce(x.n, 0)) order by g.d), '[]'::jsonb)
          from (select (select d from today) - i as d from generate_series(0, 13) i) g
          left join (
            select e.local_date, count(*) n from public.ic_conf_events e
            where e.hub_slug = h.hub_slug and e.local_date >= (select d from today) - 13
            group by e.local_date) x on x.local_date = g.d)
      ) order by h.sort_order, h.hub_slug), '[]'::jsonb)
      from public.ic_hub_config h
      where h.active)
  )
$$;
