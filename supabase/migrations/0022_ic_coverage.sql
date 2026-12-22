-- 0022: different products each hub confirmed in some days, out of its catalogue and out of what had stock (Jose, 2026-12-22).
-- catalog = products in the hub's latest daily file. stock = products with units (Final [AUTO] > 0) on at least one of those days
-- that has its file: the ones nobody confirmed (ic_stock_missed) plus the confirmed ones.
-- by: per role, and '' for the whole hub: [different products confirmed, zeros included; those confirmed on a day they had units].
-- Only counts leave: no logins, no SKUs. p_ranges: [["2026-12-07","2026-12-13"], ...], the weeks chosen, not always in a row.
create function public.ic_coverage(p_hub text, p_ranges jsonb)
returns jsonb
language plpgsql
stable security definer
set search_path = ''
set plan_cache_mode = 'force_custom_plan'
as $$
begin
  if jsonb_typeof(p_ranges) is distinct from 'array' or jsonb_array_length(p_ranges) not between 1 and 12
     or exists (select 1 from jsonb_array_elements(p_ranges) x where coalesce((x->>1)::date - (x->>0)::date, -1) not between 0 and 70) then raise exception 'IC_RANGE'; end if;
  return (
    with r as (select (x->>0)::date as f, (x->>1)::date as t from jsonb_array_elements(p_ranges) x),
    files as (select distinct d.local_date from public.ic_daily_files d join r on d.local_date between r.f and r.t where d.hub_slug = p_hub),
    ev as (
      select distinct e.sku, e.role_key, coalesce(e.qty_auto > 0, false) and e.local_date in (select local_date from files) as units
      from public.ic_conf_events e join r on e.local_date between r.f and r.t
      join public.ic_stock_current s on s.hub_slug = e.hub_slug and s.sku = e.sku
      where e.hub_slug = p_hub
    ),
    had as (
      select m.sku from public.ic_stock_missed m where m.hub_slug = p_hub and m.local_date in (select local_date from files)
        and m.sku in (select s.sku from public.ic_stock_current s where s.hub_slug = p_hub)
      union select sku from ev where units
    ),
    n as (
      select coalesce(role_key, '') as role, count(distinct sku) as skus, count(distinct sku) filter (where units) as units
      from ev group by grouping sets ((), (role_key))
    )
    select jsonb_build_object(
      'catalog', (select count(*) from public.ic_stock_current s where s.hub_slug = p_hub),
      'stock', (select count(*) from had),
      'by', (select jsonb_object_agg(role, jsonb_build_array(skus, units)) from n))
  );
end
$$;

revoke all on function public.ic_coverage(text, jsonb) from public;
grant execute on function public.ic_coverage(text, jsonb) to anon, authenticated, service_role;
