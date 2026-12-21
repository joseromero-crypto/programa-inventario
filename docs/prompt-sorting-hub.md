# Prompt for the Sorting Hub project

Paste it in a session opened in `~/Desktop/sorting-hub`. Its first step is agreeing with Jose how it works; nothing is decided there yet.

---

I want Sorting Hub to show the products people couldn't find on their rack. Let's agree how it works before you write code.

**Where they come from.** In inventario-conf (separate app, same Supabase project `armado-ch`), a person confirming inventory taps "No está ahí" on a product Retool says
has stock but isn't on its rack. Administración › Productos a revisar lists them per hub until someone taps "Resuelto" or Retool shows the product confirmed later.

**A flag doesn't say what is wrong.** It can be:
1. a wrong position: the product is somewhere else and the sorting has to change, or
2. false inventory in Retool: there is none, and the sorting is fine.
So don't call it a position error, and don't change or suggest a position from a flag alone.

**How to read them** (anon key, read only):
`sb.rpc('ic_flag_list', { p_hub: 'mh-cumbres' })` → array, last 90 days, newest first:
`{ id, hub_slug, sku, name, rack, place, qty, role, due_day, created_at, open }`
- Show only `open: true`. `rack` can include a level ("D-5 nivel 4"); `place` is the level or the position in the cold room; `qty` is what Retool said there was.
- Match with the sorting by SKU, then by name. A barcode is the last resort.
- Anon can't write: `ic_flag_add`, `ic_flag_undo` and `ic_flag_solve` are closed. Never alter `ic_` tables or functions from this repo.
- Offline or if the RPC fails, the app has to work as it does today.

**To discuss with me first (give me your recommendation for each):**
1. Where it shows: a list per hub at the top, a notice when the product is scanned, or both.
2. What the person can answer: "found it at…" (uses the existing suggested position flow), "it isn't anywhere" (false inventory), or nothing, only look.
3. Whether that answer closes the flag. Closing it needs a new write path in inventario-conf, so it would be a second step there.
4. Who fixes false inventory in Retool, and how they find out.
5. How it lives next to "Posiciones sugeridas" and the wrong-barcode reports, so there aren't three lists for the same thing.

Read `CLAUDE.md` first. Keep its rules: single `index.html`, no PIN, Calii theme, commit locally and never push.
