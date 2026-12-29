// Plan generator types. Pure data: everything the generator needs comes in, the plan comes out.
import type { LocationRule } from '../lib/locationRules';

export type RoleKey = 'aux_inv' | 'lider_am' | 'lider_pm' | 'aux_rec' | 'aux_cal';
export type RotationMode = 'physical' | 'tier_order';
export type SizingBasis = 'positive' | 'catalog';
/** Assembly category ("Categoría Final"). null = unknown, planned as abarrotes. */
export type Category = 'fyv' | 'carnes' | 'abarrotes' | null;

// ───────────── input ─────────────

export interface HubConfig {
  hubSlug: string;
  city: string; // lowercase: monterrey | saltillo | cdmx | guadalajara
  workdays: number[]; // 1 = Mon .. 7 = Sun
  cycleWeeks: number;
  rotationMode: RotationMode;
  walkingOrder: string[]; // aisle codes; empty = alphabetical
  sizingBasis: SizingBasis;
  /** aux_inv's fixed week (1 = Mon .. 7 = Sun), hub settings: priority racks, cold room halves, freezers. */
  priorityDays: number[];
  coldDays: number[];
  freezerDays: number[];
  /**
   * Layer 4, weekly top-tier shelves (hub-rules 2): a per-hub option, off by default. When on, the
   * shelves go to aux_inv only, as their own block; never into the leads' physical runs.
   */
  weeklyTiers?: boolean;
}

export interface Role {
  key: RoleKey;
  label: string;
  weeklyCapacity: number; // SKUs / week
  days: number[]; // 1 = Mon .. 7 = Sun
  active: boolean;
  /** SKUs per weekday, Monday first (7 values); 0 = doesn't work that day. Absent = weekly ÷ days. */
  capacityByDay?: number[] | null;
}

/** One row of the Sorting Hub export: [name, barcode, pasillo, estante, nivel, col6, temp]. */
export interface SortingRow {
  name: string;
  barcode: string;
  /** Calii SKU, if the export ever carries it (it doesn't today). Matched first. */
  sku?: string;
  pasillo: string;
  estante: string;
  nivel: string;
  temp: string;
}

export interface Product {
  sku: string;
  /** Masterview product name; sorting rows are matched on it before the barcode. */
  name?: string | null;
  barcode: string | null;
  unit: 'kg' | 'pz' | null;
  category: Category;
}

/** A row of mv_product_city (city as stored, e.g. 'Monterrey'). */
export interface CityTierRow {
  sku: string;
  city: string;
  tiers: string | null;
}

/** Supplier and customer min. shelf life of a SKU in the hub's city (ic_mv_supply). */
export interface SupplyRow {
  sku: string;
  supplier: string | null;
  minDays: number | null;
}

/** A selection of the admin's list: every filter that is set must match. 1 = siempre, 2 = si cabe. */
export interface PriorityRule {
  level: 1 | 2;
  tiers: string[]; // '0', '1', '5.1'…; empty = any
  maxDays: number | null; // customer min. shelf life ≤ N days
  suppliers: string[]; // empty = any
}

/** A SKU or rack the admin added or excluded by hand. */
export interface PriorityPick {
  kind: 'sku' | 'rack';
  key: string;
  mode: 'include' | 'exclude';
}

export interface PriorityInput {
  rules: PriorityRule[];
  picks: PriorityPick[];
  supply: SupplyRow[];
}

export interface GeneratorInput {
  hub: HubConfig;
  roles: Role[];
  rules: LocationRule[];
  sorting: SortingRow[];
  products: Product[];
  tierRows: CityTierRow[];
  /** sku → last known quantity (ic_sku_stock_est). Missing = unknown. */
  stock: Record<string, number>;
  cycleStart: string; // Monday, 'YYYY-MM-DD'
  anchorMonday: string; // global week 1, 'YYYY-MM-DD'
  /** The hub's priority list. Absent or empty = no weekly priority racks. */
  priority?: PriorityInput | null;
  /** SKUs with stock nobody confirmed in the cycle that ends: their part of the rotation goes first. */
  pending?: readonly string[];
}

// ───────────── tiers ─────────────

export interface TierInfo {
  tier0: boolean;
  /** Sales tier tag, e.g. '1', '5.1'. null when the SKU only has letter tags or no value. */
  sales: string | null;
  /** Numeric sort key of the sales tier: '5.1' → 5.1, '4' → 4. */
  rank: number | null;
}

export type TierLookup = (sku: string) => TierInfo;

// ───────────── locations ─────────────

export type UnitKind = 'shelf' | 'aisle_only' | 'freezer' | 'cold_room' | 'unidentified';

/** From the sorting's Temp: below 0 = frozen, below 15 °C = cold; "Ambiente", "24" and blanks = room. */
export type TempClass = 'frozen' | 'cold' | 'ambient';

export interface Sku {
  barcode: string; // as written in the sorting file
  sku: string | null; // null = not in Masterview
  name: string;
  /** How the row was matched to Masterview (sku, then name, then barcode). */
  matchedBy: 'sku' | 'name' | 'barcode' | null;
  unit: 'kg' | 'pz' | null;
  category: Category;
  temp: TempClass;
  tier: TierInfo;
  /** 1 = has stock, 0 = none, ratio for unknown. */
  positive: number;
  /** Where the sorting puts it, as written there. For the screens; the plan never uses it. */
  pos?: { aisle: string; estante: string; nivel: string };
}

export interface Unit {
  key: string; // 'G-10', 'C2-1', 'G (sin estante)', 'B07', 'Frescos parte 1'
  kind: UnitKind;
  aisle: string; // raw aisle code it belongs to
  estante: string; // '' for whole-aisle units
  /** The two cold room halves both list every cold room SKU: which half holds which isn't known. */
  skus: Sku[];
  count: number; // SKUs placed on this location (half of them on each cold room half)
  /** Share of the aisle's sin-estante SKUs expected here (fractional). They sit on some shelf of the
   *  aisle with no spot in Retool, so they get confirmed when the aisle's shelves are visited. */
  looseCount: number;
  positiveEst: number; // SKUs expected with stock, loose share included
  load: number; // count or positiveEst (both with the loose share), per sizing_basis
  carnes: boolean; // mostly Carnes → owned by aux_inv
}

export type ExceptionCode = 'NO_POSITION' | 'AISLE_ONLY' | 'UNKNOWN_CODE' | 'FROZEN_NO_FREEZER' | 'NOT_IN_MV' | 'DUP_POSITION' | 'IGNORED_CODE';

export interface PlanException {
  code: ExceptionCode;
  barcode: string;
  sku: string | null;
  name: string;
  rawPos: string;
  owner: RoleKey;
  /** Location where it is planned, when it has one. */
  unitKey: string | null;
  /** AISLE_ONLY: the aisle whose shelves cover it. */
  aisle: string | null;
}

// ───────────── output ─────────────

/** 'tier0' and 'unidentified' only appear in plans saved before 2026-12-16. */
export type Layer = 'priority' | 'cold_room' | 'freezer' | 'rotation' | 'tier_weekly' | 'tier0' | 'unidentified';

export interface SlotItem {
  unitKey: string;
  layer: Layer;
  load: number;
  count: number; // SKUs placed on the location
  looseCount: number; // estimated sin-estante SKUs of the aisle confirmed here
  /** This visit's share of the SKUs with stock, when a rack is split over days. Absent = all of them. */
  positiveEst?: number;
}

export interface Slot {
  week: number; // 1 .. cycleWeeks
  globalWeek: number;
  day: string; // 'YYYY-MM-DD'
  role: RoleKey;
  capacity: number;
  /** True for the extra "sin identificar" block of older plans: not part of the role's capacity. */
  extra: boolean;
  items: SlotItem[];
  notes: string[];
}

export interface RoleLoad {
  role: RoleKey;
  label: string;
  cycleCapacity: number;
  assigned: number;
  byLayer: Record<Layer, number>;
  over: number; // load above capacity, 0 when it fits
  section: string; // 'A-1 → D-8' (physical mode)
}

export interface LayerSummary {
  layer: Layer;
  units: number; // distinct locations in the layer
  skus: number; // SKUs on those locations
  perWeek: number; // average load per week
  cycleLoad: number; // all visits in the cycle
}

export interface TierCoverage {
  tier: string; // '1', '5.1', ...
  total: number; // tier-N SKUs in the hub (tier 0 excluded)
  coveredWeekly: number;
}

export interface LoadReport {
  basis: SizingBasis;
  cycleCapacity: number;
  cycleLoad: number;
  layers: LayerSummary[];
  roles: RoleLoad[];
  /** Absent in plans saved before 2026-12-16. */
  priority?: PriorityReport;
  freezers: { a: string[]; b: string[]; kg: [number, number]; pz: [number, number] };
  weekly: { leftoverBeforeTiers: number; tierCoverage: TierCoverage[]; usefulSkus: number; totalSkus: number };
  /** Codes with no rule, planned as aisles of their own. Absent in older plans. */
  specialCodes?: { codes: string[]; skus: number };
  exceptions: Record<ExceptionCode, number>;
  /** Sorting rows matched to Masterview by SKU, by name, only by barcode, or not at all (FyV excluded). */
  matching: { sku: number; name: number; barcode: number; none: number };
  aisleJumps: { role: RoleKey; day: string; jumps: number }[];
  /** The rule of the plan: every product gets a day. Absent in plans saved before 2026-12-18. */
  catalogue?: CatalogueReport;
  /** Load above the capacities. Information only: they are a guide and never leave a rack out. */
  overload: { over: number; fix: string | null };
  shorterCycle: number | null; // weeks the whole cycle would fit in, when less than cycleWeeks
  messages: string[]; // Spanish, for the UI
}

/** NO_VISIT: its location has no day because nobody works. */
export type MissingCode = ExceptionCode | 'NO_VISIT';

/** Distinct products of the sorting (FyV excluded) and whether the cycle visits them. */
export interface CatalogueReport {
  total: number;
  scheduled: number;
  /** Not on any visit: the sorting has no usable place for them. Fixed in the sorting or Configuración. */
  missing: { code: MissingCode; skus: number }[];
  /** How many of the missing ones aren't known to be out of stock. */
  missingWithStock: number;
}

export interface PriorityMove {
  sku: string;
  name: string;
  from: string;
  to: string;
  /** Non-priority product to take back in exchange: same temperature and category. */
  swapSku: string;
  swapName: string;
}

export interface PriorityReport {
  days: { dow: number; capacity: number; used: number }[];
  /** Products with stock on racks, by level, and how many are on a rack that got a day. */
  levels: { level: 1 | 2; total: number; covered: number }[];
  racks: { key: string; days: number[]; level1: number; level2: number; load: number; byHand: boolean }[];
  alert: { reasons: string[]; moves: PriorityMove[] } | null;
}

export interface Plan {
  generatorVersion: string;
  hubSlug: string;
  cycleStart: string;
  cycleWeeks: number;
  rotationMode: RotationMode;
  units: Unit[];
  slots: Slot[];
  exceptions: PlanException[];
  report: LoadReport;
}
