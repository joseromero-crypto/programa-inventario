# Inventario Conf: spec for the full app (2026-12-16)

Agreed with Jose on Dec 11–16. Builds on what exists (`inventarioConf-v1-plan.md`, `inventarioConf-hub-rules.md`); where they
differ, **this file wins**. Goal: ready to go live when the hubs' sorting is ready (end of December, launch January or later).
Items marked **(default)** were chosen by Claude, not by Jose; they can change without redoing the rest.

## 1. Who uses it
| Who | Access | Can do |
|---|---|---|
| Admin (Jose) | admin PIN | everything, every hub; each hub's priority list |
| Coordinator | one PIN per hub | see everything of their own hub, behind the Coordinador button; edit its capacities, days, plan moves |
| Auxiliar | no PIN | see their racks and mark them as done (personal tracking only) |

PINs are stored hashed and checked only in Edge Functions. **What counts as confirmed is always Retool's data**, read the next day.
The check mark never changes coverage, performance or the plan.

## 2. Weekly plan
| Days | aux_inv works on |
|---|---|
| Mon/Tue (Contry: Tue only) | **Priority racks**, abarrotes at room temperature. No dairy |
| Wed/Thu | Frescos: cold room in two halves, never more. Dairy goes here |
| Fri | Freezers, half each week |

- Priority days are a hub setting. Everything else is covered once per 4-week cycle by the monthly rotation (leads, aux_rec
  and aux_inv's free slots). A rack in the weekly priority is not repeated in the monthly rotation.
- FyV is daily and belongs to Calidad; it never counts as priority here.
- `weekly_tiers` (old layer 4) stays off. Level 2 rules below replace it, on aux_inv's priority days only.
- Absences don't change the plan. Future: mark someone inactive and spread their racks.

## 3. Priorities: a list the admin builds
**Nothing is hard-coded.** For each hub, the admin picks what must be confirmed every week and the app turns it into racks.

### The screen (admin view, one list per hub)
- **Selectors:** tiers, customer min shelf life (≤ N days), suppliers, racks, individual SKUs (search by name or SKU).
- **The list forms live** as they select, in two tabs, always with totals:
  - **SKUs:** product, supplier, tier, min days, rack, stock, and which selection brought it in.
  - **Estantes:** rack, priority products / products with stock, weight, and the day it lands on (lunes, martes or "una vez por ciclo").
- A bar shows slots used against aux_inv's capacity on the hub's priority days.
- **How selections combine (default):** a *rule* is a set of filters that must all match (supplier Bimbo **and** ≤ 7 days). A product enters
  if any rule matches. SKUs and racks picked by hand always enter. Any SKU or rack can be excluded by hand.
- Each rule has a level: **1 = siempre**, **2 = si cabe**. Needed because Contry only has Tuesday.
- "Copiar a otros hubs" copies the rules; hand-picked racks are not copied, since codes differ by hub **(default)**.
- Saved as data (`ic_` tables), through `ic-admin` with the admin PIN. Saving doesn't touch an active plan: it applies to the next draft.
- Coordinators see their hub's list but don't edit it.

### Starting rules (data, editable)
| Level | Rule |
|---|---|
| 1 | tier 0 |
| 1 | min shelf life ≤ 5 days |
| 1 | bread and tortilla suppliers **and** ≤ 7 days: Bimbo, Marinela, Hygeia, Javier Marcos, Mission Foods, Tortiregias, Los Reyes, Guerreros del maíz, Sara, María La Altanera |
| 2 | tier 1 |

### From products to racks
- Only Abarrotes at room temperature use the Mon/Tue slots. If a selection brings in cold, dairy or frozen products, the list shows them
  as "se confirma mié/jue" or "se confirma viernes" and they use no slots. FyV never enters.
- **Rack weight = priority products² ÷ products with stock on the rack.** Racks picked by hand go first, then racks with any level 1, then
  level 2, by weight inside each. Skip a rack that doesn't fit and try the next. Allow 5% over.
- A rack is confirmed **whole**, so all its products with stock use slots. If one must be split: same person, different days.
  Keep an aisle with one person when possible.
- **Alert "SKUs con prioridad muy separados":** when level 1 doesn't fit in the hub's priority days, or a big rack enters for a few
  products. Suggests at most 10 moves: which products to take to which priority rack, swapping with non-priority products of the same
  temperature and category. The coordinator decides (the app doesn't know sizes).
- **Temperature:** "Ambiente" and "24" are room temperature. Only values below 15 °C are cold.
- **Suppliers by city:** Saltillo, CDMX and Guadalajara list most products as "Calii MTY". Then use Monterrey's supplier for the
  same SKU (resolves about 99%). Arca Continental is FEMSA in CDMX.
- `mv_product_city` is login-only: read supplier and shelf life through a new security-definer RPC. Never alter `mv_*`.

### Cold room or shelf: the product's category decides
Aisle A can hold both the cold room and abarrotes shelves. Jose (2026-12-16): the category tells them apart, in every hub.
- **Rule:** assembly category Carnes and not frozen = cold room, **whatever its aisle code**. Abarrotes in the same aisle = normal shelves.
  Masterview's Carnes includes dairy and deli; all of them are 1 °C. On aisle A, every abarrote is at room temperature.
- "Whatever its aisle code" was confirmed by Jose, because in the sorting of Dec 16 the cold products are not always on A:

| Hub | Where its 1 °C Carnes products are (products) |
|---|---|
| Contry | **A 436**, Q 62, W 22, B 20. The current rule says Q and W, so most of the cold room is planned as shelves |
| Cumbres | A 552 |
| Guadalupe | A 369, A01 46, "1" 21 |
| San Nicolás | **"2" 506** |
| Avícola | **LACTEOS 310**, A01 62, A06 34, A02 28 |
| Condesa | **CAM-2 223, CAM2 214** , V 25 |
| Zapopan | **B 436**, A 18 |

- The cold room is still visited in two halves, never more: "Frescos parte 1" on Wednesday and "parte 2" on Thursday, as in the sheets. Each
  counts as half the load. The app doesn't divide it by rack, because positions inside the cold room aren't reliable **(default)**.
- **Special codes** (C2, D1, CABECERA H… probably headers) are **aisles like any other** (Jose, 2026-12-16): position C2-2-1 = aisle C2, rack 2,
  level 1, so its racks are C2-1 and C2-2. They get scheduled and can be priority without needing a rule. Configuración lists them so the
  admin can change their type (shelf, cold room, freezer, ignore). Never merge similar codes (CAM-2 / CAM2) automatically.

### Test with real data (sorting of Dec 16; 150 slots per day is an assumption)
Starting rules above, abarrotes in aisle A counted as shelves.

| Hub | Level 1 products | One day covers | Two days cover |
|---|---|---|---|
| Contry | 66 | 56 | (has one day) |
| Cumbres | 53 | 40 | 53 |
| Guadalupe | 55 | 34 | 55 |
| San Nicolás | 56 | 54 | 56 |
| Avícola | 45 | 44 | 45 |
| Condesa | 53, all in C2 and D1 | not measured | not measured |
| Zapopan | 62 | 47 | 55 |

The test still ranked tier 0 and ≤ 5 days ahead of the rest of the bread. With a single level 1 the order can change a little.
- Contry: G-10 (123 products) holds 8 level 1 products. Zapopan: 2 tortillas on H-4 (109).

## 4. Capacity
- **Completing the catalogue is the rule; capacity is a guide** (Jose, 2026-12-18). Every rack gets a day in the cycle even when a person's
  day goes over. Capacity only shares the work out and decides how many racks repeat **every week** as priority. Plan shows how
  many products have a day, and why any don't, instead of an overload warning. 0 on a day still means the person doesn't confirm that day.
- Typed in the app: person × weekday × SKUs, per hub. No fixed numbers. Counts products **with stock**, not the whole catalogue **(default)**.
- Next to it, a recommendation from real performance: the median of confirmed SKUs per worked day, last 4 weeks **(default)**.
- The seed is out of date: see HANDOFF 2026-12-11 (leads, aux_inv 920–1,110 a week, morning lead without Monday).

## 5. Daily data
- The app receives **7 files, one per hub** (Registro de inventario, whole catalogue), whoever downloads them. Two ways in: an
  upload screen (admin PIN) and the same Edge Function for an automatic task (secret). How they get downloaded is **on hold**;
  the Sheet bridge keeps running meanwhile. Same row by both routes = stored once (`src_key`).
- Match columns by header name. Reject a file with missing columns or an unknown hub, with a clear message. Uploading the same day
  again replaces that day's stock.

| What | Keep | Size |
|---|---|---|
| Confirmations (as today, fewer columns) | always | ≤ 30 MB a month |
| Products with stock **not** confirmed: hub, SKU, date, quantity | 90 days **(default)** | ≈ 65 MB a month, stays near 200 MB |
| Current stock: one row per hub + SKU | overwritten daily | a few MB |
| Original files, compressed | private Storage bucket (they hold e-mails) | outside the database |

The database is shared (219 MB on Dec 15, 8 GB included). With this, the app adds about 360 MB a year plus the fixed 200 MB.
Admin shows the database size.

### The real file (Cumbres, Dec 15: 4,889 rows, 46 columns, 1.4 MB, 0.2 MB compressed)
534 confirmed, 3,720 with stock, 3,291 with stock and not confirmed. This matches the size estimate above.
- **The file doesn't say which hub it is.** The uploader picks the hub and the app checks it against the logins in "Registrado por"
  (`aux.inventario.cu` = Cumbres; `ic_logins` has them all). Mismatch = rejected. No known login in the file = ask to confirm.
- **There is no date column either.** The upload screen proposes the download date minus one day (from the file name when it has it, else
  today), and the uploader can change it: a file downloaded on Monday can be Friday's. The app then checks it against the dates in
  "Actualización confirmación" and doesn't accept the file if they differ. With no confirmations in the file, the uploader confirms the date.
- Confirmed = "Registrado por" not empty. A confirmed 0 is a real confirmation.

| Keep | Columns |
|---|---|
| Confirmation | sku, Código de barras, Registrado por, Actualización confirmación, Nro. de unidades [MANUAL], Final [AUTO], Inv. disponible app, Delta (MANUAL - AUTO), Tiers, Kg / Pz, Notas |
| With stock, not confirmed | sku, Final [AUTO] |
| Current stock | sku, Final [AUTO], Posición armado, Recepción, Merma, Pedidos (total) |

- Not in the file, unlike the Sheet: hub, Turno (calculated from the time), Delta $ and supplier name (Masterview has it).
- "Posición armado" is filled for 4,857 of 4,889 products: useful to check that Retool matches the sorting.

## 6. Screens (Spanish, Calii theme, hub picker on every load)

**Changed 2026-12-22 (Jose), wins over the list below:**
- A hub opens on **Mi día**: person only, always today. Another day is the coordinator's to look at, in Plan.
- Everything else of the hub is behind the **Coordinador** button (hub PIN or admin PIN), locked again on going back to Mi día.
- **Cumplimiento** is the first thing in Coordinador and in Administración (every hub): per hub and person, **Asignado** (done of what was
  assigned so far, should be 100%) and **Progreso** (done of the whole period), in % and count of products. One filter, the same as Desempeño: cycle, week
  (default, the current one) or a day, which shows only Asignado (changed 2026-12-23). Completion goes before deltas.
- **Histórico** (Administración): each hub's Asignado %, products confirmed and deltas, cycle over cycle or week over week, from results saved
  every morning (`ic_history`), so later sorting changes don't rewrite them. An unfinished period is compared with the same days of the one before.
1. **Guía de estructura:** hub → aisle → rack → level → products. Totals at each step: products, with stock, level 1 and 2, without
   position. Later: 2D map, then 3D (needs each hub's layout, which nobody has yet).
2. **Mi día** (phone first): pick hub, person and day. Racks in walking order, each with its number of products and a check mark.
   Below, **Pendientes**: products of their earlier racks with stock and still not confirmed, with rack, level and
   quantity. They stay on that person's list **until Retool shows them confirmed**. Each one means it was skipped or its position is
   wrong (fix it in the sorting app). If the latest data isn't from yesterday, say so and don't mark anything as missing.
3. **Plan:** per hub, week and person. 4 weeks that cover everything at least once. Exists; add the priority layer and its alert.
4. **Desempeño:** per person and hub: planned vs confirmed, late, pending, confirmed per day vs capacity. Exists in part as Seguimiento.
   Later: trend of deltas and their link to receptions and to weekly vs monthly confirmation.
5. **Configuración:** capacities and days with the recommendation, priority days, location rules and codes without a rule, PINs (admin).
6. **Admin:** the **priority list builder** per hub (section 3), freshness of sorting, Masterview and daily data per hub, file upload, database size.

## 7. Build order
1. **Priorities, capacity and access.** Cold room by category, migration, RPC, pure generator layer, priority list builder, alert,
   Configuración, hub PINs, Plan. No new data needed.
2. **Guía de estructura and Mi día** with check marks. Pendientes uses the last confirmed quantity until phase 3.
3. **Daily files.** Columns are mapped in section 5.
4. **Desempeño** and recommended capacity.

Done means, for phase 1: with the starting rules and 150 slots, coverage is close to section 3's table; changing a selector updates both
tabs without reloading; no tier, supplier or day limit is written in the code; the generator stays pure and
deterministic; every non-FyV product is in a scheduled rack or an exception; a coordinator PIN can't write to another hub; all
tests pass.

## 8. To fix before launch
- [x] San Nicolás's sorting: re-uploaded complete (4,889 rows on Dec 16).
- [x] Aisle A: category decides, in every hub.
- [x] Cold room aisles in section 3, including A in Contry: confirmed by Jose (2026-12-16).
- [ ] Special codes (C2, D1…): the hubs are still perfecting the sorting; give each a type in Configuración.
- [ ] Type each hub's capacities in the app.
- [ ] Regenerate every plan when the sorting is clean.
