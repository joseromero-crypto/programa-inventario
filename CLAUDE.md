# inventario-conf

Confirmación de inventario: generates and tracks each micro hub's 4-week confirmation plan.
Spec: `docs/inventarioConf-app-spec.md` (wins over `docs/inventarioConf-v1-plan.md`). Status and next steps: `HANDOFF.md` (update it at the end of each session).

## Stack
- Vite + vanilla TypeScript, no framework. Vitest for tests (`npm test`).
- Supabase project `armado-ch` (ref `uuqqtksxlgkztenojufm`). Tables prefixed `ic_`.
  Schema changes only via `supabase/migrations/*.sql`, never dashboard edits.
- Shared project: other apps' tables (`mv_*`, `picks`, `rec_*`, …) live there too. Never alter non-`ic_` objects.
- Access: anon may SELECT config/plan/freshness `ic_` tables only. `ic_conf_events` and `ic_logins`
  hold e-mails and are service-role only; the app reads them through security-definer RPCs
  (`ic_source_freshness`, `ic_mv_products`, `ic_flag_list`, `ic_stock_on`, `ic_product_photos`). `ic_hub_pins` (hashes), `ic_config_log`, `ic_daily_files`, `ic_stock_*`, `ic_flags`, `ic_history` (read through `ic_history_days`) and the bucket `ic-registros` are service-role only too. All writes go through Edge Functions (`sheet-ingest`,
  `ic-cycle` and `ic-history` with `x-ingest-secret`, `ic-daily` with the admin PIN or `x-ingest-secret`, `ic-admin` with `x-admin-pin`: the admin PIN, or a hub's own PIN for its capacities, days, plan moves and floor map;
  `ic-flag` with no PIN, only to add or undo "No está ahí").
- Edge Function logic lives in `supabase/functions/_shared/*.ts` (pure, Vitest-tested); `index.ts` files
  are thin Deno wrappers.
- Netlify: build `npm run build`, publish `dist`.
- `src/generator/` must stay pure (no I/O) and deterministic.
- Dates always via `src/lib/time.ts` (America/Monterrey, server "now").

## Git
- Commit locally; never push. Jose pushes from GitHub Desktop.
- Never commit secrets (`.env*`, `INGEST_SECRET`, `IC_ADMIN_PIN`).

## Visual design
- Calii theme: white + teal `#00C3B3`, Plus Jakarta Sans. `src/styles/calii-theme.css` is the
  theme (don't edit); app rules go in `src/styles/app.css` using `--c-*` tokens.
- No other hues, no gradients, no emoji, no ALL-CAPS or monospace. One loud teal element per view.
  Exception (Jose): Seguimiento's shelf cards are light teal when done and light red (`--c-danger` at 10%) when not.
  Same pair in Mapa's front view, with and without stock; Mapa's 3D view shows product photos.
- Text on teal is ink; teal text on white uses `--c-teal-dark`. Key values never wrap.
- UI in Spanish. Say pasillo, estante, nivel; never "rack". Hub picker on every load; no remembered state.
