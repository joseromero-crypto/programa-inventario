// The rule of the plan (Jose, 2026-12-18): complete the catalogue. Capacities are a guide. This counts
// the products the cycle really visits, from the finished slots, and says why the others have no day.
import { normalizeName } from './match';
import type { Normalized } from './normalize';
import type { CatalogueReport, MissingCode, Sku, Slot } from './types';

/** A product's identity in the plan: its Calii SKU, or its name (or barcode) when Masterview doesn't have it. */
export const idOf = (k: Sku) => k.sku ?? `?${normalizeName(k.name) || k.barcode}`;

export function catalogueReport(norm: Pick<Normalized, 'units' | 'unplaced'>, slots: Slot[]): CatalogueReport {
  const visited = new Set(slots.flatMap((s) => s.items.map((i) => i.unitKey)));
  const visitedAisles = new Set(norm.units.filter((u) => u.kind === 'shelf' && visited.has(u.key)).map((u) => u.aisle));
  const all = new Set<string>();
  const done = new Set<string>();
  const why = new Map<string, { code: MissingCode; positive: number }>();
  const add = (k: Sku, ok: boolean, code: MissingCode) => {
    const id = idOf(k);
    all.add(id);
    if (ok) done.add(id);
    else if (!why.has(id)) why.set(id, { code, positive: k.positive });
  };
  // A location without a visit can only happen when nobody has a workday for it.
  for (const u of norm.units) for (const k of u.skus) add(k, visited.has(u.key), 'NO_VISIT');
  // Sin estante: confirmed with the aisle's racks.
  for (const x of norm.unplaced) add(x.sku, x.aisle !== null && visitedAisles.has(x.aisle), x.code);

  const missing = new Map<MissingCode, number>();
  let missingWithStock = 0;
  for (const [id, m] of why) {
    if (done.has(id)) continue;
    missing.set(m.code, (missing.get(m.code) ?? 0) + 1);
    if (m.positive > 0) missingWithStock++;
  }
  return {
    total: all.size,
    scheduled: done.size,
    missing: [...missing].map(([code, skus]) => ({ code, skus })).sort((a, b) => b.skus - a.skus || (a.code < b.code ? -1 : 1)),
    missingWithStock,
  };
}
