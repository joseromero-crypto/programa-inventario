-- CH Guadalupe's own accounts, seen in its Registro de inventario of 2026-12-21 (212 and 16 confirmations, nobody else).
-- With them its daily file proves whose it is, like every other hub's. The hub stays out of the plan (in_plan = false).
insert into public.ic_logins (hub_slug, login, assign, category_map, note) values
  ('ch-guadalupe', 'aux.inventario.mty', 'aux_inv', null, null),
  ('ch-guadalupe', 'aux.calidad.mty',    'aux_cal', null, 'coverage only')
on conflict (hub_slug, login) do nothing;
