-- Jose, 2026-11-12. Only ic_ objects are changed.
--   * Location rules can be limited to one assembly category. Cumbres: aisle A holds the Carnes cold
--     room and abarrotes/graneles shelves; only the Carnes part is the cold room, the rest of A becomes
--     normal shelves (A-0 … A-4) through the generic shelf rule.
--   * Layer 4 ("tiers semanales", weekly top-tier shelves) is a per-hub option, off by default. Every
--     hub starts on the monthly rotation in physical order.

alter table public.ic_location_rules
  add column category text check (category in ('carnes', 'abarrotes'));

alter table public.ic_hub_config
  add column weekly_tiers boolean not null default false;

update public.ic_location_rules
set category = 'carnes', note = 'Solo la parte de Carnes del pasillo A es cuarto frío (Jose, 2026-11-12)'
where hub_slug = 'mh-cumbres' and kind = 'cold_room' and match_regex = '^A$';
