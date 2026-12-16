-- Phase 1 of the full app (docs/inventarioConf-app-spec.md): priorities, capacity and access.
-- Only ic_ objects are created or changed. mv_product_city is read, never altered.
--   * Location rules: the category decides the cold room, in every hub.
--   * Priority list per hub: rules (filters) and hand picks. The starting rules are data, editable.
--   * Capacity per person and weekday, and the fixed days of aux_inv's week.
--   * Hub PINs (hashed) and a log of configuration changes: service role only.
--   * ic_mv_supply(city): supplier and customer min. shelf life (anon, security definer).

-- ───────────── cold room: Carnes and not frozen, whatever the aisle code (Jose, 2026-12-16) ─────────────
-- The "not frozen" half lives in the app (matchCode): a cold_room rule never takes a frozen product.
delete from public.ic_location_rules where kind = 'cold_room';
insert into public.ic_location_rules (hub_slug, priority, match_regex, normalize_to, kind, group_label, note, category)
select h.hub_slug, 1, '^.+$', 'Frescos', 'cold_room', 'Cuarto frío',
       'Carnes sin congelar = cuarto frío, en cualquier pasillo', 'carnes'
from public.ic_hub_config h;

-- Condesa: B1…B4 are room-temperature aisles and B01…B10 are freezers. The shared rule joined B1 with B01;
-- here only the two-digit codes are freezers (similar codes are never merged).
update public.ic_location_rules
set match_regex = '^B0([1-9])$', note = 'B01 a B09. B1, B2, B3 y B4 son pasillos a temperatura ambiente'
where hub_slug = 'mh-condesa' and priority = 10 and match_regex = '^B0*([1-9])$';

-- The notes are shown in Configuración now: in Spanish.
update public.ic_location_rules set note = 'Por revisar: no se confirman' where note = 'to review';
update public.ic_location_rules set note = 'Pasillos de una letra' where note = 'single-letter aisle';

-- ───────────── the fixed days of aux_inv's week, and capacity per weekday ─────────────
alter table public.ic_hub_config
  add column priority_days int[] not null default '{1,2}' check (priority_days <@ '{1,2,3,4,5,6,7}'::int[]),
  add column cold_days     int[] not null default '{3,4}' check (cold_days     <@ '{1,2,3,4,5,6,7}'::int[]),
  add column freezer_days  int[] not null default '{5}'   check (freezer_days  <@ '{1,2,3,4,5,6,7}'::int[]);
update public.ic_hub_config set priority_days = '{2}' where hub_slug = 'mh-contry';

-- SKUs with stock per weekday, Monday first (7 values, 0 = doesn't work that day). weekly_capacity and
-- days stay in step with it (ic_schedule_save). The starting values are today's weekly ÷ days.
alter table public.ic_roles add column capacity_by_day int[];
update public.ic_roles r
set capacity_by_day = array(
  select case when d = any (r.days) and cardinality(r.days) > 0 then round(r.weekly_capacity::numeric / cardinality(r.days))::int else 0 end
  from generate_series(1, 7) d order by d);
alter table public.ic_roles
  alter column capacity_by_day set not null,
  alter column capacity_by_day set default '{0,0,0,0,0,0,0}',
  add constraint ic_roles_capacity_by_day_check check (
    cardinality(capacity_by_day) = 7 and array_position(capacity_by_day, null) is null
    and 0 <= all (capacity_by_day) and 2000 >= all (capacity_by_day));

-- ───────────── plan layers ─────────────
alter table public.ic_slot_units drop constraint ic_slot_units_layer_check;
alter table public.ic_slot_units add constraint ic_slot_units_layer_check
  check (layer in ('priority','cold_room','tier0','freezer','rotation','tier_weekly','unidentified'));

-- ───────────── the priority list ─────────────
-- A rule is a set of filters that must all match; an empty filter doesn't count, but one must be set.
create table public.ic_priority_rules (
  id         bigint generated always as identity primary key,
  hub_slug   text not null references public.ic_hub_config(hub_slug) on update cascade,
  position   int  not null check (position >= 1),
  level      int  not null check (level in (1, 2)),          -- 1 = siempre, 2 = si cabe
  tiers      text[] not null default '{}',                   -- '0', '1' … '8.2'
  max_days   int check (max_days between 0 and 3650),        -- customer min. shelf life ≤ N days
  suppliers  text[] not null default '{}',
  unique (hub_slug, position),
  check (cardinality(tiers) > 0 or max_days is not null or cardinality(suppliers) > 0)
);

-- SKUs and racks added or excluded by hand.
create table public.ic_priority_picks (
  hub_slug  text not null references public.ic_hub_config(hub_slug) on update cascade,
  kind      text not null check (kind in ('sku', 'rack')),
  key       text not null check (key <> ''),
  mode      text not null check (mode in ('include', 'exclude')),
  primary key (hub_slug, kind, key)
);

-- Starting rules (spec section 3). From here on they are edited in the app.
insert into public.ic_priority_rules (hub_slug, position, level, tiers, max_days, suppliers)
select h.hub_slug, r.position, r.level, r.tiers, r.max_days, r.suppliers
from public.ic_hub_config h
cross join (values
  (1, 1, '{0}'::text[], null::int, '{}'::text[]),
  (2, 1, '{}',          5,         '{}'),
  (3, 1, '{}',          7,         array['Bimbo','Marinela','Hygeia','Javier Marcos','Mission Foods','Tortiregias','Los Reyes','Guerreros del maíz','Sara','María La Altanera']),
  (4, 2, '{1}',         null,      '{}')
) as r(position, level, tiers, max_days, suppliers)
where h.in_plan;

-- ───────────── access ─────────────
-- PBKDF2-SHA256 hashes, made and checked in ic-admin. The PIN itself is never stored.
create table public.ic_hub_pins (
  hub_slug      text primary key references public.ic_hub_config(hub_slug) on update cascade,
  salt          text not null,
  hash          text not null,
  iterations    int  not null check (iterations >= 10000),
  failed        int  not null default 0,
  locked_until  timestamptz,
  updated_at    timestamptz not null default now()
);

create table public.ic_config_log (
  id        bigint generated always as identity primary key,
  hub_slug  text not null references public.ic_hub_config(hub_slug) on update cascade,
  at        timestamptz not null default now(),
  actor     text not null,
  action    text not null,
  detail    jsonb not null default '{}'
);
create index ic_config_log_hub on public.ic_config_log (hub_slug, at);

alter table public.ic_priority_rules enable row level security;
alter table public.ic_priority_picks enable row level security;
alter table public.ic_hub_pins       enable row level security;
alter table public.ic_config_log     enable row level security;
revoke all on public.ic_priority_rules, public.ic_priority_picks, public.ic_hub_pins, public.ic_config_log from anon, authenticated;
grant select on public.ic_priority_rules, public.ic_priority_picks to anon, authenticated;
create policy ic_public_read on public.ic_priority_rules for select to anon, authenticated using (true);
create policy ic_public_read on public.ic_priority_picks for select to anon, authenticated using (true);
grant all on public.ic_priority_rules, public.ic_priority_picks, public.ic_hub_pins, public.ic_config_log to service_role;

-- ───────────── reads ─────────────

-- [[sku, supplier, customer min. shelf life in days], ...] for one city (lowercase, as ic_hub_config).
-- Outside Monterrey most products say "Calii MTY" (or "Calii MTY Carnes"): then it's Monterrey's supplier.
create function public.ic_mv_supply(p_city text)
returns jsonb
language sql
stable security definer
set search_path to ''
as $$
  select coalesce(jsonb_agg(jsonb_build_array(
           c.sku,
           nullif(trim(case when c.proveedor ilike 'Calii MTY%' then coalesce(m.proveedor, c.proveedor) else coalesce(c.proveedor, m.proveedor) end), ''),
           coalesce(substring(c.raw->>'Shelf life min. user (days)' from '^\s*(\d{1,5})\s*$'),
                    substring(m.raw->>'Shelf life min. user (days)' from '^\s*(\d{1,5})\s*$'))::int
         ) order by c.sku), '[]'::jsonb)
  from public.mv_product_city c
  left join public.mv_product_city m on m.sku = c.sku and lower(m.city) = 'monterrey'
  where lower(c.city) = lower(p_city)
$$;

-- Which hubs have a coordinator PIN, and since when. Never the hash.
create function public.ic_hub_pin_status()
returns jsonb
language sql
stable security definer
set search_path to ''
as $$
  select coalesce(jsonb_object_agg(p.hub_slug, p.updated_at), '{}'::jsonb) from public.ic_hub_pins p
$$;

revoke all on function public.ic_mv_supply(text) from public;
revoke all on function public.ic_hub_pin_status() from public;
grant execute on function public.ic_mv_supply(text) to anon, authenticated;
grant execute on function public.ic_hub_pin_status() to anon, authenticated;

-- ───────────── writes (ic-admin, service role only; one transaction each) ─────────────

create function public.ic_config_hub(p_hub text) returns void
language plpgsql set search_path to ''
as $$
begin
  perform 1 from public.ic_hub_config where hub_slug = p_hub for update;
  if not found then raise exception 'IC_HUB_UNKNOWN'; end if;
end
$$;

-- p: { hub_slug, rules: [{ level, tiers, max_days, suppliers }], picks: [{ kind, key, mode }] }. Replaces the list.
create function public.ic_priorities_save(p jsonb, p_actor text) returns jsonb
language plpgsql set search_path to ''
as $$
declare
  v_hub text := p->>'hub_slug';
begin
  perform public.ic_config_hub(v_hub);
  delete from public.ic_priority_rules where hub_slug = v_hub;
  delete from public.ic_priority_picks where hub_slug = v_hub;
  insert into public.ic_priority_rules (hub_slug, position, level, tiers, max_days, suppliers)
  select v_hub, n, (r->>'level')::int, array(select jsonb_array_elements_text(r->'tiers')), (r->>'max_days')::int,
         array(select jsonb_array_elements_text(r->'suppliers'))
  from jsonb_array_elements(p->'rules') with ordinality t(r, n);
  insert into public.ic_priority_picks (hub_slug, kind, key, mode)
  select v_hub, x->>'kind', x->>'key', x->>'mode' from jsonb_array_elements(p->'picks') x;
  insert into public.ic_config_log (hub_slug, actor, action, detail) values (v_hub, p_actor, 'priorities_save', p - 'hub_slug');
  return jsonb_build_object('ok', true, 'rules', jsonb_array_length(p->'rules'), 'picks', jsonb_array_length(p->'picks'));
end
$$;

-- Copies a hub's rules and hand-picked SKUs. Racks aren't copied (codes differ by hub): each target keeps its own.
create function public.ic_priorities_copy(p_from text, p_to text[], p_actor text) returns jsonb
language plpgsql set search_path to ''
as $$
declare
  v_to text;
begin
  perform public.ic_config_hub(p_from);
  foreach v_to in array p_to loop
    if v_to = p_from then raise exception 'IC_SAME_HUB'; end if;
    perform public.ic_config_hub(v_to);
    delete from public.ic_priority_rules where hub_slug = v_to;
    delete from public.ic_priority_picks where hub_slug = v_to and kind = 'sku';
    insert into public.ic_priority_rules (hub_slug, position, level, tiers, max_days, suppliers)
    select v_to, position, level, tiers, max_days, suppliers from public.ic_priority_rules where hub_slug = p_from;
    insert into public.ic_priority_picks (hub_slug, kind, key, mode)
    select v_to, kind, key, mode from public.ic_priority_picks where hub_slug = p_from and kind = 'sku';
    insert into public.ic_config_log (hub_slug, actor, action, detail) values (v_to, p_actor, 'priorities_copy', jsonb_build_object('from', p_from));
  end loop;
  return jsonb_build_object('ok', true, 'hubs', cardinality(p_to));
end
$$;

-- p: { hub_slug, priority_days, cold_days, freezer_days, roles: [{ role, capacity_by_day: [7] }] }.
-- The hub works the days on which someone has capacity.
create function public.ic_schedule_save(p jsonb, p_actor text) returns jsonb
language plpgsql set search_path to ''
as $$
declare
  v_hub  text := p->>'hub_slug';
  v_role jsonb;
  v_cap  int[];
  v_work int[];
begin
  perform public.ic_config_hub(v_hub);
  for v_role in select * from jsonb_array_elements(p->'roles') loop
    v_cap := array(select x::int from jsonb_array_elements_text(v_role->'capacity_by_day') with ordinality t(x, n) order by n);
    update public.ic_roles r set
      capacity_by_day = v_cap,
      weekly_capacity = (select sum(c) from unnest(v_cap) c),
      days = case when (select sum(c) from unnest(v_cap) c) > 0
                  then array(select n::int from unnest(v_cap) with ordinality t(c, n) where c > 0 order by n) else r.days end
    where r.hub_slug = v_hub and r.role_key = v_role->>'role';
    if not found then raise exception 'IC_ROLE_UNKNOWN'; end if;
  end loop;

  v_work := array(
    select distinct n::int from public.ic_roles r, unnest(r.capacity_by_day) with ordinality t(c, n)
    where r.hub_slug = v_hub and r.active and c > 0 order by 1);
  if cardinality(v_work) = 0 then raise exception 'IC_NO_CAPACITY'; end if;

  update public.ic_hub_config set
    priority_days = array(select x::int from jsonb_array_elements_text(p->'priority_days') x order by 1),
    cold_days     = array(select x::int from jsonb_array_elements_text(p->'cold_days') x order by 1),
    freezer_days  = array(select x::int from jsonb_array_elements_text(p->'freezer_days') x order by 1),
    workdays = v_work, updated_at = now()
  where hub_slug = v_hub;
  insert into public.ic_config_log (hub_slug, actor, action, detail) values (v_hub, p_actor, 'schedule_save', p - 'hub_slug');
  return jsonb_build_object('ok', true, 'workdays', to_jsonb(v_work));
end
$$;

-- p: { hub_slug, rules: [{ priority, match_regex, normalize_to, kind, group_label, note, active, category }] }. Replaces them.
create function public.ic_location_rules_save(p jsonb, p_actor text) returns jsonb
language plpgsql set search_path to ''
as $$
declare
  v_hub text := p->>'hub_slug';
begin
  perform public.ic_config_hub(v_hub);
  insert into public.ic_config_log (hub_slug, actor, action, detail)
  values (v_hub, p_actor, 'location_rules_save', jsonb_build_object('before',
    (select coalesce(jsonb_agg(to_jsonb(r) - 'id' - 'hub_slug' order by r.priority), '[]'::jsonb) from public.ic_location_rules r where r.hub_slug = v_hub),
    'after', p->'rules'));
  delete from public.ic_location_rules where hub_slug = v_hub;
  insert into public.ic_location_rules (hub_slug, priority, match_regex, normalize_to, kind, group_label, note, active, category)
  select v_hub, (r->>'priority')::int, r->>'match_regex', r->>'normalize_to', r->>'kind', r->>'group_label', r->>'note', (r->>'active')::boolean, r->>'category'
  from jsonb_array_elements(p->'rules') r;
  return jsonb_build_object('ok', true, 'rules', jsonb_array_length(p->'rules'));
end
$$;

-- Set a hub's PIN (hash made in ic-admin), or remove it with a null hash.
create function public.ic_hub_pin_set(p_hub text, p_salt text, p_hash text, p_iterations int, p_actor text) returns jsonb
language plpgsql set search_path to ''
as $$
begin
  perform public.ic_config_hub(p_hub);
  if p_hash is null then
    delete from public.ic_hub_pins where hub_slug = p_hub;
  else
    insert into public.ic_hub_pins (hub_slug, salt, hash, iterations) values (p_hub, p_salt, p_hash, p_iterations)
    on conflict (hub_slug) do update set salt = excluded.salt, hash = excluded.hash, iterations = excluded.iterations,
      failed = 0, locked_until = null, updated_at = now();
  end if;
  insert into public.ic_config_log (hub_slug, actor, action) values (p_hub, p_actor, case when p_hash is null then 'pin_remove' else 'pin_set' end);
  return jsonb_build_object('ok', true);
end
$$;

-- What ic-admin needs to check a hub's PIN. null = the hub has none.
create function public.ic_hub_pin_get(p_hub text) returns jsonb
language sql stable set search_path to ''
as $$
  select jsonb_build_object('salt', salt, 'hash', hash, 'iterations', iterations, 'locked', coalesce(locked_until > now(), false))
  from public.ic_hub_pins where hub_slug = p_hub
$$;

-- Ten wrong PINs in a row lock the hub's PIN for 15 minutes; a right one starts the count again.
create function public.ic_hub_pin_attempt(p_hub text, p_ok boolean) returns void
language sql set search_path to ''
as $$
  update public.ic_hub_pins set
    failed = case when p_ok or failed >= 9 then 0 else failed + 1 end,
    locked_until = case when not p_ok and failed >= 9 then now() + interval '15 minutes' when p_ok then null else locked_until end
  where hub_slug = p_hub
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'ic_config_hub(text)', 'ic_priorities_save(jsonb, text)', 'ic_priorities_copy(text, text[], text)', 'ic_schedule_save(jsonb, text)',
    'ic_location_rules_save(jsonb, text)', 'ic_hub_pin_set(text, text, text, int, text)', 'ic_hub_pin_get(text)', 'ic_hub_pin_attempt(text, boolean)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
