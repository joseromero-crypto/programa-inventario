# Inventario conf — handoff

Newest first. Spec: `docs/inventarioConf-app-spec.md` (wins). Before it: `docs/inventarioConf-v1-plan.md` (hub-rules `docs/inventarioConf-hub-rules.md` wins where they differ).
Generator details: `src/generator/README.md`.

## Rule for every session (Jose, 2026-12-18): the current data is not correct
The sorting isn't final. Build the skeleton: the app must work from whatever data exists and from the inputs typed in it. Every rack, count,
coverage table and suggested move in these notes and in the spec is provisional: don't design for it, report it or ask Jose to act on it.
He will say when the data is correct; drafts are generated then.

## 2026-12-31 — Mapa: an estante's front with its stock, 3D and search
**Asked by Jose:** front view with stock colors, 2D by default and 3D as a button. **Wording: never "rack" in the app; pasillo, estante, nivel.** **Live (2026-12-31, Jose's yes):** migration 0028 (read only). **Left for Jose:** push.
- **Front** (`src/lib/mapa/front.ts`, tested): one box per product, by level, light teal with stock and light red without; "3 de 9" per level. Stock is the hub's total, so a product in two places counts in both.
  Out of stock doesn't mean old: that needs the date it last had stock, which isn't shown.
- **3D** (`src/lib/mapa/scene.ts`, three.js 0.147, loaded only when asked): whole, from above, or walking (keys, or the round control on a phone). Saved map, current sorting. Freezers are closed boxes.
- **Photos** (`src/lib/mapa/photos.ts`): a packed copy in `public/mapa-3d` (12 MB, all of Masterview on 2026-12-31), plus the new and changed ones straight from Masterview when the 3D opens.
  `ic_product_photos` compares each link's mark with the packed one. A picture replaced under the same link isn't noticed (Jose thinks the link always changes). It takes up to 256;
  past that, run `scripts/fotos3d.py` and push. Checked by marking H-8's 48 photos as new or changed: all loaded, and the 3D opened in 2.5 s.
- **How many times a photo repeats is only filling:** the level's width is split evenly among its products and each photo repeats while it fits, up to 5. Not stock, not sales. The sorting has no left-to-right position.
- **Planogram:** example of G-2 read from Jose's photo in `docs/planograma-g2.html`. A real one needs each product's position and fronts, which nobody has recorded.
- The live map is at version 2: Jose's first real save worked.
- Checked with the real sorting on computer and phone sizes, opening the screen directly (no PIN here); not on a real phone.

## 2026-12-31 — Hub PINs of 4 digits
**Asked by Jose:** the coordinator's PIN takes 4 to 12 digits (was 6 to 12). Changed in the screen and in `ic-admin`; PINs already set still work.
**Live (2026-12-31, Jose's yes):** `ic-admin` redeployed; a wrong PIN is still refused. **Left for Jose:** push, for the screen.

## 2026-12-31 — Mapa: Contry's floor map in the app
**Asked by Jose:** the hub's layout as a visual aid and to plan the sorting; built in the app, editable. **Only Contry: the other hubs wait** (Jose).
**Live (2026-12-31, Jose's yes):** migration 0027 and `ic-admin` redeployed. Checked: Contry's version 1 reads fine and a wrong PIN is refused. **Left for Jose:** push, then the first real save.
- **Coordinador › Mapa** (`src/pages/mapa.ts`, rules in `src/lib/mapa/`), only for a hub with a row in `ic_layouts`. Tap a rack: levels, products, who and when. Colors: products, priority 1 and 2, this week.
- **The map holds places and codes, never products.** They come from the same tree as the Guía, so a new sorting updates it. Codes with products and no place show under "Por ubicar".
- **Editar mapa:** aisle, one piece, or walls and rooms. Saved with the admin PIN or the hub's own; each save is a new version (`ic_layout_save`) and an old one can be brought back.
  If someone else saved meanwhile, it is refused. Unsaved changes live in memory only.
- **A letter can be used by every category** (Jose): a code's carnes (dairy, deli, Calii Fresh) are in a cold room, its abarrotes on the aisle's estante. The map splits by category, not by temperature:
  a place marked `t: 'frio'` holds the carnes, any other holds the rest (or everything, if the code only has carnes). A's carnes are in Lácteos; B's are in Hierbas. Q's carnes are in Lácteos too, but their Q code in the sorting is wrong (Jose, 2026-12-31): don't place them, they leave Por ubicar when the sorting is corrected.
  What has no place shows in Por ubicar as "B-3 refrigerado". Refrigerated places take their visits from the cold room's two halves. **Left for Jose:** put B-1 and B-3 refrigerado in Hierbas, with the editor.
- **Draft 1** comes from the cameras and Jose's corrections; sizes are estimates. `docs/mapa-contry.html` is the prototype it was converted from.
- **To check at the hub:** codes of the three freezers without one (B07, B14 and B16 are left), whether pads are on G-9, the Q rack across from Q-1 and Q-2, O's numbers, P's order, B11.
- Checked in the browser with the real sorting and a simulated save, on computer and phone; tests cover the SQL. The real save hasn't run.
- **Another hub later:** insert its version 1 in a migration (it can be one room); everything else is done in the editor.

## 2026-12-31 — Registro de recepción: a day can be empty
**Found by Jose:** Retool's Registro de recepción files a transfer under the day the CH sent it; Registro de inventario, under the day the hub received it. FyV, carnes and the rest
of the cold arrive the same day, suppliers have no envío, abarrotes arrive 1 to 5 days later (917 of 979 dry ones; 0 of 1,351 cold ones).
- MH Guadalupe Dec 27 (a Sunday) only received abarrotes sent on Saturday, so its file has no entradas and was rejected twice. **Now** (`emptyDay` in `scripts/registros.mjs`) a file
  with no entradas is accepted only if everything received that day is dry and in a CH's salida of the 7 days before. That day is loaded, empty.
- CH CDMX isn't among our files, so an empty day of Condesa whose abarrotes came from there would still be rejected.
- Each file is downloaded once, the next morning: a transfer received later isn't in it. Supplier orders, what mh-recibo needs, are almost never late (4 of 2,042).
- **Left for Jose:** push.

## 2026-12-29 — Racks that appear during a cycle
**Asked by Jose:** every day, compare the structure with the plan; a new rack nobody has is added on the chillest day left, and he is told.
**Live (2026-12-29, Jose's yes):** migration 0026 and `ic-cycle` redeployed. Checked: it refuses a wrong secret, another hub's plan and a sheet's plan; no plan changed. It does nothing
until cycle 2 (the hubs' sheets are left alone), so the first real run is Jan 4. **Left for Jose:** push.
- **Rules** (`src/lib/plan/newRacks.ts`): new = products with stock and no visit in the cycle. It goes to the person and day furthest below their guide with the rack added, from tomorrow on; ties: who
  walks that aisle that day, then the first day. Freezers and Carnes stay with aux_inv. One it added that leaves the sorting before its day loses its visit. No days left = next cycle.
  The day is chosen over the whole rest of the cycle, even if it is weeks away (Jose, 2026-12-29; a limit of 5 workdays was offered).
- **Stops:** more than 20 new racks in a day (names changed), or a sorting that places under 85% of the products with stock (`sortingProblem`).
- **He is told** in the morning task's Slack message to himself, with the rack, its products, day and person. `ic_plan_log` keeps each change (`new_racks`), so how often it happens can be counted.
- **How often**, Dec 15-28, from the daily files' positions, as the plan names racks: 12 in 5 hub-days. Zapopan 8 (M-1, M-2, M-3, M-4, M-6, M-7, M-8, A2-1 on 3 days), Condesa 3 on one day (two are
  the same name with one or two spaces), Avícola 1 that lasted a day. Contry, Cumbres, Guadalupe and San Nicolás: none.
- Condesa's sorting was uploaded with only Ambiente on 2026-12-29 17:17 and replaced with a whole one (4,492 rows) at 18:31. The stop caught it.
- `20261229200026_rec_recepcion.sql` is a placeholder for mh-recibo's migration.

## 2026-12-29 — Cycle 2 comes from the generator, and cycles start by themselves
**Asked by Jose:** an automatic next cycle, generated (not cycle 1 repeated) and better than cycle 1. Generating with today's sorting is his decision.
**Live (2026-12-29, Jose's yes):** migration 0025, the function `ic-cycle`, and step 7 of the morning task (`node scripts/registros.mjs ciclo`). Checked: it refuses a wrong secret and
an early start. The first real save is Friday Jan 1 and the first start Sunday Jan 3. **Left for Jose:** push (Plan's "Generar borrador" for the next cycle).
- **When** (`cycleStep`, `src/lib/plan/next.ts`): from the Friday before the end the plan is saved as a draft, so it can be checked and moved in Plan; on Sunday (or the first
  day the computer is on) it is activated. A draft that already starts after the cycle is never regenerated. An unpublished edit of the active plan waits until Sunday, then
  it is replaced. Older drafts are replaced (Contry's of Nov 11). `ciclo --ver` only looks. The database checks the dates again (0025).
- **Stops** if the plan visits under 85% of the products with stock (a sorting uploaded with a filter): `planProblem`, `sortingProblem`.
- **Generator v2.2.0:** days and weeks cut as evenly as whole racks allow (`cut.ts`, least squares). **Nothing carries over from the last cycle** (Jose: once a cycle is over we move on);
  3 or more frozen products on a code with no freezer type get a stop, "NESTLE (congelados)" (`frozenStops`, generated plans only: cycle 1's results don't change).
- **Capacities (0025):** cycle 1's programs per person and weekday instead of the 48-a-day guesses; the morning lead has no Monday. aux_inv keeps 140 (Contry 175) on the priority days.
- **Plan › Generar borrador** in a cycle's last week now makes the next cycle's plan, not the current week's.
- **Cycle 1 vs 2**, products with stock on a planned rack: 3,418→3,543 Contry, 3,371→3,625 Cumbres, 3,563→3,649 Guadalupe, 3,616→3,643 San Nicolás, 3,462→3,569 Avícola,
  3,052→3,066 Condesa, 2,689→2,973 Zapopan. The difference is almost all products that today's sorting puts on racks, or levels, the sheets didn't list (Contry P-4, P-5, M-8;
  Cumbres A-0, J-6, G-4; Zapopan M and J). The rest of the stock is mostly FyV (105-125 per hub, daily, Calidad), sin estante (confirmed with the aisle) and no usable position.
  Known: Cumbres, San Nicolás and Avícola leads get more; in Condesa and Zapopan racks over 90 products leave some days of a lead empty.
- Checked: tests, build, the 7 plans generated without saving, and the screens on Jan 3 and 4 with changed answers in the browser tab. The real save and start haven't run.

## 2026-12-29 — The morning task also reads Registro de recepción (for mh-recibo)
**Asked by Jose:** know which supplier orders each hub uploads by CSV and which it types, and who. **Live:** the task's instructions, the function `rec-recepcion` and the
table `rec_recepcion` (both belong to the mh-recibo repo; nothing `ic_` changed). **Left for Jose:** push.
- `registros.mjs recepcion pendientes | recepcion <hub> <day>`. Only rows with an entrada are sent, users without their domain. CSVs 14 days in `~/Downloads/registros-recepcion`.
- The file names no hub or day: the shelves tell the hub (own 0.99, others 0.00), the entry times against that day's inventory file tell the day (`receptionCheck`).
- `subir` and `recepcion` now take only a `table-data` file with their own columns: another Retool table downloaded at the same moment was once picked up and deleted.
  A rejected reception file is renamed, never deleted.

## 2026-12-29 — Histórico and the daily save
**Live (2026-12-29, Jose's yes):** migration 0024, the function `ic-history`, and this cycle saved: 22 days (Dec 7-28) for the 7 hubs, 15 of them final,
equal to what the app calculates. **Left for Jose:** push.
- **"Sin estante" now count** (Jose, `looseShares` in `_shared/seguimiento.ts`): an aisle's products without estante, confirmed (not as 0) in the window by the person
  who visits racks of that aisle that week, fill those racks, earliest first, each up to the share the plan gave it. Once per product, person, week and aisle; the bloque
  extra takes none. In Cumplimiento, Desempeño, Histórico and Seguimiento. The saved days already use it. The weekly close (`ic-admin`) doesn't: no close has been
  made yet; to add it, send the aisles' lists in `closeInputs`.
- **Asked by Jose:** save each day, and a tab with each hub's change cycle over cycle, by cycle or by week, starting with the active cycle.
- **`ic_history`**: a row per hub, day and role (assigned, done, confirmed, delta absolute in money). Service-role only; the screen reads `ic_history_days()` (hub totals).
  Calculated by the app's own code (`src/lib/historico/save.ts`, run in Node through Vite by `scripts/registros.mjs`), so it equals Cumplimiento and Deltas.
  `subir` saves its hub after each file: the scheduled task's prompt didn't change.
- **When a day stops moving:** once every file from its Monday to 7 days after it is loaded. Until then it is recalculated each morning. A day without its file isn't saved.
  A cycle that ended stays open 21 days, so its last days are saved after the next plan is active.
- **`historico --rehacer`** recalculates the final days too, with today's sorting and prices. For when Jose says the data is correct or a rule changes; only when he asks.
- **Administración › Histórico** (`src/pages/historico.ts`, rules in `src/lib/historico/stats.ts`): Asignado %, products confirmed (everyone, coordinators included) and deltas.
  An unfinished period is compared with the same days of the one before. Per person is saved but not shown.
- **Holidays count as assigned** (Jose, 2026-12-29: keep them), like Dec 25 and Jan 1.
- Checked with real data on phone and computer, and with the saved days.

## 2026-12-22 — Cumplimiento, Mi día for the team, everything else behind Coordinador
Only screens; no migration or deploy. **Left for Jose:** create each hub's PIN (none has one: Administración › Ajustes › Hubs › Configuración), then push.
Without its PIN a coordinator can't open Plan, Seguimiento or the Guía; the admin PIN opens any hub.
- **Asked by Jose:** less noise; completion counted in products, per person, by day, week and cycle, before deltas; auxiliars only see Mi día.
- **Cumplimiento** (`src/pages/cumplimiento.ts`, rules in `src/lib/cumplimiento/stats.ts`): Administración opens on it, and it is the top of Coordinador.
  Third version (Jose, 2026-12-23): two columns, each in % and "x de y". **Asignado** = done of what was assigned SO FAR in the period (days with data), so its
  denominator grows every day and it should be 100%; teal = 80% (`done_ratio`) or more. **Progreso** = done of everything assigned in the period, 100% only at
  its end. One day shows only Asignado; before its data arrives, "—" and how many products it has. A hub opens into its people and one line of deltas
  (absolute, in money); a person into weeks, days and racks, and everything they confirmed. Products done ahead of their day, same week, count in Progreso
  only. Coordinador starts at its people.
- **One period filter for Cumplimiento, Coordinador and Desempeño** (`desempenoPeriodo.ts`, `lib/desempeno/period.ts`): Por ciclo (opens on the current week) or
  Por fecha (Hoy, Ayer, a day in the calendar, also days to come). One tap, one period: several weeks, "7 días" and date ranges are gone. Both screens are one
  centered column (`.ic-col`).
  - Assigned = `positiveEst` of their racks; done = `byRole` up to the late window. Same rule as `planStats`, checked equal for the 7 hubs; confirmed per day equals `ic_coverage`.
  - Weeks and the cycle add up their days (`PersonLine.planned`; `days` has only those with data, for Desempeño). The bloque extra doesn't count.
  - Yesterday shows after the 7:30 task. The same day shows only if its file is loaded that evening (Archivos).
- **A hub opens on Mi día**: person, today, no other filter (`hubHome.ts` is gone). Pendientes, "¿Nada que hacer?" and the flagged products are folded. Rack tags
  are gone. The products shown per rack are the expected with stock, the same count Cumplimiento uses. A phone left open overnight starts over on the new day.
- **Coordinador** (`src/pages/coordinador.ts`, `src/lib/coordinadorSession.ts`): one PIN for all of it, in memory, locked on going back to Mi día. It also opens the
  drafts, so Plan's "Ver borrador guardado" is gone; Plan starts on the active plan. Changes still ask for the PIN each time. It hides screens, not the tables.
- **Trimmed:** Seguimiento is only "Por estante" ("Por día" and "Pendientes" are in Cumplimiento, per person). Plan shows the week first and the rest under "Carga y
  detalles del plan". Desempeño starts with products confirmed per person; its racks on time / late / other role are only in Comparar hubs. Administración has four tabs;
  Hubs, Archivos, Datos and Programas are in Ajustes.
- Masterview, tiers and supply are kept 10 minutes in the tab: every hub's screen asked for the same list.
- Checked in the browser with real data, phone and computer width. The real PIN wasn't typed: the gate was opened from the console.

## 2026-12-22 — CH Guadalupe in the daily files
**Live (2026-12-22, Jose's yes):** migration 0023 (its two logins) and `ic-daily`. **Left for Jose:** push (the upload card).
- Daily files are now for every **active** hub (`active`), not only the ones in the plan (`in_plan`): `ic-daily`, `scripts/registros.mjs`, Administración › Archivos.
  CH Guadalupe stays `in_plan = false`: "Próximamente" in the picker, not in Datos, Desempeño or Comparar hubs.
- Its accounts are `aux.inventario.mty` and `aux.calidad.mty` (Dec 21: 212 and 16 confirmations, nobody else). 4,924 products, 2,339 with stock.
- The task will also recover CH Guadalupe since Dec 7, like the others. For days nobody confirmed, the script now compares with the hub's closest file, before or after.
- Dec 21 is loaded (228 confirmations, 2,338 with stock). Dec 7-20 is left for the morning task.
- `20261222235243_rec_sku_proveedor` is a placeholder for the receiving app's migration.
- The first morning run (Dec 22, 7:32) loaded Dec 21 for the 7 hubs with no errors.

## 2026-12-21 — Seguimiento by person; the Guía says who, when and the last time
Only screens; no migration or deploy. **Left for Jose:** push.
- **Seguimiento › Por estante › "Asignado a"**: everyone, or one person. Each option shows that person's racks and products in the cycle; choosing one shows their
  totals and their racks by aisle, one line per visit (`roleLoad` in `src/lib/seguimiento/data.ts`). The extra block isn't in the totals. A rack split by level counts
  each level as one, as the hub's sheet does.
- **Guía de estructura** (`src/lib/estructura/assigned.ts`): a closed rack says its next visit (or the last one, if all passed) and "Última vez"; opened, every visit
  with its result. Racks split by level say the number of visits, with the detail behind "Quién y cuándo, por nivel". The cold room says it once, by halves.
- **"Última vez"** = the last day at least half of the rack's goal was confirmed, by anyone, in the last 8 weeks. Not simply the latest confirmation: most racks get one
  or two loose products on any day, so that date would nearly always be a stray.
- Frozen products on codes with no freezer type (CARNES2, A CO-22) are under "Sin posición" in the Guía, without who or when; Seguimiento does show them.

## 2026-12-21 — flags: confirmed on the computer, and possible wrong positions
**Live:** migrations 0017, 0018 and 0019 (2026-12-21, with Jose's yes; 0019 fixes 0018's speed: without it `ic_deltas` timed out from the 6th call on).
The screens need his push.
- **The workflow (Jose):** people confirm at the rack with Registro móvil. Registro de inventario on a computer isn't the proper way, and nobody at a rack can
  confirm a 0: they only see what is there.
- **Desempeño › "Confirmado en Registro de inventario"** (`src/lib/desempeno/desk.ts`): per person and day, last 4 weeks, coordinators included, Calidad left out
  (the computer is their normal way: Jose). Detected by time:
  saved less than 1 second from another of the same login. Since Nov 10, 36,482 came under 1 s after the previous one, 54 between 1 and 5 s, the rest later.
  A single product saved on the computer can't be told apart. They still count toward the racks (unless 0): Jose asked to flag them, not to exclude them.
- **Productos a revisar › "Posibles posiciones equivocadas"** (`src/lib/positions.ts`): a product confirmed among another rack's products on 2 different days.
  Never the rack next to its own (H-1 and H-2): too close to say (Jose).
  Covers wrong rack, sin estante and no position. Computer lists and zeros are left out. The rules are in the file's header. Nothing is stored: it leaves when
  the sorting changes. Tested first on Nov 10–Dec 18: the guess matches the sorting 98% of the time, so the rest are the candidates.
- **Desempeño › Deltas** (`ic_deltas`, `src/lib/desempeno/deltas.ts`). **Never from the Sheet (Jose):** daily files + Masterview only; the Sheet was read once to copy
  his boss's formula (tab "Desempeño auxiliares"). Live (2026-12-21, with Jose's yes): migration 0020, `ic-daily`, and the 8 loaded files sent again.
  Prices are in since 2026-12-21 18:50 (18,546 rows, all with one). Missing: the push of the screens.
  - The screen: Dinero / Piezas switch (without prices only Piezas; a kilo counts as a piece in its %), and every line opens its 5 largest differences (day, person, note). Categories and people show only the absolute and open into the four lines (Jose didn't want them on the row).
  - Period on top of Desempeño (`src/pages/desempenoPeriodo.ts`, rules in `src/lib/desempeno/period.ts`), as Jose asked: "Por ciclo" (all of it, to start, or one or more
    weeks) or "Por fecha" (Ayer, 7 días, or a calendar with two taps; 10 weeks at most). It applies to every card. Weeks not in a row are asked to the database one by one,
    so an error and its correction in separate stretches aren't paired.
  - "Comparar hubs" (`src/pages/desempenoComparar.ts`, rules in `src/lib/desempeno/compare.ts`): deltas (any of the four lines), products confirmed and planned racks of every
    hub, ranked, for the whole hub or one position. Same period selector; "Por ciclo" only while every active plan has the same cycle. It warns when hubs don't have the same days of files.
    "Productos confirmados" also has each hub's different products (migration 0022 `ic_coverage`, live 2026-12-22, Jose's yes): out of the catalogue (latest daily file; zeros count)
    and out of the ones with units on some day of the period (a zero doesn't count). It follows the position and the period.
  - % = |delta $| / $ expected; expected = (counted − delta) × price, never under 0. delta = Retool's + Merma (MNA). price = Source Price **Sin IVA**.
    Checked with the 7 files of Dec 18 against his Sheet: all within 0.3 points but two. Cumbres 9.26% vs 11.79%: we leave out 5 corrected errors (11.83% with them).
    Guadalupe 4.86% vs 5.80%: same quantities and deltas product by product; some FyV prices differ (YZT394 alone is $334 of it).
    He prices every hub with one list; we use each hub's city (626 products differ).
  - Prices: `calii-invoice-reader` keeps "Source Price (Sin IVA)" (`MV_CITY_COLUMNS`, live). A price is always the last Masterview upload's, not the day's.
  - Error and correction (0020): same product, opposite signs, both ≥ $300 (30 pz or kg without a price), within 10%, up to 7 days: both leave the totals and are listed. No pair = it counts, with its note shown.
    Contry's Cilantro −14,413 (Dec 7) has no pair: the error was on Dec 6, before the files start (Dec 7).
  - History: only days with a file. On 2026-12-21 (evening, at Jose's request) Dec 7–20 was filled for the 7 hubs: all 98 files are loaded.
    10 had been rejected for having confirmations typed days later (92: people pick a past day in Retool). They loaded after `ic-daily` was redeployed with the fix (Jose's yes).
    Migration 0021 (live 2026-12-22, Jose's yes): loading a file also moves rows that had come through the Sheet to the file's day. 36 of the 92 were moved
    (Zapopan 8 and 9, Avícola 10 sent again).
    New rule (`fileDay` in `daily_file.ts`): the file proves its own day (min. fecha − min. días of each product),
    so later confirmations belong to that day, and a table that hadn't refreshed is rejected. All 98 files pass it.
  - Under 0.1 kg isn't counted as "con diferencia"; its $ still adds up.
- **The Sheet's nightly bridge should be turned off** (Jose, in Apps Script: delete the `daily` trigger). It still feeds confirmations of days without a file. Old rows stay.
- Checked in the browser at phone width with real data and 0017's field approximated in the tab.

## 2026-12-21 — a confirmation of 0 doesn't count toward a rack's goal
**Live:** migration 0016 and `ic-admin` (2026-12-21, with Jose's yes). The screens need his push.
- **Rule (Jose):** a typed 0 (`qty_manual`; the system's quantity only if it's missing) doesn't confirm what is physically there, so it doesn't count in "Hecho",
  the weekly close or Desempeño's on-time racks. Seguimiento shows "3 en 0, no cuentan". The same product confirmed with units in the window does count.
- **Unchanged, zeros still count:** products confirmed per day in Desempeño (the work done), "Productos confirmados en el ciclo", and Mi día's Pendientes.
- **Known effect:** the goal keeps the stock expected when the plan was made, so a rack whose products sold out since can't always reach it.
- **"Sin estante" raise the goal but don't add to the count:** fixed on 2026-12-29.
## 2026-12-21 — Plan on the phone, totals per day, days per role
Only screens (`src/pages/plan.ts`, `dayStats` in `src/lib/plan/model.ts`); no migration or deploy. **Left for Jose:** push.
- **Under 860px the week is a card per day** instead of the wide table: day total on the card, opened to see each role, and "Total de la semana" with each
  role at the end. Today's card (or the first day) starts open. No sideways scroll.
- **"Total del día"** is the table's last row on a computer. Day and week totals include the bloque extra.
- **"Carga por rol en el ciclo"** adds days, average, lightest and heaviest day. Only days with locations count, without the bloque extra; same measure as the load.

## 2026-12-21 — daily files automated, "¿Nada que hacer?", Productos a revisar
**Live:** migrations 0014 and 0015, `ic-admin` and `ic-flag` (2026-12-21, at Jose's request). "No está ahí" was saved, reloaded and undone live in Cumbres.
Not tried live, they need the admin PIN: "Resuelto" and "Editar plan activo". **Left for Jose:** push.
The task `registro-inventario-diario` runs every day at 7:30 (weekends too: Jose) on Jose's computer (app open, Chrome signed in to Retool).
- **The daily file loads without the upload screen:** `scripts/registros.mjs` (`pendientes`, `subir <hub> <day>`) and the task prompt in
  `docs/registro-diario-tarea.md`: Claude in Chrome sets Retool's filters and downloads; the script picks the file, sends it to `ic-daily` with the ingest secret
  and keeps it in `~/Downloads/registros-inventario/<day>/`. It never confirms a doubt (409): that goes to Archivos.
- **Retool's "Registro de inventario" takes past dates**, with the same stock and confirmations as a file downloaded that week (compared with Cumbres Dec 17,
  4,920 products). So missing days are recovered: the task goes back to Dec 7, newest first, 35 files a run.
- **Days nobody confirmed** (weekends) can't prove hub or day by logins: the script accepts them only when the stock matches that hub's previous file
  far better than any other hub's (83% vs 15% at most, measured). Otherwise a person uploads it. A failed run sends Jose a Slack DM.
- **If the Sheet and the file differ:** the same confirmation (hub, SKU, second) is stored once, whichever came first; one that only one route has is
  added; stock comes only from the file. Dec 18: all 3,363 of the files' confirmations had already come through the Sheet.
- Local CSVs are deleted after 14 days (the originals stay in the bucket `ic-registros`).
- **Loaded live:** Dec 18 for the 7 hubs. All their confirmations were already there from the Sheet (0 new), so both routes agree. The Sheet stays as the backup.
- **"¿Nada que hacer?"** in Mi día (Jose): products with no stock the day their rack was due that have stock now. Optional, never counted as pending.
- Administración › Marcados is now **Productos a revisar** (`src/pages/revisar.ts`): a flag can be a wrong position or false inventory in Retool.
- `docs/prompt-sorting-hub.md`: the prompt for the sorting app, to discuss with Jose there first.
- **Waiting on Jose:** what time the boss's automatic upload to the Sheet runs. The bridge can then run right after it instead of at 23:00.

## 2026-12-21 — drafts behind a PIN, draft preview, editing the active plan (live)
Live since 2026-12-21 (see above).
- **Drafts need a PIN** (Jose): Plan shows only the active plan; "Ver borrador guardado" takes the admin's or the hub's PIN (`unlock`) and stays open in that
  tab until going back to the hubs or reloading (`src/lib/draftSession.ts`). It hides the screen; the tables are still readable by anon, as before.
- **"Ver borrador en pantallas":** Mi día and Seguimiento show the draft in that tab only, with a bar over every screen (`src/pages/draftBar.ts`). Marks
  aren't saved and "No está ahí" is hidden. Outside it, Seguimiento follows only the active plan. Desempeño never uses a draft.
- **"Editar plan activo":** `ic_plan_edit_start` copies the plan to a draft (`params.edit_of`); locations move from today on; "Publicar cambios" applies the moves
  to the same plan, so its id, cycle, past days, closes and marks stay. A move whose day passed meanwhile is skipped and named. Admin PIN to start, publish
  or discard; the hub's PIN can move locations in it. It takes the hub's one draft slot: with a saved draft, the dialog says it will be deleted.
- Importing a sheet again drops edits made to that program (the dialog says so).
- Checked in the browser with the real plans and the writes faked in the tab; the SQL runs on PGlite (`tests/migrations.test.ts`, `tests/planEdit.test.ts`).

## 2026-12-21 — "No está ahí", pendientes by that day's stock, half-loaded days
Live since 2026-12-21 (see above).
- **Pendientes lists only what had stock the day the rack was due** (Jose), from that day's Registro file (`ic_stock_on`, `ic_stock_missed`), and still has stock.
  Racks whose day has no file go to "Días sin archivo de inventario" and mark nothing. Only Cumbres Dec 17 is loaded, so today almost everything is there:
  each hub's file has to be uploaded every day in Administración › Archivos.
- **"No está ahí"** on each pending product (`src/lib/flags.ts`, `ic_flags`): no PIN, can be undone, takes it off the list until the rack's next visit.
  **Administración › Productos a revisar** lists them per hub with "Resuelto" (admin PIN). A later confirmation in Retool closes one by itself.
- **Half days:** the Sheet copy runs at 23:52 and sometimes brings half of that same day (8 times since Nov 10). `ic_conf_for_plan` now counts a day as
  covered only when something was imported after it ended, or its file is loaded. It avoids false "No hecho" (and false "Faltan" in Desempeño).
- **Timing, known:** a day reaches the app through the Sheet at 23:52 of the NEXT day. So Tuesday to Friday Mi día says "Faltan los datos de ayer" and
  shows no pendientes, unless yesterday's file is uploaded in the morning.
- **Cumbres A-0** has been in the sorting since its first upload (Oct 30, 221 products; 214 on Dec 20). It was never in the hub's sheet.
- **Next:** the sorting app shows the flags as top priority; it can read `ic_flag_list(hub)` with the anon key.

## 2026-12-21 — Jose's first test of the screens: fixes
No migration or deploy: only screens. The shared `seguimiento.ts` got an optional field (`Visit.until`) that `ic-admin` doesn't use. **Left for Jose:** push.
- **Seguimiento says done or not** (Jose): "Hecho", "No hecho", or still to come. Anyone's confirmations count; after its day it's "Hecho*".
  A visit can be done late until the location's next planned week (`outcomeOf`, `final` in `src/lib/seguimiento/data.ts`). It is "No hecho" as soon as its
  day passed and its data arrived. "Tarde" and "Otro rol" stay only in Desempeño, with the 2-workday window (`result`).
- Shelf cards are light teal (done), light red (not done) or white (to come); with several visits each one has its color. Por día keeps the black tag.
- Pendientes shows only what each person missed, under its day. The list of SKUs never confirmed is gone (Jose), and `neverConfirmed` with it.
- **Mi día** always opens on today, also when the hub doesn't work that day (Contry on Monday). Each pending rack says "Tocaba: S1 miércoles · 10 de 18 confirmados".
- **Plan:** "Total de la semana" column per person: SKUs and expected with stock.

## 2026-12-21 — the hubs' sheets are the active plans (live)
**Migration 0013 is applied, `ic-admin` is deployed, and the seven programs are imported on `armado-ch` (2026-12-21, at Jose's request).** Plans 3–9,
sent with the CLI calling `ic_plan_import` (no PIN; log actor `claude-code`). Contry's draft (plan 2) is unchanged. Checked live in all seven hubs.
**Left for Jose:** push. Until then the published site shows split racks ("E-5 nivel 2") as not in the sorting.
Activating a generated draft closes that hub's sheet program, and the sheet can't be imported again over it.
Agreed with Jose, to test with the real programs without touching the plan setup. Three pieces, no separate test mode; this is the first.
- **Administración › Programas** (`src/pages/programas.ts`): one "Control estantes" .xlsx per hub, the Monday its Semana 1 began (proposed: two
  weeks before this week; Jose confirmed 2026-12-07 for all hubs), a check of what will be imported, then "Importar". Refuses another hub's file.
- **Reading it** (`src/lib/xlsx.ts`, `src/lib/plan/program.ts`): Calendario is the source, Programa estantes a cross-check. Anything it doesn't
  understand stops the import and names the row. "E5-2" = aisle E, rack 5, **level 2** (Jose); "1-1" = aisle 1, rack 1.
- **Racks split by level** (`src/lib/plan/levels.ts`): "E-5 nivel 2" tracks only that level's products. Products with no level in the sorting go to
  "E-5 (sin nivel asignado)", which is listed and judged against nobody. Used only for imported plans.
- **Places without products in the sorting** keep the sheet's name and show as such. Seguimiento no longer counts them as pending (any plan).
- **Imported plans** have `generator_version` `hoja-1` (`isSheetPlan`). Plan calls them "Programa de la hoja" and has no weekly close for them; the
  database refuses it too. Importing again replaces the import. Drafts are never touched, and an import never replaces a plan generated in the app.
- Checked with the seven real sheets on the live sorting and confirmations, read-only, with the save faked in the browser tab.

## 2026-12-18 — phase 4 built: Desempeño and recommended capacity
No migration or deploy: both read `ic_conf_for_plan`. Tests with made-up data in `tests/desempeno.test.ts`.
- **Desempeño** (`src/pages/desempeno.ts`, `src/lib/desempeno/`): a tab in **Administración** with a hub selector, behind the admin PIN (Jose).
  The PIN hides the screen; the RPC it reads is still open to anon (roles, no e-mails), as Seguimiento needs it. Per person: median of different SKUs
  confirmed per worked day and a bar per day against that weekday's capacity (last 4 weeks, up to yesterday or the last day with data).
  With an active plan, also planned vs confirmed racks and products: a tiempo, tarde, otro rol, faltan. Same matching as Seguimiento.
- **A draft never judges anyone**: without an active plan only the per-day part shows. Racks no longer in the sorting, the extra block and
  days without data are left out. The cold room's two halves count their products once.
- **Recomendada por día** in Configuración, next to the capacities: the same median. It is never applied by itself.
- Checked live read-only, and with a saved draft shown as active only inside the browser tab. Not checked with a real active plan (none yet).
- **All phases of the spec are built.** Later, per the spec: trend of deltas with receptions and weekly vs monthly confirmation; hub maps.

## 2026-12-18 — phase 3 built: daily files. Database and function are live
**Migration 0012 is applied and `ic-daily` is deployed on `armado-ch` (2026-12-18, with Jose's yes).** Checked live: confirmations and every
hub's stock unchanged, the new tables and the bucket closed to anon, no PIN or a wrong PIN gets 401. **No file has been uploaded live yet:**
the first one (PIN, gzip to the bucket, load) is the real test. **Left for Jose:** push, then upload the Cumbres file of Dec 17.
- **Administración** (`src/pages/admin.ts`, asked by Jose): one button on the main menu with three tabs: **Hubs** (the old Configuración de
  hubs), **Archivos** (upload) and **Datos** (the old Fuentes de datos). Fuentes de datos is gone from the menu and from each hub.
- **Archivos** (`src/pages/archivos.ts`): one CSV per hub, the proposed day, no PIN.
- **The admin PIN is asked to enter Administración** (Jose), kept only in memory (`src/lib/adminSession.ts`) until going back to the hubs or
  reloading; uploads send it and the server checks it. Saving in Configuración and Lista de prioridad still asks for it.
- **`ic-daily`** (`_shared/daily_file.ts`, `daily_handler.ts`): `POST ?hub=…&date=…`, the CSV as the body, `x-admin-pin` or `x-ingest-secret` (the
  automatic task, still on hold). Rejects missing columns, a cut file, another hub's logins, another day's confirmations. Answers 409 with
  `confirm` codes when the file can't prove its hub, its day, or has under half the products the hub had; resend with `&confirm=…`.
- **0012:** `ic_daily_files`, `ic_stock_current`, `ic_stock_missed` (90 days), `ic_conf_events.notas`, private bucket `ic-registros`
  (`<hub>/<date>.csv.gz`). One transaction per file. An older day never replaces newer stock. The Sheet bridge keeps running; the same row
  by both routes is stored once.
- **Stock everywhere** (Pendientes, Guía, Plan) comes from `ic_sku_stock`, which now returns the file's stock, or the last confirmed
  quantity when that is newer or there is no file. A day with its file loaded counts as covered, even with no confirmations.
- The file has no "Categoría Final": Contry's shared Calidad login is split with the Masterview's assembly category instead.
- Format taken from `table-data - 2026-12-16T112619.249.csv` (Downloads): 4,889 rows, 46 columns, as in the spec. Jose sent a
  second example (`… 2026-12-18T115047.126.csv`): same columns, loads fully on PGlite. Nothing was loaded live; tests use made-up rows (`tests/daily.test.ts`).

## 2026-12-18 — phase 2 built: Guía de estructura and Mi día
No migration or deploy: both screens only read. Checked in the browser at phone and desktop size, empty states included; Mi día with a
made-up plan kept in the browser (nothing was saved on the live database). Tests use made-up fixtures (`tests/midia.test.ts`).
- **Guía de estructura** (`src/pages/estructura.ts`, `src/lib/estructura/tree.ts`): hub → aisle → rack → level → products, totals at each
  step. Built from `normalize()` and `priorityList()`; tests check that it matches the plan's catalogue and priority racks. Priority
  levels read "prioridad 1 / 2" here, because "nivel" is the shelf's level.
- **Mi día** (`src/pages/miDia.ts`, replaces `ruta.ts`): person and day, racks in walking order with a check mark, and Pendientes
  (`src/lib/midia/pending.ts`). The marks live only on that device, per hub and active plan (`src/lib/midia/checks.ts`).
- **Pendientes, how it decides:** a product stays until anyone confirms it, counting from the Monday of the rack's latest visit. "Yesterday" =
  the hub's last workday (Friday's data is enough on Monday). The cold room is judged after its second half. Quantity = last confirmed, so
  products with no known quantity aren't listed until phase 3 brings daily stock; neither are products without estante.
- `Sku.pos` is new in the generator types: where the sorting puts the product, for screens only.

## 2026-12-18 — completing the catalogue is the rule; capacity is a guide (Jose)
- Every rack already got a day regardless of capacity; what changed is the report and the words. Plan now opens with **"Catálogo: X de Y
  productos tienen día"** and the reasons for the rest (`src/generator/catalogue.ts`), instead of "Sobrecarga". Capacity reads "guía".
- The weekly priority still stops at the guide: racks past it show "una vez por ciclo". **Decided by Jose (2026-12-18): that
  limit stays**; never load a day past it to fit more priority racks (Contry's Tuesday stays at 182, not 400). The leftovers are fixed by
  moving products: in Contry, 8 of the 10 are Marinela on G-10 (125 products), 1 on C-1 and 1 on O-3.
- Products without a day (of the sorting, FyV excluded), real data: Contry 169, Cumbres 54, Guadalupe 93, San Nicolás 285, Avícola 92,
  Condesa 115, Zapopan 109. All are "sin posición", frozen without a freezer, or ignored codes: fixed in the sorting or Configuración.
- What is missed in the cycle's last week isn't rescheduled (no weeks left); the next cycle covers it. Unchanged.
- No migration or deploy needed. The weekly close still says "por encima de su capacidad" (Edge Function text; change it on the next deploy).

## 2026-12-16 — phase 1 of the full app built (`docs/inventarioConf-app-spec.md`)
**Migration 0011 is applied and `ic-admin` is deployed on `armado-ch` (2026-12-16, with Jose's yes).** Checked live: rules and days
seeded, weekly capacities unchanged, anon can't read PINs or write, a wrong PIN gets 401, and the new screens load the live data.
Saving with the real admin PIN has not been tried yet. 169 tests pass, build green.

Jose pushed phase 1 the same day. **Left for Jose:** push again (the all-hubs view below), then generate new drafts.
Saved plans are not changed (Contry's old draft keeps its old layers).

**What's new**
- **Lista de prioridad** (per hub, admin PIN): rules, hand-picked/excluded SKUs and racks, live SKUs/Estantes tabs, copy to other hubs. Starting rules are rows in `ic_priority_rules`.
- **Configuración**: capacity per person and weekday, days of the week, special codes, location rules, hub PIN.
- **Configuración de hubs** (main menu › Administración, asked by Jose): every hub in one table (capacity, priority rules and days, codes
  without a type, PIN), and a hub selector on top of Configuración and Lista de prioridad. Switching with unsaved changes asks first.
  Inside a hub the two screens have no selector, for coordinators. Codes whose products all go to the cold room by category aren't counted.
- **Plan**: priority racks every week, cold room in two halves, the "SKUs con prioridad muy separados" alert.
- **Locations**: Carnes not frozen = cold room in any aisle; codes with no rule are aisles with their own racks. No more "Sin identificar".
- **Condesa:** B1–B4 are room-temperature aisles (247 products) and B01–B10 are freezers. The old rule joined them; 0011 separates them.
- **Hub PINs:** 4–12 digits (6–12 until 2026-12-31), hashed, locked 15 min after 10 misses. They save capacities, days and plan moves of their own hub only.
  Saving or activating a plan and the weekly close still need the admin PIN.

**Level 1 covered with 150 slots, one priority day / two** (real data; totals match the spec table):
Contry 56/64 of 66 · Cumbres 40/53 of 53 · Guadalupe 44/55 of 55 · San Nicolás 54/56 of 56 · Avícola 44/45 of 45 · Condesa 53/53 of 53 · Zapopan 47/57 of 62.
Every hub: 0 racks unscheduled, 0 products missing.

**For Jose to type in Configuración**
- Real capacities. They start as the old weekly number ÷ days, and with those most hubs are over capacity (Cumbres by 1,412 SKUs per cycle, Contry by 539).
- Types of special codes. Avícola `CARNES` and Contry `B-16`, `B-05`… are all frozen: likely freezers. Contry aisle `Z` too.

**Known:** in hubs with few, large racks the weeks come out uneven (Zapopan aux_rec: 86 to 375 SKUs), because racks aren't split and
`cut.ts` never leaves a workday empty. That code did not change in this phase. Recommended capacity is phase 4.

## Where things stood (2026-11-12, end of phase 3)
- **Done:** phases 0–3. Phase 3 = week labels, Seguimiento, weekly close. Migrations 0001–0009 are applied on
  Supabase `armado-ch`; `ic-admin` is deployed with the close actions.
- **Contry:** still a draft plan (id 2, cycle 1, 4 weeks from Mon Nov 9). **Nothing is active.** Jose activates it in
  Plan › Activar with the admin PIN. Until then Ruta del día says "no tiene un plan activo", Seguimiento follows the
  draft and says so, and the close can only be previewed.
- **Confirmations:** data now reaches **Tue Nov 10, 20:51** (814 rows since Nov 9). The Nov 6 gap is closed.
- **Not built:** Configuración hub; "reprogramar pendientes" as its own button (the close does it weekly).
- **Not pushed:** phase 3 commits are local. Jose pushes from GitHub Desktop.
- `npm test`: 136 passing. `npm run build`: green. Migrations 0001–0010 applied.
- **Local preview:** `.claude/launch.json` → `dev` on port 5180.

## 2026-12-16 — final spec written
**`docs/inventarioConf-app-spec.md` is the spec to build from; it wins over the notes below.**
- The 2026-12-16 bread numbers below are too low: that test treated "24" (°C) as refrigerated and missed the fresh bread. Corrected
  figures are in the spec (22-66 bread/tortilla and tier 0 SKUs per hub; two days cover 97-100%, Condesa not measurable yet).
- Agreed: priority 1 and 2 are separate because Contry only has Tuesday; stock storage split; original files kept in Storage.

### Later on 2026-12-16: Jose's answers (the spec is updated)
- **Priorities are not hard-coded.** The admin builds a list per hub (tiers, min days, suppliers, racks, SKUs) that forms live as SKUs and racks.
  This replaces the global filters with hub overrides below. Bread and tortilla suppliers are level 1, not 2.
- **Cold room = category, in every hub.** Data check: the 1 °C Carnes products sit on A only in Contry, Cumbres and Guadalupe. San Nicolás
  uses "2", Avícola LACTEOS, Condesa CAM-2/CAM2, Zapopan B. The live location rules are wrong for all but Cumbres; phase 1 fixes them.
- **San Nicolás's sorting is complete now** (4,889 rows). C2, D1 and similar are aisles with their own racks (C2-2-1 = aisle C2, rack 2, level 1), probably headers; the sortings are still being perfected.
- **Real Registro file received** (Cumbres, Dec 15). It has no hub or date column; the spec says how to get both.
- Confirmations are arriving again: they reach Dec 14 (Dec 8-14 loaded, about 2,600-4,100 a workday).

## 2026-12-15 — scope for the full app (Jose's decisions; build happens in a separate task)
The app gets built now, so it is ready when the sorting is. Decided:
- **Structure guide:** hub → aisle → rack → level with assigned SKUs and counts at each step. 3D view = future.
- **Capacity:** manual, person × weekday × SKUs, plus a recommendation calculated from real performance.
  Absences don't change the plan in v1. Future: mark someone inactive and spread their tasks over the team.
- **Weekly priorities:** global filters (tier, supplier, customer min shelf life) with hub overrides. They give each
  **rack a weight**. Racks are ranked and whole racks fill aux_inv's slots (small % deviation) until the cutoff.
  Low-weight racks (2 of 150) are skipped weekly; the monthly coverage still includes them. Many priority SKUs below
  the cutoff → alert that suggests which products to swap between which racks.
- **Racks stay whole.** If one must be split: same person, different days. Keep an aisle with one person if possible.
- **Auxiliar's view:** racks only, with a check-off. Each day also lists the items not done the day before: SKU on an
  assigned rack, positive stock, not confirmed → skipped, or its position is wrong (fix in the sorting app).
- **Access:** a coordinator view per hub (edits its own data) and an admin view (Jose, every hub).
- **Feed: on hold (2026-12-16).** Two routes, undecided: the boss's automation of the "Download" tab (our bridge already
  reads it at 23:00) or our own Retool download. Jose prefers not to depend on the boss. The app should take the
  files whoever downloads them. Never append the full catalogue to Download (10M-cell limit in about a week).
- **Full catalogue into the app (Jose's preference):** about 30k rows/day. Keep confirmations (fewer columns) and the SKUs
  with stock that were not confirmed (about 21k/day, few columns); overwrite the rest. Estimate: 95 MB/month in total.
  Every row with today's columns = about 390 MB/month. Proposed: also keep each day's original files compressed in
  Supabase Storage, so dropped columns can be recovered. Exact columns to be mapped later.
- **Storage:** keep it in Supabase (Pro, 8 GB included; whole database 219 MB, +30 MB/month), so other apps can use it.
- **Cold room and freezers** keep their fixed schedule; the ranking is only for the other racks.
- **Unfinished items** stay on the same person's list until confirmed in Retool.
- **PINs:** coordinator (own hub) and admin only. An auxiliar's check-off needs none and counts for nothing; the next
  day's Retool data decides.

Checked the same day:
- `ic_conf_events`: 166,074 rows, 22 sep – 7 dic, all from the "Download" tab through the Apps Script bridge.
- **San Nicolás's sorting is a filtered export:** `latest.json` of Dec 14 has 3,724 rows, nearly all Ambiente; about
  1,150 cold and frozen products are missing. It needs a new upload without the temperature filter.
- **Rack weight test** (weight = priority² ÷ rack SKUs with stock; ambient racks; tier 0 + tier 1; 150 slots): covers
  12% (Zapopan) to 38% (Cumbres) of the priority SKUs. Tier 0 alone: 70–100%. With tier 1 the alert fires everywhere.
- **Shelf life (customer min.), Monterrey:** <=5 days = 223 SKUs: 157 FyV (already daily), 48 Carnes, 18 Abarrotes
  (Bimbo 12, Hygeia 5, Javier Marcos 1). On ambient racks, "tier 0 or <=5" gives the same list as tier 0 alone.
  <=7 days = 219-569 abarrotes per hub; 150 slots cover 12-52%.
- **By supplier (products <=7 days), 150 slots cover:** bread + dairy (Bimbo, Marinela, Hygeia, LALA, Alpura, Danone)
  67-100%; drinks (Arca/FEMSA, GEPP, Penafiel) 46-89%. These sit together on racks, so they rank well. Suggested start: tier 0 +
  bread + dairy (awaiting Jose). Supplier names differ by city: in CDMX/Guadalajara many are "Calii MTY", Arca is FEMSA in CDMX.
- **Correction by Jose (2026-12-16): the Mon/Tue weekly racks are abarrotes only, no dairy.** Dairy goes with Frescos on
  Wed/Thu. The dairy + bread suggestion above is superseded. Retest (abarrotes, room temperature, no dairy; 300 slots =
  2 days x 150; Contry has no Monday):
  - Bread and tortilla suppliers (<=7 days): 13-46 SKUs per hub, 98-100% covered with 139-324 slots. Includes every
    tier 0 and <=5-day abarrote. Condesa's 39 bread SKUs are all in locations with no rule.
  - Bread + all tier 1: 80-356 SKUs, 20-58% covered. All abarrotes <=7 days: 154-462 SKUs, 40-71%.
  - Tier 0 + tier 1 limited to <=7 days: 2-63 SKUs, 95-100% (Zapopan 60%).
  - Suggested (awaiting Jose): bread and tortillas first, then fill the free slots with the best tier 1 racks.
  - 35-65 dairy SKUs per hub sit on normal racks as "Ambiente"; they are not in the cold room visit, only in the monthly one.
- No confirmations have arrived since Dec 7 (checked Dec 15).
- 20 of 504 recognised racks hold more than 100 SKUs with stock (9 in Zapopan), so few need splitting.

## 2026-12-11 — the hubs run on hand-built sheets; app parked until the sorting is done
No code changed. Jose's update:
- **The process is live without the app.** Contry is on its 3rd cycle. Every hub now has its own 4-week plan
  in a "Control estantes <hub>" Google Sheet, and all of them are finishing Semana 1. Links:
  Contry `1aLTToPpD69xxqfcRtv8TuePbDo1MSLpuQo5hb6XpjH8`, Cumbres `1yBN7HMh3ErqICj3JTpoRdm2c2UrKeubOoZ-kE6G1-XM`,
  Guadalupe `1K_XM0DKRo1XMID51TeQC0sU0VhokN8VPANfPWKjdmVU`, San Nicolás `1b1GXRCJ364vrc_oaXlzLxMNpbdo9JhunfvacziJF_U0`,
  Avícola `1yYONJsOAUXljTFM7c1KHM66O1pkQllET1gpITZAmnV4`, Condesa `1AV5AdGK_ZE3OJEOM1qY5uKGzcGoGfHqThwwnroRDDpQ`,
  Zapopan `17OuYHmFMTuDO6FMrtz7oU2nO-HIGsUoJsbIvwQwEuM0` (docs.google.com/spreadsheets/d/<id>).
- **Sorting push:** the hubs are capturing real positions with the sorting app and updating Retool. Target by end
  of December: about 90% of the catalogue, or 100% of the items with stock. Launch is January or later.
- **Roadmap:** v1 = these sheets (done). v2 = regenerate the plans from the cleaned sorting. v3 = a view-only app
  per hub, fed by a daily download of Registro de inventario (to the app or to a Sheet, whichever stores less);
  later read Retool directly. After that: metrics on what confirmations find (deltas and movements, whether they
  shrink over time, and whether that links to app receptions or to weekly/monthly confirmation).

**What each sheet holds** (same 5 tabs everywhere): Desglose (aisle → shelf → level, SKUs and positives, sorting
state), Calendario (one row per unit: role, day, frequency Mensual/Quincenal/Semanal, weeks 1–4), Programa SKUs
(SKUs per role per day), Programa estantes (shelves per role per day), Seguimiento catálogo (per-SKU tracking).
Rules written in the sheets: Frescos and Abarrotes are separate areas even when codes match; each shelf is confirmed
whole; FyV is daily and belongs to Calidad; before 14:00 = día, from 14:00 = tarde. Cold room = "Frescos parte 1 /
parte 2" on Wed/Thu for aux_inv; freezers (B01…) on Friday.

**Differences from the app's seed (read 2026-12-11), to fix before v2:**
- **Lead capacity.** Seed: 240/week (48/day). Sheets: Cumbres, Guadalupe, San Nicolás, Avícola give each lead
  ≈ 340–440 SKUs/week (≈ 100–120/day). Contry ≈ 275–350, Condesa/Zapopan ≈ 160–310 (they also have Aux de recepción,
  ≈ 240–300/week). aux_inv: 920–1,110/week in every sheet vs 700 seeded.
- **Workdays.** The live config already matches the sheets: Contry Tue–Fri, the other six Mon–Fri (migration 0004
  changed Condesa and Zapopan; checked in the database 2026-12-15). Remaining gap: in the sheets the morning lead
  has no Monday in the 5-day hubs; the config gives every role the same days.
- **Sorting quality.** Contry is the worst: 656 SKUs "sin estante", 31 rows "Sorting histórico por actualizar",
  sorting reference from 08/oct. San Nicolás has 0 sin estante. The other sheets use the 18/nov sorting.
  Codes outside the starter rules appear everywhere: CABECERA…, EXHIBIDOR…, F-EXH-…, numeric aisles (10-1-4, 2-4-1),
  CARNES2/8/9/10, NESTLÉ, ARMADO9, BOTE2, A HOLANDA. The sorting clean-up should shrink this; re-read before v2.
- Only Contry's Seguimiento has confirmations (cycle 1, 13 oct–8 nov, 75.4% of 4,929). The other six say "borrador
  sin fecha de inicio" and 0 confirmed, so the sheets aren't where week-1 progress is tracked.

## 2026-11-27 — back button while the PIN dialog is open

Back/swipe already moved between screens (`src/router.ts`, one history entry per screen). Gap fixed:
with the PIN dialog open, back used to render the previous screen behind a dialog still bound to the
old one. Entries now carry an index; while `.c-modal-bg.is-open` exists, popstate undoes the step with
`history.go(delta)`, so the dialog must be answered with Cancelar or its action button. History length
does not change. Tabs, day pickers and open aisles are in-page state with no history entries, so back skips them.

## 2026-11-12 — generator fixes after Jose tried Cumbres (migration 0010)
Jose generated Cumbres. aux_inv had 964 SKUs on Monday, 141 Tuesday, 29 Wednesday and 0 Thursday/Friday. Contry's
draft had the morning lead walking A → E → N → Ñ in one day. The generator had only ever been checked on Contry.
- **Cumbres cold room:** the starter rule made all of aisle A the cold room (964 SKUs), visited weekly on Monday,
  which used aux_inv's whole week. Jose: aisle A holds the **Carnes** cold room and abarrotes/graneles shelves.
  - Location rules can now be limited to a category (`ic_location_rules.category`).
  - Cumbres's `^A$` cold-room rule is limited to Carnes. The rest of A becomes shelves A-0…A-4.
  - The cold room is now 545 SKUs (397 with stock).
- **Tiers semanales (layer 4)** are a per-hub option, `ic_hub_config.weekly_tiers`, **off by default** for every
  hub. Jose had asked for this. When on, they go to aux_inv only, as their own block, never into the leads' runs.
  The weekly close leaves layer 4 alone when it's off. hub-rules §2 is updated.
- **No empty days:** shelves bigger than a day (Cumbres B-4 = 93 SKUs, a lead's day = 48) used to leave a day at 0
  while neighbours took two. `cutSequence` now shifts boundary shelves along until every day with capacity has one.
- **After the fixes** (real data):
  - Cumbres aux_inv, Semana 1: 545 / 127 / 174 / 70 / 78 SKUs.
  - Leads walk one contiguous run each (A-0 → A-4; E-1 → F-2).
  - Contry's leads: A-2 A-4 → A-5 → B-1 B-2 → B-3…B-6.
- **Contry's saved draft (id 2) still has the old weekly-tier shelves** (E-5, N-8, Ñ-2, D-7). Generar borrador →
  Guardar borrador replaces it with the clean plan. Nothing was saved or activated by Claude.
- **Cumbres is still over capacity:** 508 SKUs over the cycle, both leads about 220 over. Also, **A-0 holds 201
  SKUs** on one "shelf" (estante 0 looks like a catch-all in Cumbres's sorting). Cumbres's setup checklist
  (hub-rules §4) is still to do: cold room, capacities, walking order.
- Other MTY hubs (San Nicolás, Guadalupe, Avícola) also use the starter "aisle A = cold room" rule. They may have the
  same mix; check before generating them.

## 2026-11-12 — phase 3: week labels, Seguimiento, weekly close (migration 0009)
- **Week labels** (`src/lib/dayLabel.ts`): every screen names days through this file. `LABEL_MODE = 'semana'` shows
  "Semana 2 · martes" (today: "Hoy · Semana 1 · jueves"). Plan columns say "martes…", and the move dialog says
  "Semana 3 · viernes". Ruta's date box became week chips + day chips. Dates outside the cycle show the real date:
  "vie 6 nov · antes de la Semana 1" (Jose's choice). Data and the database keep real dates.
  **At launch:** set `LABEL_MODE = 'fecha'`. Nothing else changes (Ruta gets its date box back).
- **Matching** (`supabase/functions/_shared/seguimiento.ts`, pure, used by the browser and by ic-admin). A visit =
  one location, one day, one role. Location SKUs come from the **current** sorting (normalize).
  - target = ceil(`done_ratio` × SKUs expected with stock, from the plan), capped at the SKUs on the location now.
  - **Hecha:** the assigned role reached the target by the visit day. Confirmations count from that week's Monday,
    so doing it early counts.
  - **Tarde · hecha:** reached within `late_window_days` **hub workdays** after the visit day.
  - **Hecha por otro rol / por coordinador:** together they reached it and the others did at least as much as the
    assigned role. When the role did most of it, a bit of help still counts as the role's.
  - **Tarde · sin confirmar:** not done, and the data covers the whole late window (up to the latest confirmation
    date, and before today).
  - **Pendiente:** anything else. "sin datos aún" when the data doesn't reach that day. **Late is never judged on a
    day the data doesn't cover.**
- **Reads without e-mails:** `ic_conf_for_plan(hub, from, to)` (anon, security definer, ≤ 70 days). It returns
  `[sku, date, who, HH:MM]` rows and a `who` list of `[role, name]`. The name exists only for coordinators ("extra"),
  built from the login's local part (`daniel.cuellar` → "Daniel Cuellar"); the login never leaves the database.
  Contry, one month: 9,942 rows, 378 KB, 0.15 s.
- **Seguimiento screen** (`src/pages/seguimiento.ts`, data in `src/lib/seguimiento/data.ts`), phone-first:
  - Top: **"Confirmaciones hasta"** (date/time of the latest confirmation, "Desactualizado" after 2 workdays) and why
    data lags (manual Drive upload, then the 23:00 bridge).
  - Teal summary: cycle coverage (distinct SKUs by anyone, coordinators included, vs the current sorting), total
    confirmations, and counts of hechas / tarde / otro rol / pendientes up to today.
  - **Por estante:** every location of the hub grouped by aisle (then cold room, freezers, sin identificar) in
    walking order. Tap an aisle to open it. Each location shows each visit (week + day, role, status, target,
    confirmed) and who confirmed it and when. Filter "Solo pendientes y tarde".
  - **Por día:** week chips + day chips. Each person shows their locations with status and "N de M SKUs confirmados".
  - **Pendientes:** per role, tarde / pendientes / esperando datos / programadas más adelante, plus SKUs never
    confirmed this cycle by location, with product names.
  - **Floor map later:** `groups()` in `data.ts` (aisle → locations in walking order, with visits) is the data a map
    would draw. Nothing else needs to change.
  - With no active plan it follows the saved draft and says "Plan en borrador (sin activar)".
- **Weekly close** (spec 5.2): logic in `supabase/functions/_shared/week_close.ts`, request/mapping in
  `close_admin.ts`, both Vitest-tested. Plan › "Cierre semanal" › "Preparar cierre de la Semana N":
  1. The browser reads the current sorting, Masterview and tiers. It sends the locations (SKU lists) and the layer-4
     candidates ranked with the latest tiers (`rankHighRotation`).
  2. ic-admin (PIN) reads the plan (`ic_close_context`) and the confirmations, computes the close and returns the
     summary and every change. **Nothing is written.**
  3. "Aplicar cierre" (PIN again). ic-admin recomputes and writes only if the result has the same fingerprint as the
     preview; otherwise it asks to prepare again. `ic_week_close_apply` re-checks every lock: active plan only, weeks
     in order, the week is over, and changes only in weeks after both the closed week and the current week, on days
     after today. It logs `week_close` to `ic_plan_log` and writes `ic_week_closes` (summary),
     `ic_unit_week_state` and the sorting snapshot.
  - **Missed** locations → rescheduled ("reprogramada") **for the same role**: the first coming week with room,
    else the role's emptiest coming day (over capacity, listed in the preview). They are not duplicated when the
    location already has a coming visit. Pending "sin identificar" are reported, not rescheduled.
  - **Moved SKUs:** SKUs on a visited location that weren't there at the last snapshot and haven't been confirmed
    since the visit. ≥ `moved_threshold` (20) → "revisita" in the slot with most room. Fewer → "movimientos menores
    ignorados". The first close of a plan has no snapshot, so it only takes one (warning shown).
  - **New** locations → the coming week with most room. **Removed** ones → dropped from coming weeks. New codes
    without a rule aren't scheduled.
  - **Layer 4** of the following week only: its tier_weekly shelves are replaced by the latest ranking, within the
    spare capacity left (aux_inv first, then leads), never jumping a tier while one is incomplete.
- **Migration 0009:** `ic_unit_snapshots` (service role only), origins `revisit` / `rescheduled`,
  `ic_conf_for_plan`, `ic_close_context`, `ic_week_close_apply`. Tested on PGlite (locks, log, snapshot, no e-mails,
  anon can't call the close).
- **Migration history:** another app (Armado CH, `picks.area`) applied `20261112192942_carnes_area` to the shared
  project today. `db push` refused to run until our folder knew that version, so
  `supabase/migrations/20261112192942_carnes_area.sql` is a **comment-only placeholder** (runs `select 1`).
  0009 was pushed with `npx supabase db push --remote --include-all`. Each time another app adds a migration, add
  the same kind of placeholder; never `migration repair` the other app's rows.
- **How it was checked:** real Contry data in the browser (desktop and phone): Seguimiento's three views, Plan with
  week labels, and the close section. Ruta was screenshotted with the draft shown as if active (a local change,
  reverted). The close preview ran through the deployed ic-admin with the real PIN from the shell:
  - inputs 1.2 s, server 0.5 s;
  - correctly refused to apply (draft, Semana 1 not over);
  - would have rescheduled 20 of 32 missed locations, skipped 12 that already come back, and dropped layer 4 for
    Semana 2 (0 shelves, was 4) because rescheduling uses the spare;
  - listed 19 days pushed over capacity.

  That preview is hypothetical: the team hasn't followed this draft, and the data stops on Tuesday.

## 2026-11-11 — phase 2: Plan and Ruta del día (migration 0008)
- **Inputs** (`src/lib/plan/inputs.ts`): hub config, roles, location rules, sorting, Masterview, tiers for the hub's
  city, and stock from the new `ic_sku_stock(hub)` RPC (`[sku, last_qty]` only, no e-mails). Cycle start = Monday of
  today (server clock, `ic_now()`); global anchor 2026-11-09. The generator runs in the browser.
- **Saving** (`ic-admin`, PIN per action, never stored): `save_draft`, `move`, `activate`. Validation and Spanish errors
  live in `supabase/functions/_shared/plan_admin.ts` (tested); each write is one SQL transaction
  (`ic_plan_save_draft` / `ic_plan_move` / `ic_plan_activate`, service role only) and is logged in `ic_plan_log`.
  - A new draft replaces the hub's previous draft (drafts aren't history). Active and closed plans are never touched.
  - Moves: drafts only, one visit at a time, never into or out of a day that has passed. Moved visits are tagged.
  - Activate: the previous active plan becomes `closed` with its rows untouched; one active plan per hub.
  - `ic_slot_units` gained `positive_est` (esperados con stock) and `walk_rank` (walking order, so moved visits still
    sort right). The report jsonb also stores the exception list (`exceptionList`).
- **Plan screen:** Generar borrador (preview, nothing saved) → Guardar borrador → move chips → Activar. Week tabs, role ×
  day grid with load bars (ink when over), overload banner with the suggested fix, report messages, role loads with
  sections, exceptions grouped by type.
- **Ruta del día:** phone-first, read-only. Day arrows + date, role chips, summary (ubicaciones / total SKUs / con
  stock), notes, locations in walking order with tags (tier 0, congeladores grupo A/B, tiers semanales, rotación
  mensual, cuarto frío, incluye ~N sin estante, movida por coordinador) and the extra "sin identificar" block.
- **Bug fixed while testing:** `ic-admin` answered a wrong PIN before reading the uploaded plan, and browsers then hung
  forever. It now reads the body first; the app also gives up after 60 s.
- **How it was checked:** real Contry data in the browser (desktop and phone). The save and a test move ran through
  the deployed function with the real PIN from the shell (the PIN never went into the browser). The Ruta screenshots
  used the saved draft shown as if active in one browser tab, because activating is Jose's decision.

## 2026-11-11 — match by SKU, then name, then barcode (`e1d69df`, migration 0007)
- Jose: barcodes can be wrong, change or be missing; the Calii SKU (3 letters + 3 digits) is always there. The sorting
  export has no SKU column, so `src/generator/match.ts` matches each row in this order:
  1. by SKU, if a row ever carries one;
  2. by exact name, ignoring case, accents and spaces;
  3. by barcode, as a last resort, ignoring leading zeros.
  A name shared by several products is settled by its barcode, or not used.
- Everything inside the plan (location dedupe, DUP_POSITION, sin-estante spread) is now keyed on the SKU, not the barcode.
- **Contry, before and after:**
  - Products not found in Masterview: 155 → 5. The 164 rows that failed the barcode join had lost a leading zero, and all
    of them match by name.
  - 4,491 rows now match by name and 23 only by barcode.
  - DUP_POSITION: 7 → 0. The 7 were Calii barcodes reused on different products (a cookie and a gelato; eggs and a
    cookie), which the old join had merged.
- The load report has a `matching` count. It also says how many products were found only by barcode (a name mismatch to
  fix in sorting or Masterview) and how many weren't found at all.
- **Migration 0007:** `ic_mv_products()` adds the product name as its 7th element. Tested on PGlite and applied live
  (5,483 products, all with a name). `MvProduct.name` is in `src/lib/sources/masterview.ts`.
- The fixture's products carry names, taken from sorting. A 80-row sample matched Masterview exactly in 79 rows.

## 2026-11-11 — Jose's corrections to phase 1 (`0a4ad75`, migration 0006)
- **Cold room:** stays as the halves the location rules give (Contry: Q and W). Never propose splitting it further.
- **Sin estante** (aisle, no estante): no stop of their own.
  - Their count and expected-with-stock load are spread over the aisle's shelves by shelf SKU count (`looseCount`). They
    are confirmed when the aisle is visited.
  - They get an AISLE_ONLY exception with `unitKey: null` and their `aisle`.
  - Only an aisle with no shelves at all keeps one `X (sin estante)` stop. Contry has none.
- **Category** (FyV / Carnes / Abarrotes) comes from Masterview's "Assembly Category" (`mv_products.raw`), not from
  confirmations. All 5,483 products have one.
- **Migration 0006 (plan storage):**
  - Plans: `cycle_weeks` (1–8), `rotation_mode` and the `report` jsonb.
  - Slots: `global_week`, the `extra` block, `notes`, and capacity as numeric(8,2). The unique key is now
    (plan, day, role, extra).
  - Slot units: the kinds shelf / aisle_only / freezer / cold_room / unidentified, plus `layer`, `load`, `sku_count`
    and `loose_count`.
  - The weekly-close tables accept weeks up to 8.
  - New RPC `ic_mv_tiers(city)`, readable by anon.

## 2026-11-11 — phase 1: plan generator (`5572759`)
- `src/generator/` is pure and deterministic: `generate(input) → Plan` (units, slots, exceptions, load report with
  Spanish messages).
- **Layers:**
  1. **Tier 0 route** (weekly): the cold room plus the shelves with the most tier-0 products. Budget = aux_inv weekly
     capacity minus the larger freezer half.
  2. **Freezers:** two halves balanced on kg and pz, A on odd global weeks and B on even.
  3. **Monthly rotation:** `physical` (contiguous sections per role, equal fill; aux_inv last plus Carnes) or
     `tier_order`.
  4. **Weekly tiers:** tier 1, 2, … 5.1, 5.2 shelves with the leftover capacity only.
  - Plus the "Ubicaciones sin identificar" extra block and the load report (overload with the smallest fix and
    "agregar lunes", shorter-cycle hint).
- Tiers come only through `tierSource(hub)`; tier 0 wins over its sales tier. `cycle_weeks` is honored. Day
  capacity = weekly capacity ÷ the role's workdays.
- **Tests:** `tests/generator/*` and `tests/migrations.test.ts` (PGlite). The fixture `tests/fixtures/contry-slice.json`
  is a small real Contry slice with no e-mails.
- **Full Contry run** (physical mode, 4 weeks, after all fixes above):

  | | Result |
  |---|---|
  | Cycle | capacity 5,920, load 5,919 |
  | Tier 0 | 35 of 35 tier-0 SKUs weekly, about 566 SKUs/week |
  | Freezers | about 104 SKUs/week |
  | Rotation | 124 locations |
  | Weekly tiers | 4 shelves, about 27 SKUs/week of leftover, which covers 15% of tier 1 |

  | Role | Load / capacity | Section |
  |---|---|---|
  | aux_inv | 2,800 / 2,800 | V-1 → Z-11 + Carnes |
  | lider_am | 961 / 960 | A-2 → F-4 |
  | lider_pm | 985 / 960 | F-5 → I-8 |
  | aux_rec | 1,172 / 1,200 | J-1 → R-1 |

## 2026-11-10/11 — phase 0: setup, data, Fuentes (`4cc318b` … `2d4141d`, migrations 0001–0005)
- **Where it lives:**

  | | |
  |---|---|
  | Local folder | `~/Desktop/inventario-conf` |
  | GitHub | `joseromero-crypto/programa-inventario` (a different name than the folder) |
  | Netlify | site `programa-inventarios`, live at https://programa-inventarios.joseromero.co. Builds from `main`; config in `netlify.toml` (public URL and publishable key only, so there are no Netlify env vars) |
  | Supabase | `armado-ch`, shared with other apps |

- **0.1 scaffold:** Vite + TS + Vitest, Calii theme (`src/styles/calii-theme.css`, unedited) plus `app.css`.
- **0.2 Supabase:**
  - **0001:** all `ic_` tables, RLS, the 60-day `ic_sku_stock_est` view, cursors, and the RPCs `ic_mv_products`,
    `ic_source_freshness` (anon) and `ic_ingest_conf` (service role).
  - **0002:** seed of 7 hubs, roles, logins and starter location rules.
    - The spec's `^B0?(\d+)$ → B0$1` turns B10 into B010, so it's split into two rules (B1 → B01, B10 → B10).
  - **0003:** "MH <name>" display names, `sort_order`, `in_plan`, and CH Guadalupe last (shown as "Próximamente",
    `in_plan = false`, no rules or logins).
  - **0004:** hub profiles: city, `cycle_weeks`, `rotation_mode`, `walking_order`. Condesa and Zapopan moved to Mon–Fri.
  - **0005:** `mv_product_city.tiers`, applied with Jose's OK.
  - **Masterview access:** `mv_products` is login-only, so the anon app reads it through `ic_mv_products()` only.
  - **Edge Functions:**
    - `sheet-ingest` (secret header, whitelisted source, `?dry=1`, `GET ?cursor=`).
    - `ic-admin` (PIN check only, a stub).
    - Logic lives in `supabase/functions/_shared/`.
- **0.3 Apps Script bridge** ("Calii Sheet Bridge" in Jose's Google account; source of truth is `apps-script/bridge.gs`):
  - **Functions:** `dryRun`, `backfill` (schedules its own continuation runs), `daily` (trigger at 23:00 Monterrey,
    installed), `resync`, `status`.
  - **Backfill:** 96,749 rows, 0 rejected.
  - **Replay check:** Contry Oct 13–Nov 8 = 8,868 rows / 3,715 SKUs, exact.
  - **The file is ASCII-only on purpose:** the clipboard mangled accents once. Headers are matched without accents.
    When updating, Jose pastes the whole file into the Apps Script editor; copy it with
    `LANG=en_US.UTF-8 pbcopy < apps-script/bridge.gs`.
- **0.4 Netlify:** first deploy and the custom domain. HTTPS works; turning on "Force HTTPS" in Netlify is optional.
- **0.5 screens:**
  - **Router:** in-memory (`src/router.ts`). The hub picker shows on every load and the back button works.
  - **Hub home:** Plan, Ruta and Seguimiento say "Próximamente".
  - **Admin › Fuentes** (`src/pages/fuentes.ts`):
    - shared: Masterview import, and Download rows and cells vs 10M (53.2%);
    - per hub: sorting age and version, position quality, "códigos sin regla" with the codes, last confirmation,
      and a 14-day bar strip.
  - `src/lib/time.ts` (Monterrey dates, server clock, `workdaysBetween`) is tested with the device at UTC+8.
- **Decisions Jose made this session:**
  - Personal `@calii.com` logins (coordinators covering vacations or missed days) stay `extra`: they count toward
    coverage and totals, never toward a role's tasks. Only an unmapped `aux.*` login is a problem; there are none today.
  - **Stale ("Desactualizado"):** sorting > 21 calendar days, or confirmations > 2 **workdays** (Mon–Fri; weekends
    ignored). Shown as the theme's black pill, not red.
  - Codes with no location rule go to the temporary "Ubicaciones sin identificar" group (hub-rules §2.4).
  - Work on localhost and batch pushes; each push costs a Netlify build.
- **How to operate:**
  - **Supabase CLI:** the npm devDependency (`npx supabase`), logged in and linked. v3 targets a local stack unless you
    pass `--remote`, and it refuses production changes in agent mode without `--yes`. Do a `--dry-run` first.
  - **Validating SQL:** there's no Docker or psql. Use PGlite (`tests/migrations.test.ts`) before any push.
  - **Secrets:** `INGEST_SECRET` and `IC_ADMIN_PIN` are in `.env.secrets.local` (gitignored, mode 600) and set as
    Supabase secrets. Never print them; copy with `grep … | cut … | pbcopy` if Jose needs one.
  - **Dev server:** port 5180, because 5173 is used by another of Jose's apps.

## To know / open items
- **Migration history: fixed 2026-11-11.** 0007 had been applied outside the CLI (recorded as `20261111212656`).
  Repaired with `migration repair` (timestamp → reverted, `0007` → applied); local and remote now list 0001–0007 and
  `db push --dry-run` is up to date. **Always apply migrations with `npx supabase db push --remote`**, never the
  connector's `apply_migration`, which records a timestamp instead of the file's number.
- **Confirmations arrive with the manual Drive upload** (Jose's boss), then the 23:00 bridge. On 2026-11-12 they
  reached Tue Nov 10, 20:51. Seguimiento shows that date on top and never judges "late" past it.
- **Sheet size:** 53% of the 10M-cell limit from the Download tab alone, growing about 1.5% a day. Talk to Mario about
  trimming before December (spec §6).
- **Códigos sin regla** (2026-11-10):

  | Hub | Without a rule |
  |---|---|
  | Condesa | 59 / 93 (`CAM-2`, `CAM2`, `B-3`, `D2`, `C1`, `CABECERA H`, …) |
  | Zapopan | 25 / 47 (numeric aisles `6`, `9`, `7`, `10`, plus `R1`, `CABECERA`, `BOTE AZUL`) |
  | Guadalupe | 24 / 58 |
  | Avícola | 12 / 42 |
  | Contry | 4 (`|`, `0`, `3`, `G}`) |
  | San Nicolás | 2 |
  | Cumbres | 0 (but a bare `B` counts as a shelf aisle) |

  The coordinators need to say what each code is.
- **Coordinator logins seen as `extra`:** marian@ (Cumbres 675, Guadalupe 1), jesus.zamora@ (Avícola 652),
  daniel.cuellar@ (Contry 379), jesus.gallegos@ (Guadalupe 198), abdiel.gonzalez@ (San Nicolás 145), adan.canseco@
  (Zapopan 101), jose.silva@ (Cumbres 90), victor.ramirez@ (Condesa 53), plus mario@ and jose.romero@ (2 each).
- **30,184 confirmation rows have no barcode** in the sheet. Harmless: rows key on `sku`.
- **Public PIN files:** `recibo/config/admin_pin.txt` and `solcitudesarmado/coordinator_pin.txt` sit in public buckets
  (other apps, phase 0 doc). Worth moving later.
- **Tier-0 products missing from Contry's sorting:** 126 of 183 are FyV (out of the plan). 21 are Calii Fresh items filed
  as Carnes with no position; they're covered only if they sit in the cold room.
- **Contry aisle Z** has 48 of 52 SKUs frozen, so it may be a freezer. Jose is checking with the coordinator. If it is,
  add a location rule; no code change.
- **Name mismatches:** 23 Contry products match only by barcode (their names differ) and 5 aren't in Masterview at all.
  The list can be pulled from the generator's output.
- **Capacity is tight:** there's almost no room for weekly tiers. Options: raise the leads' capacity (240 → 300), or run
  tier 1 every 2 weeks.
- **Carnes** can push aux_inv slightly over; this shows in the report.
- **Open decisions** (spec §9): `done_ratio` (80% of the SKUs expected with stock?), `col6`, and sheet ownership and
  trimming before December (with Mario).
- **Weekly close:** built in phase 3 (Plan › Cierre semanal, by hand with the PIN). See the phase 3 entry.

## Found in phase 2 (for later)
- **Cold room halves are bigger than a day.** Contry's Cuarto frío Q is ~309 SKUs (269 with stock) and sits alone on
  aux_inv's Tuesday (capacity 175/day), so every Tuesday shows over. The weekly total fits; only the day is heavy. Options:
  raise aux_inv's Tuesday, or let the generator balance the tier-0 route across days by load. Halves stay as they are.
- **Mid-week generation:** the cycle starts on the current Monday, so a draft made on Wednesday has Mon–Tue already past.
  The "sin identificar" block lands on week 1's first day (Tue Nov 10 for Contry), which is already gone. Consider
  starting a draft made after Monday on the next Monday, or placing the extra block on the first day still to come.
- **123 frozen SKUs without a freezer** in Contry (note on aux_inv's freezer day). Probably aisle Z; see the open item.
- **Exceptions:** Contry has 784 (579 solo pasillo, 123 congelado sin congelador, 76 sin posición, 4 código sin regla,
  2 no están en Masterview). The panel lists them; nothing is written to `ic_exceptions` yet (weekly close).
- **Leads are 1–25 SKUs over** for the cycle (961/960, 985/960). Shown on the role bars; no banner because the cycle
  as a whole fits.
- The date picker shows the browser's date format (e.g. 11/11/2026 on an English phone).

## Found in phase 3 (for later)
- **Contry is at capacity, so rescheduling overloads.** A week of misses lands on days already full. The preview
  lists them, and the leads would need more capacity or a shorter list. Layer 4 also goes to 0 whenever
  rescheduling uses the spare. Raising the leads' capacity (240 → 300) is still the main lever.
- **Rescheduled shelves scatter** over the role's coming weeks (most room first). If coordinators prefer "all next
  week", change `soonest` in `week_close.ts`.
- **"Earlier in the week counts":** the leads did G-1…G-3 on Tuesday, and the draft has them Thursday/Friday. They
  show as Hecha. That's intended (the shelf got done), but Seguimiento can't tell "did it early" from "did it on
  another plan".
- **Membership uses the current sorting:** if a shelf's SKUs change mid-week, its target and counts move with it.
  The close's snapshot fixes this for moved SKUs only.
- **Exceptions** (`ic_exceptions`) are still not written; the close doesn't refresh them yet (spec 5.2.4).
- **Reprogramar pendientes** by hand (spec 5.3) isn't a separate button; the weekly close does it.
- **Deltas by cycle** (spec 7.4) aren't shown yet; `ic_conf_events` has `delta` / `delta_money`.
- **aux_cal** confirmations (2,834 in Contry since Oct 13) count toward coverage and as "otro rol", never as a task.
- **Sin estante SKUs** count toward coverage and never-confirmed lists. They don't count toward a shelf's done
  ratio (they have no shelf).
- **Automatic close:** spec says it runs after the last workday. Today it's by hand from Plan (PIN). A scheduled run
  would need the sorting and tiers on the server (they're read in the browser now).

## Next: phase 4 (suggested)
- **Activate Contry's plan** (Jose, Plan › Activar). The draft starts on Nov 9, so Semana 1 is already half gone.
  Consider generating a fresh draft that starts Mon Nov 16 first (see "Mid-week generation" in phase 2 findings).
- **Configuración hub:** roles, capacities, workdays, logins, location rules with live preview, walking order, and the
  thresholds `moved_threshold`, `done_ratio`, `late_window_days`.
- From phase 3: exceptions refresh at the close, deltas by cycle, a "reprogramar pendientes" button, an automatic
  close.
- **At launch:** `LABEL_MODE = 'fecha'` in `src/lib/dayLabel.ts`.

## Phase 3 brief (done; kept for reference)
- Seguimiento per location: done / late / pending / done by another role, from `ic_conf_events` vs the active plan.
  Jose asked for two views (2026-11-11):
  - **By shelf:** every shelf of the hub, grouped by aisle (tap an aisle to open its shelves). Each shelf shows when
    it is scheduled, who is assigned, its status, and who actually confirmed it and when. v1 is an interactive list;
    a floor map of the hub would be the ideal later version.
  - **By day:** that day's shelves per person, each marked done or pending as confirmations arrive.
  - Freshness: at least daily (bridge trigger at 23:00 today). Show the data's age on screen. Hourly is an option.
- Found 2026-11-11: no confirmation events after Nov 6 (local) for any hub. Cause (Jose): hubs did confirm, but the
  sheet is filled by a manual upload to Drive by Jose's boss, which hadn't been done yet. So Seguimiento is only as
  fresh as that upload, not the 23:00 bridge. The screen must show the date of the latest confirmation it has, and
  "late" must not be judged on days the data doesn't cover yet.
- Weekly close (spec 5.2): revisits, new/removed locations, layer 4 refresh, past and current weeks locked.
- Configuración hub (roles, capacities, rules with live preview, walking order).

## Phase 2 brief (done; kept for reference)
Prompt Jose will run in a new task:

- **Loading inputs:** config, roles and location rules; sorting, Masterview and tiers. Stock estimates need a new
  security-definer RPC (`ic_sku_stock_est` is service-role only) returning [sku, last_qty] per hub, with no e-mails.
- **Saving:** draft, move and activate through `ic-admin` (`x-admin-pin`, logic in `_shared`, Vitest-tested), logged
  to `ic_plan_log`.
- **Plan screen:**
  - "Generar borrador", then a week × role × day grid.
  - Load bars, the overload banner, report messages and an exceptions panel.
  - Moves in the draft, then "Activar".
- **Ruta del día:** read-only, role + date, locations in walking order with "total SKUs / esperados con stock" and tags.
  Phone-first.
- **Out of scope:** Seguimiento, the weekly close and Configuración hub.
- **Rules:** schema changes in 0008+, PGlite first, `ic_` only. Commit locally and never push.
