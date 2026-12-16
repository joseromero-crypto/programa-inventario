# Inventario Conf: spec for the full app (2026-12-16)

Agreed with Jose on Dec 11–16. Builds on what exists (`inventarioConf-v1-plan.md`, `inventarioConf-hub-rules.md`); where they
differ, **this file wins**. Goal: ready to go live when the hubs' sorting is ready (end of December, launch January or later).
Items marked **(default)** were chosen by Claude, not by Jose; they can change without redoing the rest.

## 1. Who uses it
| Who | Access | Can do |
|---|---|---|
| Admin (Jose) | admin PIN | everything, every hub; global priorities |
| Coordinator | one PIN per hub | edit their own hub: capacities, days, priority overrides, plan moves |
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
- `weekly_tiers` (old layer 4) stays off. Priority 3 below replaces it, on aux_inv's priority days only.
- Absences don't change the plan. Future: mark someone inactive and spread their racks.

## 3. Priorities
Start from the products that **must** be confirmed; their racks decide the days.

| Priority | Products (Abarrotes, room temperature, no dairy, with stock) | Rule |
|---|---|---|
| **1** | tier 0, or customer min shelf life ≤ 5 days | every week, first priority day. Must fit |
| **2** | other products of the bread and tortilla suppliers with ≤ 7 days | after priority 1, same day if it fits, else the next one |
| **3** | tier 1 | only fills the slots left |

- Editable filters per priority: tier, supplier, min shelf life. Global, with an override per hub.
- **Rack weight = priority products² ÷ products with stock on the rack.** Order: racks with any priority 1, then 2, then 3, by
  weight inside each. Fill the day's slots; skip a rack that doesn't fit and try the next. Allow 5% over.
- A rack is confirmed **whole**, so all its products with stock use slots. If one must be split: same person, different days.
  Keep an aisle with one person when possible.
- **Alert "SKUs con prioridad muy separados":** when priority 1 doesn't fit in the hub's first priority day, or a big rack enters
  for a few products. Suggests at most 10 moves: which products to take to which priority rack, swapping with non-priority
  products of the same temperature and category. The coordinator decides (the app doesn't know sizes).
- **Temperature:** "Ambiente" and "24" are room temperature. Only values below 15 °C are cold. (A test that treated "24" as
  cold missed the fresh bread.)
- **Suppliers by city:** Saltillo, CDMX and Guadalajara list most products as "Calii MTY". Then use Monterrey's supplier for the
  same SKU (resolves about 99%). Arca Continental is FEMSA in CDMX.
- Starting suppliers for priority 2: Bimbo, Marinela, Hygeia, Javier Marcos, Mission Foods, Tortiregias, Los Reyes, Guerreros del
  maíz, Sara, María La Altanera. **Jose to review the list.**
- `mv_product_city` is login-only: read supplier and shelf life through a new security-definer RPC. Never alter `mv_*`.

### Test with real data (stock known to ~Dec 4; 150 slots per day is an assumption)
| Hub | P1 products | Slots P1 needs | P1 + P2 products | One day (150) covers | Two days (300) cover |
|---|---|---|---|---|---|
| Contry | 29 | 188 | 66 | 26 of 29 P1, 30 of 37 P2 | (has one day) |
| Cumbres | 22 | 217 | 53 | 15 of 22 P1 | all |
| Guadalupe | 20 | 141 | 47 | all P1 | all |
| San Nicolás | 2 * | 18 | 22 * | all | all |
| Avícola | 20 | 94 | 45 | all P1, 24 of 25 P2 | all |
| Condesa | 0 * | – | 0 * | – | – |
| Zapopan | 28 | 182 | 62 | 26 of 28 P1 | all P1, 27 of 34 P2 |

\* Not real yet. San Nicolás: 22 P1 and 12 P2 products sit in aisle A, which the app takes as cold room. Condesa: 27 P1 and 26 P2
products are in codes without a rule (C2, D1…). See section 8.
- Contry: the 3 missing are Submarinos on G-10 (123 products). Moved to a bread rack, P1 drops to about 65 slots.
- Cumbres: 7 P1 products on A-0 (147). Zapopan: 2 tortillas on H-4 (109).

## 4. Capacity
- Manual: person × weekday × SKUs. Counts products **with stock**, not the whole catalogue **(default)**.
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
Admin shows the database size. Exact columns get mapped with a real file before building this part.

## 6. Screens (Spanish, Calii theme, hub picker on every load)
1. **Guía de estructura:** hub → aisle → rack → level → products. Totals at each step: products, with stock, priority 1/2/3, without
   position. Later: 2D map, then 3D (needs each hub's layout, which nobody has yet).
2. **Mi día** (phone first): pick hub, person and day. Racks in walking order, each with its number of products and a check mark.
   Below, **Pendientes**: products of their earlier racks with stock and still not confirmed, with rack, level and
   quantity. They stay on that person's list **until Retool shows them confirmed**. Each one means it was skipped or its position is
   wrong (fix it in the sorting app). If the latest data isn't from yesterday, say so and don't mark anything as missing.
3. **Plan:** per hub, week and person. 4 weeks that cover everything at least once. Exists; add the priority layer and its alert.
4. **Desempeño:** per person and hub: planned vs confirmed, late, pending, confirmed per day vs capacity. Exists in part as Seguimiento.
   Later: trend of deltas and their link to receptions and to weekly vs monthly confirmation.
5. **Configuración:** capacities and days with the recommendation, priorities, priority days, location rules, PINs (admin).
6. **Admin:** freshness of sorting, Masterview and daily data per hub, file upload, database size.

## 7. Build order
1. **Priorities, capacity and access.** Migration, RPC, pure generator layer, alert, Configuración, hub PINs, Plan. No new data needed.
2. **Guía de estructura and Mi día** with check marks. Pendientes uses the last confirmed quantity until phase 3.
3. **Daily files.** Needs one real file from Jose first.
4. **Desempeño** and recommended capacity.

Done means, for phase 1: section 3's table is reproduced by a test script with the same inputs; the generator stays pure and
deterministic; every non-FyV product is in a scheduled rack or an exception; a coordinator PIN can't write to another hub; all
tests pass.

## 8. To fix before launch
- [ ] **San Nicolás:** re-upload the sorting without the temperature filter (about 1,150 products missing).
- [ ] **San Nicolás, aisle A:** which racks are bread and which are the cold room. Same check in Guadalupe and Avícola.
- [ ] **Condesa:** what C2, D1 and CAM2 are (49 codes without a rule).
- [ ] Jose: review the bread and tortilla suppliers; real capacities per person and day.
- [ ] Regenerate every plan when the sorting is clean.
