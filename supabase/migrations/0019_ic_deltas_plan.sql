-- 0019: ic_deltas took over 3 seconds (anon's limit) from the 6th call on one connection: Postgres then reuses a plan
-- made without knowing the hub and the dates. Planning every call with its real values keeps it at about 0.1 s.
alter function public.ic_deltas(text, date, date) set plan_cache_mode = 'force_custom_plan';
