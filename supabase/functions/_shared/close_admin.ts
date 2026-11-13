// ic-admin weekly close: request validation, mapping the database read into computeClose's input,
// and the payload for ic_week_close_apply. Pure, Deno-safe, Vitest-tested.
import type { ConfRow, Who } from './seguimiento.ts';
import type { CloseInput, CloseResult, CloseSlot, CurrentUnit } from './week_close.ts';

export const MAX_CURRENT_UNITS = 3000;
export const MAX_CURRENT_SKUS = 30000;
export const WEEKLY_ROLE_ORDER = ['aux_inv', 'lider_am', 'lider_pm'];

/** One current location: [key, kind, skus, load, count, looseCount, positiveEst, walkRank]. */
export type CurrentRow = [string, string, string[], number, number, number, number, number];

export interface CloseRequest {
  action: 'close_preview' | 'close_apply';
  plan_id: number;
  week: number;
  sorting_version: string;
  units: CurrentRow[];
  weekly: [string, string][] | null; // null = weekly tiers off for the hub
  expect?: string; // fingerprint the preview showed (apply only)
}

const KINDS = new Set(['shelf', 'aisle_only', 'freezer', 'cold_room', 'unidentified']);
const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e6;

/** Validates a close request. Returns an error message (Spanish) or the request. */
export function parseCloseRequest(b: Record<string, unknown>): CloseRequest | string {
  const action = b.action;
  if (action !== 'close_preview' && action !== 'close_apply') return 'acción desconocida';
  if (!Number.isInteger(b.plan_id) || (b.plan_id as number) < 1) return 'plan_id: inválido';
  if (!Number.isInteger(b.week) || (b.week as number) < 1 || (b.week as number) > 8) return 'week: inválida';
  if (typeof b.sorting_version !== 'string' || b.sorting_version.length > 80) return 'sorting_version: inválida';
  if (!Array.isArray(b.units) || b.units.length === 0 || b.units.length > MAX_CURRENT_UNITS) return 'units: faltan las ubicaciones del sorting';
  let skus = 0;
  for (const u of b.units as unknown[]) {
    if (!Array.isArray(u) || u.length !== 8) return 'units: fila inválida';
    const [key, kind, list, ...nums] = u as unknown[];
    if (typeof key !== 'string' || key === '' || key.length > 120 || typeof kind !== 'string' || !KINDS.has(kind)) return 'units: fila inválida';
    if (!Array.isArray(list) || !list.every((s) => typeof s === 'string' && s.length <= 40)) return 'units: SKUs inválidos';
    if (!nums.every(finite)) return 'units: números inválidos';
    skus += list.length;
  }
  if (skus > MAX_CURRENT_SKUS) return 'units: demasiados SKUs';
  if (b.weekly !== null && (!Array.isArray(b.weekly) || b.weekly.length > MAX_CURRENT_UNITS || !(b.weekly as unknown[]).every((w) => Array.isArray(w) && w.length === 2 && typeof w[0] === 'string' && typeof w[1] === 'string'))) return 'weekly: inválido';
  if (action === 'close_apply' && (typeof b.expect !== 'string' || !/^[0-9a-f]{8}$/.test(b.expect))) return 'expect: falta la vista previa';
  return {
    action,
    plan_id: b.plan_id as number,
    week: b.week as number,
    sorting_version: b.sorting_version,
    units: b.units as CurrentRow[],
    weekly: b.weekly as [string, string][] | null,
    expect: action === 'close_apply' ? (b.expect as string) : undefined,
  };
}

/** ic_close_context() as returned by the database. */
export interface CloseContext {
  plan: { id: number; hub_slug: string; status: string; cycle_start: string; cycle_weeks: number };
  cfg: { done_ratio: number | string; late_window_days: number; workdays: number[]; moved_threshold: number };
  today: string;
  slots: { id: number; week: number; day: string; role: string; capacity: number | string; extra: boolean; units: [number, string, string, string, number | string, number, number | string, number | string, number][] }[];
  closed_weeks: number[];
  baseline: Record<string, string[]> | null;
}

/** ic_conf_for_plan() as returned by the database. */
export interface ConfForPlan {
  last_event_ts: string | null;
  last_local_date: string | null;
  last_import_at: string | null;
  who: [string, string | null][];
  rows: ConfRow[];
}

export const cycleEnd = (cycleStart: string, weeks: number) => new Date(Date.parse(`${cycleStart}T12:00:00Z`) + (weeks * 7 - 1) * 86_400_000).toISOString().slice(0, 10);

export function closeInput(req: CloseRequest, ctx: CloseContext, conf: ConfForPlan): CloseInput {
  const slots: CloseSlot[] = ctx.slots.map((s) => ({
    id: s.id,
    week: s.week,
    day: s.day,
    role: s.role,
    capacity: Number(s.capacity),
    extra: s.extra,
    units: s.units.map(([id, unitKey, unitKind, layer, load, skuCount, looseCount, positiveEst, walkRank]) => ({
      id, unitKey, unitKind, layer, load: Number(load), skuCount, looseCount: Number(looseCount), positiveEst: Number(positiveEst), walkRank,
    })),
  }));
  const units: CurrentUnit[] = req.units.map(([key, kind, skus, load, count, looseCount, positiveEst, walkRank]) => ({ key, kind, skus, load, count, looseCount, positiveEst, walkRank }));
  const who: Who[] = conf.who.map(([role, name]) => ({ role, name }));
  return {
    plan: { id: ctx.plan.id, status: ctx.plan.status, cycleStart: ctx.plan.cycle_start, cycleWeeks: ctx.plan.cycle_weeks, slots },
    week: req.week,
    today: ctx.today,
    cfg: { doneRatio: Number(ctx.cfg.done_ratio), lateWindowDays: ctx.cfg.late_window_days, workdays: ctx.cfg.workdays, movedThreshold: ctx.cfg.moved_threshold },
    events: conf.rows,
    who,
    dataThrough: conf.last_local_date,
    current: { sortingVersion: req.sorting_version, units },
    weeklyCandidates: req.weekly,
    baseline: ctx.baseline,
    closedWeeks: ctx.closed_weeks,
    roleOrder: WEEKLY_ROLE_ORDER,
  };
}

/** What the coordinator sees (the snapshot stays on the server). */
export function previewBody(r: CloseResult) {
  const { snapshot: _snapshot, ...rest } = r;
  return rest;
}

/** Arguments for ic_week_close_apply. */
export function applyPayload(planId: number, r: CloseResult, week: number) {
  return {
    plan_id: planId,
    week,
    sorting_version: r.sortingVersion,
    fingerprint: r.fingerprint,
    summary: { lines: r.lines, warnings: r.warnings, counts: r.counts },
    remove: r.remove.map((x) => ({ slot_unit_id: x.slotUnitId })),
    add: r.add.map((a) => ({
      slot_id: a.slotId, unit_key: a.unitKey, unit_kind: a.unitKind, layer: a.layer, load: a.load, sku_count: a.skuCount,
      loose_count: a.looseCount, positive_est: a.positiveEst, walk_rank: a.walkRank, origin: a.origin,
    })),
    unit_states: r.unitStates.map((u) => ({ unit_key: u.unitKey, skus_at_close: u.skusAtClose, skus_confirmed: u.skusConfirmed, skus_pending: u.skusPending, moved_in_after_visit: u.movedInAfterVisit })),
    snapshot: r.snapshot,
  };
}
