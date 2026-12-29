// Seguimiento data: the hub's plan, the current sorting's locations (SKU lists) and the cycle's
// confirmations (ic_conf_for_plan: roles and coordinator names only, never e-mails), matched with
// the shared, tested logic in supabase/functions/_shared/seguimiento.ts.
// buildTracking is pure (tested); loadTracking does the reads.
import { generate, normalize, rankHighRotation, tierSource, unitComparator } from '../../generator';
import { frozenStops, type Normalized } from '../../generator/normalize';
import type { Unit } from '../../generator/types';
import { addWorkdays, cycleCoverage, isVisited, matchVisits, type ConfRow, type Coverage, type MatchConfig, type Visit, type VisitResult, type Who } from '../../../supabase/functions/_shared/seguimiento';
import type { CurrentRow } from '../../../supabase/functions/_shared/close_admin';
import { loadGeneratorInput, type LoadedInput, type RoleRow } from '../plan/inputs';
import { isSheetPlan, type ViewPlan, type ViewSlot, type ViewUnit } from '../plan/model';
import { planLocations } from '../plan/levels';
import { draftShown } from '../draftSession';
import { fetchPlan, fetchPlanHeads } from '../plan/store';
import { supabase } from '../supabase';
import { addDays, mondayOf } from '../time';

export interface Thresholds {
  done_ratio: number;
  late_window_days: number;
  moved_threshold: number;
  workdays: number[];
}

export interface ConfData {
  last_event_ts: string | null;
  last_local_date: string | null;
  last_import_at: string | null;
  who: [string, string | null][];
  rows: ConfRow[];
}

export interface TrackedVisit {
  slot: ViewSlot;
  unit: ViewUnit;
  /** Judged within the late window: what Desempeño measures. */
  result: VisitResult;
  /** Judged up to the location's next visit: what Seguimiento shows. */
  final: VisitResult;
}

/** Seguimiento's answer for a visit: done or not, whoever did it and however late.
 *  missed = its day passed, the data covers it and it isn't done.
 *  todo = today or later, or a day whose confirmations haven't arrived. gone = not in the sorting. */
export type Outcome = 'done' | 'missed' | 'todo' | 'gone';

export function outcomeOf(v: TrackedVisit, t: Pick<Tracking, 'today' | 'dataThrough'>): Outcome {
  if (v.final.removed) return 'gone';
  if (isVisited(v.final.status)) return 'done';
  return v.slot.day < t.today && t.dataThrough !== null && v.slot.day <= t.dataThrough ? 'missed' : 'todo';
}

/** Done after its day: shown with an asterisk. */
export const doneAfter = (v: TrackedVisit) => v.final.doneOn !== null && v.final.doneOn > v.slot.day;

/** A location of the hub, with every planned visit of the cycle. */
export interface TrackedUnit {
  key: string;
  kind: Unit['kind'];
  group: string; // aisle code, or 'Congeladores' / 'Cuarto frío' / 'Sin identificar'
  rank: number; // walking order
  skus: Unit['skus'];
  visits: TrackedVisit[];
  inSorting: boolean;
}

export interface Tracking {
  plan: ViewPlan;
  roles: RoleRow[];
  who: Who[];
  today: string;
  cycleEnd: string;
  dataThrough: string | null;
  lastEventTs: string | null;
  lastImportAt: string | null;
  visits: TrackedVisit[];
  units: TrackedUnit[];
  coverage: Coverage;
  thresholds: Thresholds;
  /** The confirmations it was built from. */
  conf: ConfRow[];
}

export const GROUP_FREEZERS = 'Congeladores';
export const GROUP_COLD = 'Cuarto frío';
export const GROUP_UNIDENTIFIED = 'Sin identificar';

function groupOf(u: Pick<Unit, 'kind' | 'aisle'>): string {
  if (u.kind === 'freezer') return GROUP_FREEZERS;
  if (u.kind === 'cold_room') return GROUP_COLD;
  if (u.kind === 'unidentified') return GROUP_UNIDENTIFIED;
  return u.aisle;
}

/** A visit can be done late until the location's next week comes, and never less than the late window. */
function lastDayFor(v: Visit, all: Visit[], cycleEnd: string, cfg: MatchConfig): string {
  const next = all.filter((x) => x.unitKey === v.unitKey && x.week > v.week).map((x) => x.day).sort()[0];
  const end = next === undefined ? cycleEnd : addDays(mondayOf(next), -1);
  const late = addWorkdays(v.day, cfg.lateWindowDays, cfg.workdays);
  return end > late ? end : late;
}

export function buildTracking(a: {
  plan: ViewPlan;
  roles: RoleRow[];
  units: Unit[];
  /** aisle → its sin-estante SKUs (looseSkus). */
  loose?: Map<string, string[]>;
  walkingOrder: string[];
  conf: ConfData;
  thresholds: Thresholds;
  today: string;
}): Tracking {
  const { plan, conf, thresholds } = a;
  const cycleEnd = addDays(plan.cycleStart, plan.cycleWeeks * 7 - 1);
  const who: Who[] = conf.who.map(([role, name]) => ({ role, name }));
  const unitSkus = new Map(a.units.map((u) => [u.key, u.skus.map((k) => k.sku).filter((s): s is string => s !== null)]));
  const cfg: MatchConfig = { doneRatio: Number(thresholds.done_ratio), lateWindowDays: thresholds.late_window_days, workdays: thresholds.workdays, today: a.today, dataThrough: conf.last_local_date };

  const pairs = plan.slots.flatMap((slot) => slot.units.map((unit, i) => ({ slot, unit, id: unit.id ?? `${slot.day}|${slot.role}|${slot.extra}|${i}` })));
  const aisles = new Map(a.units.flatMap((u) => (u.kind === 'shelf' ? [[u.key, u.aisle] as const] : [])));
  const asked: Visit[] = pairs.map((p) => ({
    id: p.id, day: p.slot.day, week: p.slot.week, role: p.slot.role, unitKey: p.unit.unitKey, positiveEst: p.unit.positiveEst,
    // The bloque extra isn't measured: it doesn't use them up.
    ...(p.slot.extra ? {} : { aisle: aisles.get(p.unit.unitKey), loose: p.unit.looseCount }),
  }));
  const results = matchVisits(asked, unitSkus, conf.rows, who, cfg, a.loose);
  const finals = matchVisits(asked.map((v) => ({ ...v, until: lastDayFor(v, asked, cycleEnd, cfg) })), unitSkus, conf.rows, who, cfg, a.loose);
  const visits: TrackedVisit[] = pairs.map((p) => ({ slot: p.slot, unit: p.unit, result: results.get(p.id)!, final: finals.get(p.id)! }));

  const cmp = unitComparator(a.walkingOrder);
  const ranked = [...a.units].sort(cmp);
  const byKey = new Map<string, TrackedUnit>();
  ranked.forEach((u, i) => byKey.set(u.key, { key: u.key, kind: u.kind, group: groupOf(u), rank: i, skus: u.skus, visits: [], inSorting: true }));
  for (const v of visits) {
    let t = byKey.get(v.unit.unitKey);
    if (!t) {
      // Planned, but no longer in the sorting.
      const aisle = v.unit.unitKey.split('-')[0] ?? v.unit.unitKey;
      t = { key: v.unit.unitKey, kind: v.unit.unitKind, group: groupOf({ kind: v.unit.unitKind, aisle }), rank: ranked.length + v.unit.walkRank, skus: [], visits: [], inSorting: false };
      byKey.set(t.key, t);
    }
    t.visits.push(v);
  }
  for (const t of byKey.values()) t.visits.sort((x, y) => (x.slot.day < y.slot.day ? -1 : x.slot.day > y.slot.day ? 1 : 0));

  const to = a.today < cycleEnd ? a.today : cycleEnd;
  return {
    plan,
    roles: a.roles,
    who,
    today: a.today,
    cycleEnd,
    dataThrough: conf.last_local_date,
    lastEventTs: conf.last_event_ts,
    lastImportAt: conf.last_import_at,
    visits,
    units: [...byKey.values()].sort((x, y) => x.rank - y.rank),
    coverage: cycleCoverage(unitSkus, conf.rows, plan.cycleStart, to),
    thresholds,
    conf: conf.rows,
  };
}

/** Groups in walking order: aisles first, then freezers, cold room, unidentified. */
export function groups(t: Tracking): { name: string; units: TrackedUnit[] }[] {
  const order = new Map<string, number>();
  const out = new Map<string, TrackedUnit[]>();
  for (const u of t.units) {
    if (!out.has(u.group)) {
      out.set(u.group, []);
      const special = [GROUP_COLD, GROUP_FREEZERS, GROUP_UNIDENTIFIED].indexOf(u.group);
      order.set(u.group, special >= 0 ? 1e6 + special : u.rank);
    }
    out.get(u.group)!.push(u);
  }
  return [...out].sort((a, b) => order.get(a[0])! - order.get(b[0])!).map(([name, units]) => ({ name, units }));
}

/** What a person has in the cycle. The extra block and places not in the sorting are left out, as in the cycle's summary. */
export interface RoleLoad { units: number; products: number; visits: TrackedVisit[] }

export function roleLoad(t: Pick<Tracking, 'visits' | 'units'>, role: string): RoleLoad {
  const visits = t.visits.filter((v) => v.slot.role === role && !v.slot.extra && !v.final.removed);
  const keys = new Set(visits.map((v) => v.unit.unitKey));
  // The cold room's halves list the same products: each one counts once.
  const products = new Set(t.units.filter((u) => keys.has(u.key)).flatMap((u) => u.skus.map((k) => k.sku ?? k.name)));
  return { units: keys.size, products: products.size, visits };
}

// ───────────── reads ─────────────

export async function fetchThresholds(hubSlug: string): Promise<Thresholds> {
  const { data, error } = await supabase.from('ic_hub_config').select('done_ratio, late_window_days, moved_threshold, workdays').eq('hub_slug', hubSlug).single();
  if (error) throw new Error(error.message);
  return data as Thresholds;
}

export async function fetchConf(hubSlug: string, from: string, to: string): Promise<ConfData> {
  const { data, error } = await supabase.rpc('ic_conf_for_plan', { p_hub: hubSlug, p_from: from, p_to: to });
  if (error) throw new Error(error.message);
  return data as ConfData;
}

/** The plan Mi día and Seguimiento show: the active one, or the draft while this tab is previewing it. */
export async function fetchTrackedPlan(hubSlug: string): Promise<ViewPlan | null> {
  const heads = await fetchPlanHeads(hubSlug);
  if (draftShown()?.hub_slug === hubSlug) {
    if (!heads.draft) throw new Error('El borrador que estabas viendo ya no existe. Sal del borrador para ver el plan activo.');
    return fetchPlan(heads.draft);
  }
  return heads.active ? fetchPlan(heads.active) : null;
}

/** Current sorting locations (normalize, the same code the generator uses). */
export function currentLocations(loaded: LoadedInput): Normalized {
  const { input } = loaded;
  const tiers = tierSource(input.hub, input.tierRows);
  return normalize({ rules: input.rules, sorting: input.sorting, products: input.products, tiers, stock: input.stock, sizingBasis: input.hub.sizingBasis, walkingOrder: input.hub.walkingOrder });
}

/** The current locations as this plan names them. Only imported programs differ from the generator's. */
export function planUnits(loaded: LoadedInput, plan: Pick<ViewPlan, 'slots' | 'generatorVersion'>, norm: Normalized = currentLocations(loaded)): Unit[] {
  return isSheetPlan(plan) ? planLocations(norm, plan.slots.flatMap((s) => s.units.map((u) => u.unitKey)), loaded.input.hub.sizingBasis) : frozenStops(norm, loaded.input.hub.sizingBasis, loaded.input.hub.walkingOrder).units;
}

/** aisle → its products without estante, which the plan spreads over the aisle's racks. */
export function looseSkus(norm: Pick<Normalized, 'unplaced'>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const { sku, code, aisle } of norm.unplaced) {
    if (code === 'AISLE_ONLY' && aisle !== null && sku.sku !== null) (out.get(aisle) ?? out.set(aisle, []).get(aisle)!).push(sku.sku);
  }
  return out;
}

/** What buildTracking needs from the sorting. */
function places(loaded: LoadedInput, plan: ViewPlan) {
  const norm = currentLocations(loaded);
  return { units: planUnits(loaded, plan, norm), loose: looseSkus(norm) };
}

/** What the weekly close needs from the browser: the current locations and layer-4 candidates. */
export function closeInputs(loaded: LoadedInput): { sortingVersion: string; units: CurrentRow[]; weekly: [string, string][] | null } {
  const fresh = generate(loaded.input);
  const ranked = [...fresh.units].sort(unitComparator(loaded.input.hub.walkingOrder));
  const rank = new Map(ranked.map((u, i) => [u.key, i]));
  const onRoute = new Set(fresh.slots.flatMap((s) => s.items.filter((i) => i.layer === 'priority').map((i) => i.unitKey)));
  const candidates = fresh.units.filter((u) => (u.kind === 'shelf' || u.kind === 'aisle_only') && !onRoute.has(u.key));
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    sortingVersion: loaded.sortingVersion ?? '',
    units: fresh.units.map((u): CurrentRow => [u.key, u.kind, u.skus.map((k) => k.sku).filter((s): s is string => s !== null), r2(u.load), u.count, r2(u.looseCount), r2(u.positiveEst), rank.get(u.key)!]),
    weekly: loaded.input.hub.weeklyTiers ? rankHighRotation(candidates, loaded.input.hub.sizingBasis) : null,
  };
}

/** Weeks of confirmations the Guía looks back for a rack's last round (the RPC takes 70 days at most). */
export const LOOKBACK_WEEKS = 8;

/** Tracking over inputs already read, plus the older confirmations. null = the hub has no active plan. */
export async function trackLoaded(hubSlug: string, loaded: LoadedInput, today: string): Promise<{ t: Tracking; rows: ConfRow[] } | null> {
  const plan = await fetchTrackedPlan(hubSlug);
  if (!plan) return null;
  const back = addDays(today, -7 * LOOKBACK_WEEKS);
  const from = plan.cycleStart < back ? (plan.cycleStart < addDays(today, -70) ? addDays(today, -70) : plan.cycleStart) : back;
  const [conf, thresholds] = await Promise.all([fetchConf(hubSlug, from, today), fetchThresholds(hubSlug)]);
  const t = buildTracking({ plan, roles: loaded.roles, ...places(loaded, plan), walkingOrder: loaded.input.hub.walkingOrder, conf, thresholds, today });
  return { t, rows: conf.rows };
}

export async function loadTracking(hubSlug: string, plan: ViewPlan, roles: RoleRow[], today: string): Promise<Tracking> {
  const cycleEnd = addDays(plan.cycleStart, plan.cycleWeeks * 7 - 1);
  const [loaded, conf, thresholds] = await Promise.all([loadGeneratorInput(hubSlug), fetchConf(hubSlug, plan.cycleStart, cycleEnd), fetchThresholds(hubSlug)]);
  return buildTracking({ plan, roles, ...places(loaded, plan), walkingOrder: loaded.input.hub.walkingOrder, conf, thresholds, today });
}
