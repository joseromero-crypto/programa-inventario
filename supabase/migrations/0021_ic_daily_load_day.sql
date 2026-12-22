-- A confirmation typed days later belongs to the file's day (people pick a past day in Retool).
-- Rows that had already come through the Sheet kept the day they were typed; loading the file now moves them.
-- Same function as 0020, plus local_date in the "on conflict". Grants are kept by "create or replace".

create or replace function public.ic_daily_load(p jsonb)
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

  select v_events - count(*) into v_new
  from jsonb_array_elements(p->'events') e join public.ic_conf_events x on x.src_key = e->>'src_key';
  insert into public.ic_conf_events as c (hub_slug, sku, barcode, login, role_key, local_date, event_ts,
    qty_manual, qty_conf, qty_auto, qty_app, delta, categoria, tiers, kg_pz, notas, src_key, import_id)
  select v_hub, r.sku, r.barcode, r.login, r.role_key, v_date, r.event_ts,
    r.qty_manual, r.qty_conf, r.qty_auto, r.qty_app, r.delta, r.categoria, r.tiers, r.kg_pz, r.notas, r.src_key, v_import
  from jsonb_to_recordset(p->'events') as r(sku text, barcode text, login text, role_key text, event_ts timestamptz,
    qty_manual numeric, qty_conf numeric, qty_auto numeric, qty_app numeric, delta numeric, categoria text, tiers text, kg_pz text, notas text, src_key text)
  on conflict (src_key) do update set local_date = excluded.local_date, qty_manual = excluded.qty_manual, qty_conf = excluded.qty_conf, qty_auto = excluded.qty_auto,
    qty_app = excluded.qty_app, delta = excluded.delta, delta_money = null, notas = excluded.notas;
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
