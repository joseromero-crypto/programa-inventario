// Guía de estructura (app spec, section 6, screen 1): hub → aisle → rack → level → products, with totals
// at each step. Pure, tested. Locations come from normalize() and levels from priorityList(), the same
// results the plan is built from, so the numbers match Plan and Lista de prioridad:
//   * a product on two racks counts once in the aisle and once in the hub;
//   * level 1 and 2 count products with stock (or unknown stock), as the priority racks do. On a rack,
//     a cold or frozen product is not counted: it is confirmed with frescos or congeladores.
import { COLD_ROOM, type Normalized, type PriorityList, type PrioritySku, type Sku } from '../../generator';
import { idOf } from '../../generator/catalogue';
import { compareEstante } from '../../generator/order';

export interface Totals {
  products: number;
  withStock: number; // estimate: products with unknown stock count by the hub's average
  level1: number;
  level2: number;
  /** Only the aisle is known: confirmed with the aisle's racks. */
  noRack: number;
  /** No place in the plan: no position, frozen outside a freezer, or an ignored code. */
  noPosition: number;
}

export interface ProductRow {
  id: string;
  sku: string | null;
  name: string;
  unit: 'kg' | 'pz' | null;
  /** Last confirmed quantity. null = unknown. */
  qty: number | null;
  level: 1 | 2 | null;
  /** Its level counts in the totals: with stock, and confirmed on this rack. */
  counts: boolean;
  /** Refrigerated or frozen. */
  cold: boolean;
  /** Why its level isn't counted on this rack. */
  confirmedWith: 'frescos' | 'congeladores' | null;
}

export interface LevelNode { key: string; title: string; totals: Totals; products: ProductRow[] }
export interface RackNode { key: string; title: string; totals: Totals; levels: LevelNode[]; noRack: boolean }
export interface AisleNode { key: string; title: string; kind: 'aisle' | 'cold_room' | 'freezer' | 'none'; totals: Totals; racks: RackNode[] }

export interface Structure {
  totals: Totals;
  aisles: AisleNode[];
  /** Level 1 and 2 products on racks: what Plan and Lista de prioridad report. */
  onRacks: { level1: number; level2: number };
  /** False when the hub has no known quantity at all: "con stock" says nothing yet. */
  stockKnown: boolean;
}

type Reason = 'NO_POSITION' | 'FROZEN_NO_FREEZER' | 'IGNORED_CODE';
const REASONS: [Reason, string][] = [
  ['NO_POSITION', 'Sin posición en el sorting'],
  ['FROZEN_NO_FREEZER', 'Congelado sin congelador'],
  ['IGNORED_CODE', 'Código marcado como ignorar'],
];

interface Item { k: Sku; id: string; level: 1 | 2 | null; counts: boolean; row: ProductRow; noRack: boolean; noPosition: boolean }

function totalsOf(items: Item[]): Totals {
  const seen = new Map<string, Item>();
  // A product on two racks is one product; its level counts if it counts on any of them.
  for (const i of items) {
    const was = seen.get(i.id);
    if (!was || (!was.counts && i.counts)) seen.set(i.id, i);
  }
  const all = [...seen.values()];
  const n = (f: (i: Item) => boolean) => all.filter(f).length;
  return {
    products: all.length,
    withStock: Math.round(all.reduce((s, i) => s + i.k.positive, 0)),
    level1: n((i) => i.counts && i.level === 1),
    level2: n((i) => i.counts && i.level === 2),
    noRack: n((i) => i.noRack),
    noPosition: n((i) => i.noPosition),
  };
}

const groupBy = <T>(xs: T[], key: (x: T) => string): [string, T[]][] => {
  const m = new Map<string, T[]>();
  for (const x of xs) (m.get(key(x)) ?? m.set(key(x), []).get(key(x))!).push(x);
  return [...m];
};

/** 'nivel 2', 'A-3, nivel 2'… for a product inside a place the plan doesn't divide (cold room, freezer). */
export function innerPosition(k: Pick<Sku, 'pos'>, withAisle: boolean): string {
  if (!k.pos) return '';
  const rack = withAisle ? [k.pos.aisle, k.pos.estante].filter(Boolean).join('-') : k.pos.estante && `estante ${k.pos.estante}`;
  return [rack, k.pos.nivel && `nivel ${k.pos.nivel}`].filter(Boolean).join(', ');
}

const cap = (s: string) => s.replace(/^./, (c) => c.toUpperCase());

function levels(items: Item[], label: (k: Sku) => string): LevelNode[] {
  return groupBy(items, (i) => label(i.k))
    .sort(([, a], [, b]) => compareEstante(a[0]!.k.pos?.estante ?? '', b[0]!.k.pos?.estante ?? '') || compareEstante(a[0]!.k.pos?.nivel ?? '', b[0]!.k.pos?.nivel ?? ''))
    .map(([key, list]) => ({
      key,
      title: key === '' ? 'Sin nivel' : cap(key),
      totals: totalsOf(list),
      products: list.map((i) => i.row).sort((a, b) => a.name.localeCompare(b.name, 'es') || (a.id < b.id ? -1 : 1)),
    }));
}

const nivel = (k: Sku) => (k.pos?.nivel ? `nivel ${k.pos.nivel}` : '');

export function buildStructure(norm: Pick<Normalized, 'units' | 'unplaced'>, list: Pick<PriorityList, 'skus' | 'levels'>, stock: Record<string, number>): Structure {
  const prio = new Map<string, PrioritySku>(list.skus.map((s) => [s.sku, s]));
  const item = (k: Sku, where: 'rack' | 'inside' | 'noRack' | 'noPosition'): Item => {
    const p = k.sku === null ? undefined : prio.get(k.sku);
    const elsewhere = where === 'rack' && (k.temp !== 'ambient' || k.category === 'carnes');
    const id = idOf(k);
    const level = p?.level ?? null;
    const counts = level !== null && k.positive > 0 && !elsewhere;
    return {
      k, id, level, counts,
      noRack: where === 'noRack',
      noPosition: where === 'noPosition',
      row: {
        id, sku: k.sku, name: k.name, unit: k.unit, level, counts, cold: k.temp !== 'ambient',
        qty: k.sku !== null && k.sku in stock ? stock[k.sku]! : null,
        confirmedWith: level !== null && elsewhere ? (k.temp === 'frozen' ? 'congeladores' : 'frescos') : null,
      },
    };
  };
  const aisles: { node: AisleNode; items: Item[] }[] = [];
  const rack = (key: string, title: string, items: Item[], lv: LevelNode[], noRack = false) => ({ node: { key, title, totals: totalsOf(items), levels: lv, noRack }, items });
  const aisle = (key: string, title: string, kind: AisleNode['kind'], racks: ReturnType<typeof rack>[]) => {
    if (racks.length === 0) return;
    const items = racks.flatMap((r) => r.items);
    aisles.push({ node: { key, title, kind, totals: totalsOf(items), racks: racks.map((r) => r.node) }, items });
  };

  // ── racks, aisle by aisle in walking order (norm.units already is) ──
  const shelves = norm.units.filter((u) => u.kind !== 'cold_room' && u.kind !== 'freezer');
  for (const [code, units] of groupBy(shelves, (u) => u.aisle)) {
    const racks = units.filter((u) => u.kind !== 'aisle_only').map((u) => {
      const items = u.skus.map((k) => item(k, 'rack'));
      return rack(u.key, u.key, items, levels(items, nivel));
    });
    const loose = [...units.filter((u) => u.kind === 'aisle_only').flatMap((u) => u.skus), ...norm.unplaced.filter((x) => x.code === 'AISLE_ONLY' && x.aisle === code).map((x) => x.sku)].map((k) => item(k, 'noRack'));
    if (loose.length) racks.push(rack(`${code} (sin estante)`, 'Sin estante', loose, levels(loose, nivel), true));
    aisle(code, `Pasillo ${code}`, 'aisle', racks);
  }

  // ── cold room: one place for the plan (both halves list every product), shown by its sorting positions ──
  const cold = (norm.units.find((u) => u.kind === 'cold_room')?.skus ?? []).map((k) => item(k, 'inside'));
  aisle(COLD_ROOM, 'Cuarto frío', 'cold_room', groupBy(cold, (i) => [i.k.pos?.aisle, i.k.pos?.estante].filter(Boolean).join('-'))
    .sort(([, a], [, b]) => (a[0]!.k.pos?.aisle ?? '').localeCompare(b[0]!.k.pos?.aisle ?? '', 'es') || compareEstante(a[0]!.k.pos?.estante ?? '', b[0]!.k.pos?.estante ?? ''))
    .map(([key, items]) => rack(`${COLD_ROOM} ${key}`, key, items, levels(items, nivel))));

  aisle('Congeladores', 'Congeladores', 'freezer', norm.units.filter((u) => u.kind === 'freezer').map((u) => {
    const items = u.skus.map((k) => item(k, 'inside'));
    return rack(u.key, u.key, items, levels(items, (k) => innerPosition(k, false)));
  }));

  // ── products with no place. One that also has a place somewhere else already counts there ──
  const placed = new Set(aisles.flatMap((a) => a.items.map((i) => i.id)));
  const out = norm.unplaced.filter((x) => x.code !== 'AISLE_ONLY' && !placed.has(idOf(x.sku)));
  const first = out.filter((x, i) => out.findIndex((y) => idOf(y.sku) === idOf(x.sku)) === i);
  aisle('', 'Sin posición', 'none', REASONS.flatMap(([code, title]) => {
    const items = first.filter((x) => x.code === code).map((x) => item(x.sku, 'noPosition'));
    return items.length ? [rack(code, title, items, levels(items, (k) => innerPosition(k, true)))] : [];
  }));

  const onRack = (l: 1 | 2) => list.levels.find((x) => x.level === l)?.total ?? 0;
  return {
    totals: totalsOf(aisles.flatMap((a) => a.items)),
    aisles: aisles.map((a) => a.node),
    onRacks: { level1: onRack(1), level2: onRack(2) },
    stockKnown: Object.keys(stock).length > 0,
  };
}
