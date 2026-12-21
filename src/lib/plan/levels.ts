// The current locations as an imported program names them. Two things the generator never does:
// Frozen products on codes with no freezer type (CARNES2, A CO-22): the sheet visits them by name.
// Racks split by level. Only the programs imported from the hubs' sheets have them ("E5-2" = aisle E,
// rack 5, level 2); the generator keeps racks whole. A level is a location of its own, with only the
// products the sorting puts on it, so confirming one level never marks another as done. Pure, tested.
import { finishUnit } from '../../generator/normalize';
import type { Normalized } from '../../generator/normalize';
import type { SizingBasis, Unit } from '../../generator/types';

export const levelKey = (rack: string, level: string) => `${rack} nivel ${level}`;
const LEVEL = /^(.+) nivel (\S+)$/;
/** Products of a split rack that no visit covers: without a level, or on one the program doesn't have. */
export const restKey = (rack: string) => `${rack} (sin nivel asignado)`;

/** '2', '2.0' and '02' are the same level. */
export const levelOf = (raw: string | undefined) => {
  const s = String(raw ?? '').trim();
  return s !== '' && Number.isFinite(Number(s)) ? String(Number(s)) : s;
};

/** 'A 1-2' and 'A1-2' name the same place. */
export const squash = (s: string) => s.replace(/[\s-]/g, '').toUpperCase();
/** A product sits at the place a sheet calls `label`: its whole code, or its code and rack. */
export const sitsAt = (k: Unit['skus'][number], label: string) => k.pos !== undefined && [k.pos.aisle, k.pos.aisle + levelOf(k.pos.estante)].some((x) => squash(x) === squash(label));

/** Every location of the sorting, under the names this plan uses. */
export function planLocations(norm: Pick<Normalized, 'units' | 'unplaced'>, planned: Iterable<string>, basis: SizingBasis): Unit[] {
  const keys = [...new Set(planned)];
  const units = splitLevels(norm.units, keys, basis);
  const known = new Set(units.map((u) => u.key));
  const frozen = norm.unplaced.filter((x) => x.code === 'FROZEN_NO_FREEZER').map((x) => x.sku);
  const extra = keys.filter((k) => !known.has(k)).flatMap((key) => {
    const skus = frozen.filter((k) => sitsAt(k, key));
    return skus.length ? [finishUnit({ key, kind: 'freezer', aisle: key, estante: '', skus }, basis)] : [];
  });
  return extra.length ? [...units, ...extra] : units;
}

/** The racks the plan splits, divided by level. */
function splitLevels(units: Unit[], planned: Iterable<string>, basis: SizingBasis): Unit[] {
  const keys = new Set(planned);
  const levels = new Map<string, Set<string>>();
  for (const k of keys) {
    const m = LEVEL.exec(k);
    if (m) (levels.get(m[1]!) ?? levels.set(m[1]!, new Set()).get(m[1]!)!).add(m[2]!);
  }
  if (levels.size === 0) return units;
  return units.flatMap((u) => {
    const split = levels.get(u.key);
    if (!split || u.kind !== 'shelf') return [u];
    const loosePositive = u.positiveEst - u.skus.reduce((t, k) => t + k.positive, 0);
    const part = (key: string, skus: Unit['skus']): Unit[] => {
      if (skus.length === 0) return [];
      const share = skus.length / u.skus.length;
      return [finishUnit({ key, kind: u.kind, aisle: u.aisle, estante: u.estante, skus }, basis, { count: u.looseCount * share, positive: loosePositive * share })];
    };
    const parts = [...split].sort((a, b) => a.localeCompare(b, 'es', { numeric: true })).flatMap((l) => part(levelKey(u.key, l), u.skus.filter((k) => levelOf(k.pos?.nivel) === l)));
    // The program also visits the whole rack: that visit covers the rest.
    return [...parts, ...(keys.has(u.key) ? [u] : part(restKey(u.key), u.skus.filter((k) => !split.has(levelOf(k.pos?.nivel)))))];
  });
}
