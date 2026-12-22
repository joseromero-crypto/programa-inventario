-- 0020: deltas from the daily files and Masterview only, never the Sheet, calculated like Jose's boss does (Jose, 2026-12-21).
--   delta    = Retool's delta + Merma (daily_file.ts), so waste isn't an inventory error.
--   price    = Masterview's "Source Price (Sin IVA)" of the hub's city, or another city's (Monterrey first).
--   expected = what the system had = counted - delta, never under 0.   % = $ of the differences (absolute) / $ expected.
-- Only confirmations that came in a daily file count: they are the ones with qty_conf.

-- Pieces or kilos confirmed. qty_manual is what was typed, in the product's unit (2 boxes of 60 = 2; qty_conf = 120).
alter table public.ic_conf_events add column qty_conf numeric;

-- As in 0012, but the file wins over a row the Sheet brought first (who and when stay as they were).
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
  on conflict (src_key) do update set qty_manual = excluded.qty_manual, qty_conf = excluded.qty_conf, qty_auto = excluded.qty_auto,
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

-- A capture error and its correction: the same product, opposite signs, both of $300 or more, the smaller at least 90% of the larger,
-- up to 7 days apart, with no other difference of $300 in between. Both halves leave every total and are listed in 'fixed'.
-- A large difference without its other half still counts; its note, if any, is shown.
create or replace function public.ic_deltas(p_hub text, p_from date, p_to date)
returns jsonb
language plpgsql
stable security definer
set search_path = ''
set plan_cache_mode = 'force_custom_plan'
as $$
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 70 then raise exception 'IC_RANGE'; end if;
  return (
    with ev as (
      select e.id, e.sku, e.local_date, e.event_ts, e.role_key, coalesce(e.delta, 0) as delta, e.qty_conf,
             lower(coalesce(e.kg_pz, '')) = 'kg' as kg,
             nullif(trim(regexp_replace(left(coalesce(e.notas, ''), 200), '\S+@\S+', '', 'g')), '') as note,
             case when e.role_key = 'extra' then
               nullif(initcap(trim(regexp_replace(split_part(coalesce(e.login, ''), '@', 1), '[._-]+', ' ', 'g'))), '')
             end as name
      from public.ic_conf_events e
      where e.hub_slug = p_hub and e.local_date between p_from - 7 and p_to and e.qty_conf is not null
    ),
    price as (
      select distinct on (c.sku) c.sku, (c.raw->>'Source Price (Sin IVA)')::numeric as price
      from public.mv_product_city c
      where c.sku in (select sku from ev) and c.raw->>'Source Price (Sin IVA)' ~ '^[0-9]+([.][0-9]+)?$'
      order by c.sku, lower(c.city) = (select h.city from public.ic_hub_config h where h.hub_slug = p_hub) desc, lower(c.city) = 'monterrey' desc, c.city
    ),
    d as (
      select ev.*, ev.delta * p.price as money, greatest(ev.qty_conf - ev.delta, 0) * p.price as expected,
             case when ev.kg and abs(ev.delta) < 0.1 then 0 else sign(ev.delta) end as way
      from ev left join price p on p.sku = ev.sku
    ),
    big as (
      select b.*, coalesce(sign(b.delta) = -sign(b.delta2) and b.day2 - b.local_date <= 7
               and least(abs(b.delta), abs(b.delta2)) >= 0.9 * greatest(abs(b.delta), abs(b.delta2)), false) as hit
      from (select d.id, d.sku, d.local_date, d.delta, row_number() over w as rn, lead(d.id) over w as id2, lead(d.delta) over w as delta2, lead(d.local_date) over w as day2
            from d where abs(d.money) >= 300 window w as (partition by d.sku order by d.event_ts, d.id)) b
    ),
    -- In a chain (+, -, +) a difference is used once: the 1st with the 2nd, the 3rd stays.
    pair as (
      select x.id, x.id2
      from (select r.*, row_number() over (partition by r.sku, r.run order by r.rn) as k
            from (select big.*, rn - row_number() over (partition by sku, hit order by rn) as run from big) r where r.hit) x
      join big y on y.id = x.id2
      where x.k % 2 = 1 and y.local_date >= p_from
    ),
    w as (select * from d where local_date >= p_from),
    c as (select * from w where id not in (select id from pair union all select id2 from pair)),
    g as (
      select w.role_key as role, w.name,
             case lower(trim(m.raw->>'Assembly Category (options are: frutas y verduras, carnes, abarrotes)'))
               when 'frutas y verduras' then 'fyv' when 'carnes' then 'carnes' when 'abarrotes' then 'abarrotes' end as cat,
             count(*) as n, count(*) filter (where c.way <> 0) as diff,
             round(coalesce(sum(c.money) filter (where c.delta > 0), 0), 2) as more_money,
             round(coalesce(sum(-c.money) filter (where c.delta < 0), 0), 2) as less_money,
             round(coalesce(sum(c.expected), 0), 2) as expected,
             count(*) filter (where c.way <> 0 and c.money is null) as no_price
      from w left join c on c.id = w.id left join public.mv_products m on m.sku = w.sku
      group by 1, 2, 3
    )
    select jsonb_build_object(
      'days', (select count(distinct local_date) from w),
      'first', (select min(local_date) from w),
      'groups', coalesce((select jsonb_agg(to_jsonb(g) order by g.role, g.name nulls first, g.cat nulls last) from g), '[]'::jsonb),
      'top', coalesce((
        select jsonb_agg(jsonb_build_object('sku', t.sku, 'name', coalesce(m.name, t.sku), 'day', t.local_date, 'role', t.role_key, 'who', t.name,
                 'delta', round(t.delta, 2), 'unit', case when t.kg then 'kg' else 'pz' end, 'money', round(t.money, 2), 'note', t.note) order by abs(t.money) desc, t.sku)
        from (select * from c where money <> 0 order by abs(money) desc, sku limit 10) t
        left join public.mv_products m on m.sku = t.sku), '[]'::jsonb),
      'fixed', coalesce((
        select jsonb_agg(jsonb_build_object('sku', a.sku, 'name', coalesce(m.name, a.sku), 'unit', case when a.kg then 'kg' else 'pz' end, 'halves', jsonb_build_array(
                 jsonb_build_object('day', a.local_date, 'role', a.role_key, 'who', a.name, 'delta', round(a.delta, 2), 'money', round(a.money, 2), 'note', a.note),
                 jsonb_build_object('day', b.local_date, 'role', b.role_key, 'who', b.name, 'delta', round(b.delta, 2), 'money', round(b.money, 2), 'note', b.note))) order by abs(a.money) desc, a.sku)
        from pair join d a on a.id = pair.id join d b on b.id = pair.id2 left join public.mv_products m on m.sku = a.sku), '[]'::jsonb))
  );
end
$$;
