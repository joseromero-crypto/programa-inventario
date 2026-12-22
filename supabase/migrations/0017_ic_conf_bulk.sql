-- 0017: ic_conf_for_plan also says which confirmations were saved together (Jose, 2026-12-21).
-- Registro móvil saves one product at a time. Registro de inventario, on a computer, saves a whole list at once:
-- its confirmations are milliseconds apart (measured: under 1 second or over 5, almost nothing in between).
-- Same function as 0016. A row saved less than 1 second from another of the same login gets a sixth element:
-- [sku, day, who, 'HH:MM'] · [..., 0] typed as 0 · [..., 0 or 1, 1] saved together (0 = typed as 0).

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
    select e.sku, e.local_date, e.event_ts, e.role_key, coalesce(e.qty_manual, e.qty_auto) = 0 as zero,
           e.event_ts - lag(e.event_ts) over w_login < interval '1 second' or lead(e.event_ts) over w_login - e.event_ts < interval '1 second' as bulk,
           case when e.role_key = 'extra' then
             nullif(initcap(trim(regexp_replace(split_part(coalesce(e.login, ''), '@', 1), '[._-]+', ' ', 'g'))), '')
           end as name
    from public.ic_conf_events e
    where e.hub_slug = p_hub and e.local_date between p_from and p_to
    window w_login as (partition by e.login order by e.event_ts, e.id)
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
      select jsonb_agg(jsonb_build_array(ev.sku, ev.local_date, w.i, to_char(ev.event_ts at time zone 'America/Monterrey', 'HH24:MI'))
        || case when ev.bulk then jsonb_build_array(case when ev.zero then 0 else 1 end, 1) when ev.zero then '[0]'::jsonb else '[]'::jsonb end order by ev.event_ts)
      from ev join w on w.role_key = ev.role_key and w.name is not distinct from ev.name), '[]'::jsonb)
  ) into v;
  return v;
end
$$;
