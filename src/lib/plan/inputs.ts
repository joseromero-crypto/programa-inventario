// Everything the plan generator needs for one hub, read from Supabase and the Sorting Hub file.
// buildGeneratorInput is pure (tested); loadGeneratorInput does the reads.
import type { GeneratorInput, HubConfig, PriorityInput, PriorityPick, PriorityRule, SupplyRow, Product, Role, RoleKey, RotationMode, SizingBasis, SortingRow, CityTierRow } from '../../generator/types';
import type { LocationRule } from '../locationRules';
import { fetchMasterview, fetchSupply, fetchTiers, type MvProduct } from '../sources/masterview';
import { fetchSorting, type SortingFile, type SortingItem } from '../sources/sorting';
import { fetchStock, fetchStockDate } from '../sources/stock';
import { supabase } from '../supabase';
import { syncServerNow } from '../sources/clock';
import { localDate, mondayOf, now } from '../time';

/** Global week 1 (hub-rules 1.1): every hub keeps the same calendar week index. */
export const ANCHOR_MONDAY = '2026-11-09';

export interface HubConfigRow {
  hub_slug: string;
  display_name: string;
  city: string;
  workdays: number[];
  cycle_weeks: number;
  rotation_mode: RotationMode;
  walking_order: string[];
  sizing_basis: SizingBasis;
  /** Layer 4 (weekly top-tier shelves): a per-hub option, off by default. */
  weekly_tiers?: boolean;
  /** aux_inv's fixed week, 1 = Mon .. 7 = Sun. */
  priority_days: number[];
  cold_days: number[];
  freezer_days: number[];
}

/** The hub's saved priority list (ic_priority_rules, ic_priority_picks). */
export interface PriorityConfig {
  rules: PriorityRule[];
  picks: PriorityPick[];
}

export interface RoleRow {
  id: number;
  role_key: RoleKey;
  label: string;
  weekly_capacity: number;
  days: number[];
  active: boolean;
  /** SKUs per weekday, Monday first. */
  capacity_by_day: number[];
}

export interface RawInputs {
  hub: HubConfigRow;
  roles: RoleRow[];
  rules: LocationRule[];
  sorting: Pick<SortingFile, 'items'> & Partial<Pick<SortingFile, 'updatedAt'>>;
  products: MvProduct[];
  tiers: CityTierRow[];
  stock: [string, number | string][];
  priority?: PriorityConfig;
  supply?: SupplyRow[];
  /** Monterrey date of "today" (server clock). The cycle starts on its Monday. */
  today: string;
}

export interface LoadedInput {
  input: GeneratorInput;
  hub: HubConfigRow;
  roles: RoleRow[];
  rules: LocationRule[];
  sortingVersion: string | null;
  /** Day of the daily file the stock comes from; null = last confirmed quantity. */
  stockDate: string | null;
  counts: { sorting: number; products: number; tiers: number; stock: number };
}

export const toSortingRow = ([name, barcode, pasillo, estante, nivel, , temp]: SortingItem): SortingRow => ({
  name: String(name ?? ''),
  barcode: String(barcode ?? ''),
  pasillo: String(pasillo ?? ''),
  estante: String(estante ?? ''),
  nivel: String(nivel ?? ''),
  temp: String(temp ?? ''),
});

export const toProduct = (p: MvProduct): Product => ({
  sku: p.sku,
  name: p.name,
  barcode: p.barcode,
  unit: p.calii_unit === 'kg' || p.calii_unit === 'pz' ? p.calii_unit : null,
  category: p.category,
});

export function buildGeneratorInput(raw: RawInputs): GeneratorInput {
  const hub: HubConfig = {
    hubSlug: raw.hub.hub_slug,
    city: raw.hub.city,
    workdays: raw.hub.workdays,
    cycleWeeks: raw.hub.cycle_weeks,
    rotationMode: raw.hub.rotation_mode,
    walkingOrder: raw.hub.walking_order ?? [],
    sizingBasis: raw.hub.sizing_basis,
    weeklyTiers: raw.hub.weekly_tiers === true,
    priorityDays: raw.hub.priority_days,
    coldDays: raw.hub.cold_days,
    freezerDays: raw.hub.freezer_days,
  };
  const roles: Role[] = raw.roles.map((r) => ({ key: r.role_key, label: r.label, weeklyCapacity: r.weekly_capacity, days: r.days, active: r.active, capacityByDay: r.capacity_by_day }));
  const stock: Record<string, number> = {};
  for (const [sku, qty] of raw.stock) {
    const n = Number(qty);
    if (sku && Number.isFinite(n)) stock[sku] = n;
  }
  const priority: PriorityInput = { rules: raw.priority?.rules ?? [], picks: raw.priority?.picks ?? [], supply: raw.supply ?? [] };
  return {
    hub,
    roles,
    rules: raw.rules,
    sorting: raw.sorting.items.map(toSortingRow),
    products: raw.products.map(toProduct),
    tierRows: raw.tiers,
    stock,
    cycleStart: mondayOf(raw.today),
    anchorMonday: ANCHOR_MONDAY,
    priority,
  };
}

export async function fetchPriority(hubSlug: string): Promise<PriorityConfig> {
  const [r, p] = await Promise.all([
    supabase.from('ic_priority_rules').select('level, tiers, max_days, suppliers').eq('hub_slug', hubSlug).order('position'),
    supabase.from('ic_priority_picks').select('kind, key, mode').eq('hub_slug', hubSlug).order('kind').order('key'),
  ]);
  if (r.error) throw new Error(r.error.message);
  if (p.error) throw new Error(p.error.message);
  return {
    rules: (r.data as { level: 1 | 2; tiers: string[]; max_days: number | null; suppliers: string[] }[]).map((x) => ({ level: x.level, tiers: x.tiers, maxDays: x.max_days, suppliers: x.suppliers })),
    picks: p.data as PriorityPick[],
  };
}

export async function fetchHubConfig(hubSlug: string): Promise<{ hub: HubConfigRow; roles: RoleRow[] }> {
  const [h, r] = await Promise.all([
    supabase.from('ic_hub_config').select('hub_slug, display_name, city, workdays, cycle_weeks, rotation_mode, walking_order, sizing_basis, weekly_tiers, priority_days, cold_days, freezer_days').eq('hub_slug', hubSlug).single(),
    supabase.from('ic_roles').select('id, role_key, label, weekly_capacity, days, active, capacity_by_day').eq('hub_slug', hubSlug).order('id'),
  ]);
  if (h.error) throw new Error(h.error.message);
  if (r.error) throw new Error(r.error.message);
  return { hub: h.data as HubConfigRow, roles: r.data as RoleRow[] };
}

export async function loadGeneratorInput(hubSlug: string): Promise<LoadedInput> {
  const [{ hub, roles }, rulesRes, sorting, products, stock, priority, stockDate] = await Promise.all([
    fetchHubConfig(hubSlug),
    supabase.from('ic_location_rules').select('priority, match_regex, normalize_to, kind, group_label, note, active, category').eq('hub_slug', hubSlug).order('priority'),
    fetchSorting(hubSlug),
    fetchMasterview(),
    fetchStock(hubSlug),
    fetchPriority(hubSlug),
    fetchStockDate(hubSlug),
    syncServerNow(),
  ]);
  if (rulesRes.error) throw new Error(rulesRes.error.message);
  const [tiers, supply] = await Promise.all([fetchTiers(hub.city), fetchSupply(hub.city)]);
  const input = buildGeneratorInput({ hub, roles, rules: rulesRes.data as LocationRule[], sorting, products, tiers, stock, priority, supply, today: localDate(now()) });
  return {
    input,
    hub,
    roles,
    rules: rulesRes.data as LocationRule[],
    sortingVersion: sorting.updatedAt ?? null,
    stockDate,
    counts: { sorting: sorting.items.length, products: products.length, tiers: tiers.length, stock: Object.keys(input.stock).length },
  };
}
