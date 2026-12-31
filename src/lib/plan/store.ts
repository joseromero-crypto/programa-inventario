// Reads saved plans (anon may SELECT ic_plans / ic_slots / ic_slot_units) and writes through ic-admin.
import type { PriorityPick, PriorityRule, RoleKey } from '../../generator/types';
import type { LocationRule } from '../locationRules';
import type { ConfigAction } from '../../../supabase/functions/_shared/config_admin';
import type { Layout } from '../../../supabase/functions/_shared/layout';
import type { AdminAction, DraftPayload } from '../../../supabase/functions/_shared/plan_admin';
import { supabase } from '../supabase';
import type { CloseResult } from '../../../supabase/functions/_shared/week_close';
import type { CurrentRow } from '../../../supabase/functions/_shared/close_admin';
import { editOf } from './edit';
import { byWalk, type StoredReport, type ViewPlan, type ViewSlot } from './model';

const PAGE = 1000;

export interface PlanRow {
  id: number; hub_slug: string; cycle_no: number; cycle_start: string; cycle_weeks: number; status: 'draft' | 'active' | 'closed';
  generator_version: string; report: StoredReport; params: Record<string, unknown>; created_at: string; activated_at: string | null;
}
interface SlotRow { id: number; week: number; global_week: number; day: string; capacity: number; extra: boolean; notes: string[]; ic_roles: { role_key: RoleKey } }
interface UnitRow { id: number; slot_id: number; unit_key: string; unit_kind: ViewSlot['units'][number]['unitKind']; layer: ViewSlot['units'][number]['layer']; load: number; sku_count: number; loose_count: number; positive_est: number; walk_rank: number; origin: string; copied_from?: number | null; added_at?: string }

async function all<T>(q: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await q(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = data as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

const PLAN_COLS = 'id, hub_slug, cycle_no, cycle_start, cycle_weeks, status, generator_version, report, params, created_at, activated_at';

/** The hub's draft and active plan headers (no slots). */
export async function fetchPlanHeads(hubSlug: string): Promise<{ draft: PlanRow | null; active: PlanRow | null }> {
  const { data, error } = await supabase.from('ic_plans').select(PLAN_COLS).eq('hub_slug', hubSlug).in('status', ['draft', 'active']).order('id', { ascending: false });
  if (error) throw new Error(error.message);
  const rows = data as PlanRow[];
  return { draft: rows.find((p) => p.status === 'draft') ?? null, active: rows.find((p) => p.status === 'active') ?? null };
}

export async function fetchActivePlanHead(hubSlug: string): Promise<PlanRow | null> {
  return (await fetchPlanHeads(hubSlug)).active;
}

/** The hub's active and closed plans, newest first (never drafts). */
export async function fetchPastPlanHeads(hubSlug: string): Promise<PlanRow[]> {
  const { data, error } = await supabase.from('ic_plans').select(PLAN_COLS).eq('hub_slug', hubSlug).in('status', ['active', 'closed']).order('id', { ascending: false }).limit(10);
  if (error) throw new Error(error.message);
  return data as PlanRow[];
}

/** A saved plan with its slots and locations. `days` limits the slots read. */
export async function fetchPlan(head: PlanRow, days?: string[]): Promise<ViewPlan> {
  const slots = await all<SlotRow>((a, b) => {
    let q = supabase.from('ic_slots').select('id, week, global_week, day, capacity, extra, notes, ic_roles!inner(role_key)').eq('plan_id', head.id);
    if (days) q = q.in('day', days);
    return q.order('id').range(a, b);
  });
  const editing = editOf(head) !== null;
  const cols = `id, slot_id, unit_key, unit_kind, layer, load, sku_count, loose_count, positive_est, walk_rank, origin${editing ? ', copied_from, added_at' : ''}`;
  const since = Date.parse(head.created_at);
  const ids = slots.map((s) => s.id);
  const units = ids.length === 0 ? [] : await all<UnitRow>((a, b) => {
    let q = supabase.from('ic_slot_units').select(cols).eq('plan_id', head.id);
    if (days) q = q.in('slot_id', ids);
    return q.order('id').range(a, b);
  });
  const bySlot = new Map<number, UnitRow[]>();
  for (const u of units) (bySlot.get(u.slot_id) ?? bySlot.set(u.slot_id, []).get(u.slot_id)!).push(u);

  return {
    id: head.id,
    status: head.status,
    hubSlug: head.hub_slug,
    cycleNo: head.cycle_no,
    cycleStart: head.cycle_start,
    cycleWeeks: head.cycle_weeks,
    generatorVersion: head.generator_version,
    report: head.report,
    params: head.params,
    createdAt: head.created_at,
    activatedAt: head.activated_at,
    slots: slots
      .map((s): ViewSlot => ({
        week: s.week,
        globalWeek: s.global_week,
        day: s.day,
        role: s.ic_roles.role_key,
        capacity: Number(s.capacity),
        extra: s.extra,
        notes: s.notes ?? [],
        units: (bySlot.get(s.id) ?? [])
          .map((u) => ({
            id: u.id, unitKey: u.unit_key, unitKind: u.unit_kind, layer: u.layer, load: Number(u.load), skuCount: u.sku_count,
            looseCount: Number(u.loose_count), positiveEst: Number(u.positive_est), walkRank: u.walk_rank, moved: u.origin === 'coordinator', ...(u.origin === 'auto_new_unit' ? { auto: true } : {}),
            // Moved after the copy was made: what publishing would change.
            ...(editing && u.copied_from && Date.parse(u.added_at ?? '') > since ? { movedFrom: u.copied_from } : {}),
          }))
          .sort(byWalk),
      }))
      .sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : 0) || Number(x.extra) - Number(y.extra)),
  };
}

// ───────────── writes (ic-admin, PIN per action, never stored) ─────────────

export class AdminError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function admin<T>(pin: string, body: AdminAction | ConfigAction): Promise<T> {
  const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/ic-admin`;
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-pin': pin }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new AdminError('Sin respuesta del servidor. Intenta de nuevo.', 0);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new AdminError(data.error ?? `Error ${res.status}`, res.status);
  return data as T;
}

/** Throws unless it is the admin PIN. */
export const checkAdminPin = (pin: string) => admin<{ ok: true }>(pin, { action: 'ping' });
export const saveDraft = (pin: string, plan: DraftPayload) => admin<{ plan_id: number; cycle_no: number; slots: number; units: number; replaced_drafts: number }>(pin, { action: 'save_draft', plan });
export const importProgram = (pin: string, plan: DraftPayload) => admin<{ plan_id: number; cycle_no: number; previous_plan: number | null; slots: number; units: number }>(pin, { action: 'import_program', plan });
export const moveUnit = (pin: string, plan_id: number, slot_unit_id: number, day: string, role: RoleKey) => admin<{ ok: true; unit_key: string }>(pin, { action: 'move', plan_id, slot_unit_id, day, role });
export const activatePlan = (pin: string, plan_id: number) => admin<{ ok: true; previous_plan: number | null }>(pin, { action: 'activate', plan_id });

/** Throws unless the PIN is the admin's or this hub's. It opens the hub's drafts on screen. */
export const checkHubPin = (pin: string, hub_slug: string) => admin<{ ok: true }>(pin, { action: 'unlock', hub_slug });
export const startEdit = (pin: string, plan_id: number, replace: boolean) => admin<{ plan_id: number }>(pin, { action: 'edit_start', plan_id, replace });
export const publishEdit = (pin: string, plan_id: number) => admin<{ ok: true; moved: number; skipped: { unit_key: string }[] }>(pin, { action: 'edit_publish', plan_id });
export const discardEdit = (pin: string, plan_id: number) => admin<{ ok: true }>(pin, { action: 'edit_discard', plan_id });

// ───────────── configuration (admin PIN; the schedule also with the hub's own PIN) ─────────────

export const savePriorities = (pin: string, hub_slug: string, rules: PriorityRule[], picks: PriorityPick[]) =>
  admin<{ ok: true }>(pin, { action: 'save_priorities', hub_slug, rules: rules.map((r) => ({ level: r.level, tiers: r.tiers, max_days: r.maxDays, suppliers: r.suppliers })), picks });
export const copyPriorities = (pin: string, hub_slug: string, to: string[]) => admin<{ ok: true }>(pin, { action: 'copy_priorities', hub_slug, to });
export const saveSchedule = (pin: string, hub_slug: string, s: Omit<Extract<ConfigAction, { action: 'save_schedule' }>, 'action' | 'hub_slug'>) =>
  admin<{ ok: true }>(pin, { action: 'save_schedule', hub_slug, ...s });
export const saveLocationRules = (pin: string, hub_slug: string, rules: LocationRule[]) =>
  admin<{ ok: true }>(pin, { action: 'save_location_rules', hub_slug, rules: rules.map((r) => ({ priority: r.priority, match_regex: r.match_regex, normalize_to: r.normalize_to, kind: r.kind, group_label: r.group_label, note: r.note ?? null, active: r.active, category: r.category ?? null })) });
export const setHubPin = (pin: string, hub_slug: string, value: string | null) => admin<{ ok: true }>(pin, { action: 'set_hub_pin', hub_slug, pin: value });

export const solveFlag = (pin: string, hub_slug: string, id: number) => admin<{ ok: true }>(pin, { action: 'solve_flag', hub_slug, id });

export const saveLayout = (pin: string, hub_slug: string, base_version: number, layout: Layout) => admin<{ ok: true; version: number }>(pin, { action: 'save_layout', hub_slug, base_version, layout });

/** hub_slug → when its coordinator PIN was set. Hubs without one are absent. */
export async function fetchPinStatus(): Promise<Record<string, string>> {
  const { data, error } = await supabase.rpc('ic_hub_pin_status');
  if (error) throw new Error(error.message);
  return data as Record<string, string>;
}

// ───────────── weekly close (ic-admin computes and applies; the PIN is asked each time) ─────────────

export type ClosePreview = Omit<CloseResult, 'snapshot'>;
export interface CloseRequestBody { plan_id: number; week: number; sorting_version: string; units: CurrentRow[]; weekly: [string, string][] | null }

export const closePreview = (pin: string, req: CloseRequestBody) => admin<ClosePreview>(pin, { action: 'close_preview', ...req } as unknown as AdminAction);
export const closeApply = (pin: string, req: CloseRequestBody, expect: string) => admin<{ ok: true; week: number; added: number; removed: number }>(pin, { action: 'close_apply', ...req, expect } as unknown as AdminAction);

export interface WeekCloseRow { week: number; closed_at: string; summary: { lines?: string[]; warnings?: string[] } }
export async function fetchCloses(planId: number): Promise<WeekCloseRow[]> {
  const { data, error } = await supabase.from('ic_week_closes').select('week, closed_at, summary').eq('plan_id', planId).order('week');
  if (error) throw new Error(error.message);
  return data as WeekCloseRow[];
}
