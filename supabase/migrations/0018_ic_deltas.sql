-- 0018: what confirmations found, for Desempeño (Jose, 2026-12-21). Read-only; roles and coordinator names only, never e-mails.
-- delta is Retool's own (MANUAL - AUTO at the moment of confirming): > 0 found more than the system said, < 0 found less.
-- qty_auto can't be used to calculate it: it is the stock at the end of the day, sales included.
-- $ = the Sheet's "Delta $". The daily file doesn't bring it, so those rows use the product's latest price in the
-- Sheet (delta_money / delta, any hub, 90 days). no_price = differences left without $.
-- Weighed products are almost never exact: under 0.1 kg isn't counted as a difference (its $ still adds up).
create function public.ic_deltas(p_hub text, p_from date, p_to date)
returns jsonb
language plpgsql
stable security definer
set search_path = ''
as $$
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 70 then raise exception 'IC_RANGE'; end if;
  return (
    with ev as (
      select e.sku, e.local_date, e.event_ts, e.role_key, e.delta, e.delta_money, lower(coalesce(e.kg_pz, '')) = 'kg' as kg,
             case when e.role_key = 'extra' then
               nullif(initcap(trim(regexp_replace(split_part(coalesce(e.login, ''), '@', 1), '[._-]+', ' ', 'g'))), '')
             end as name
      from public.ic_conf_events e
      where e.hub_slug = p_hub and e.local_date between p_from and p_to and e.delta is not null
    ),
    price as (
      select distinct on (e.sku) e.sku, e.delta_money / e.delta as price
      from public.ic_conf_events e
      where e.sku in (select sku from ev where delta <> 0 and coalesce(delta_money, 0) = 0)
        and e.local_date between p_to - 90 and p_to and e.delta <> 0 and e.delta_money <> 0
      order by e.sku, e.event_ts desc
    ),
    d as (
      select ev.*, case when ev.delta = 0 then 0 when ev.delta_money <> 0 then ev.delta_money else ev.delta * p.price end as money,
             case when abs(ev.delta) < case when ev.kg then 0.1 else 0.001 end then 0 else sign(ev.delta) end as way
      from ev left join price p on p.sku = ev.sku
    )
    select jsonb_build_object(
      'people', coalesce((
        select jsonb_agg(to_jsonb(g) order by g.role, g.name nulls first)
        from (
          select role_key as role, name, count(*) as n,
                 count(*) filter (where way > 0) as more, count(*) filter (where way < 0) as less,
                 round(coalesce(sum(money) filter (where delta > 0), 0), 2) as more_money,
                 round(coalesce(sum(-money) filter (where delta < 0), 0), 2) as less_money,
                 count(*) filter (where way <> 0 and money is null) as no_price
          from d group by role_key, name
        ) g), '[]'::jsonb),
      'top', coalesce((
        select jsonb_agg(jsonb_build_object('sku', t.sku, 'name', coalesce(m.name, t.sku), 'day', t.local_date, 'role', t.role_key, 'who', t.name,
                 'delta', round(t.delta, 2), 'unit', case when t.kg then 'kg' else 'pz' end, 'money', round(t.money, 2)) order by abs(t.money) desc, t.sku)
        from (select * from d where money <> 0 order by abs(money) desc, sku limit 10) t
        left join public.mv_products m on m.sku = t.sku), '[]'::jsonb))
  );
end
$$;
revoke all on function public.ic_deltas(text, date, date) from public;
grant execute on function public.ic_deltas(text, date, date) to anon, authenticated;
