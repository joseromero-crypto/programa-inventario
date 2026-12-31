-- The 3D map uses a packed copy of Masterview's photos. This says which ones are new or changed since it was packed,
-- so only those are loaded from Masterview.
-- p_known: {"SKU": first 8 characters of the md5 of its photo link}. Returns [[sku, link], …].
-- Read only: mv_products is read, never altered.
create function public.ic_product_photos(p_known jsonb)
returns jsonb
language sql
stable security definer
set search_path to ''
as $$
  select coalesce(jsonb_agg(jsonb_build_array(p.sku, p.raw->>'Image URL') order by p.sku), '[]'::jsonb)
  from public.mv_products p
  where p.raw->>'Image URL' like 'https://%'
    and (p_known->>p.sku) is distinct from left(md5(p.raw->>'Image URL'), 8)
$$;
revoke all on function public.ic_product_photos(jsonb) from public;
grant execute on function public.ic_product_photos(jsonb) to anon, authenticated;
