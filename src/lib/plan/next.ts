// The next cycle: when it starts, what it carries over from the one that ends, and what the morning script does each
// day (scripts/registros.mjs ciclo). The rules are pure (tested); buildDraft does the reads.
import { generate } from '../../generator';
import type { Plan } from '../../generator/types';
import { fetchConf } from '../seguimiento/data';
import { addDays, daysBetween, mondayOf } from '../time';
import type { DraftPayload } from '../../../supabase/functions/_shared/plan_admin';
import { loadGeneratorInput } from './inputs';
import { toDraftPayload } from './model';
import type { PlanRow } from './store';

type Head = Pick<PlanRow, 'cycle_start' | 'cycle_weeks'>;

/** Days before the cycle's last day (a Sunday) in which its next plan is prepared: from Friday on. */
const PREPARE = 2;
/** The confirmations' RPC answers 70 days at most. */
const LOOK_BACK = 69;

export const lastDayOf = (h: Head) => addDays(h.cycle_start, h.cycle_weeks * 7 - 1);

/** The Monday a plan generated today starts: in the active cycle's last week, the one after it; else this week's. */
export function nextStart(active: Head | null, today: string): string {
  if (active) {
    const last = lastDayOf(active);
    if (today <= last && daysBetween(today, last) < 7) return addDays(last, 1);
  }
  return mondayOf(today);
}

export type Step = 'wait' | 'prepare' | 'activate';

/**
 * What the hub needs today. From Friday the next plan is saved as a draft, so there are days to look at it; it starts on the
 * cycle's last day (Sunday), and on any later day if the computer was off. A draft that already starts there is never
 * generated again: it may have changes made by hand. An edit of the active plan is left alone until the cycle is over.
 */
export function cycleStep(active: Head | null, draft: (Head & { params: Record<string, unknown> }) | null, today: string): Step {
  if (!active) return 'wait'; // a hub's first plan is always activated by a person
  const last = lastDayOf(active);
  if (today < addDays(last, -PREPARE)) return 'wait';
  const isEdit = draft !== null && draft.params.edit_of !== undefined;
  const ready = draft !== null && !isEdit && draft.cycle_start > last && lastDayOf(draft) >= today;
  if (today >= last) return ready ? 'activate' : 'prepare';
  return ready || isEdit ? 'wait' : 'prepare';
}

/** Products with stock that nobody confirmed since the cycle began. */
export function pendingSkus(stock: Record<string, number>, rows: readonly (readonly [string, ...unknown[]])[]): string[] {
  const seen = new Set(rows.map((r) => r[0]));
  return Object.keys(stock).filter((sku) => stock[sku]! > 0 && !seen.has(sku)).sort();
}

/** Least share of the products with stock a plan has to visit. In the 7 hubs it was 0.94 or more (2026-12-29). */
const MIN_COVERED = 0.85;

/** A sorting uploaded with a filter loses whole aisles: that plan is never saved by the script. '' or why not. */
export function planProblem(plan: Pick<Plan, 'units' | 'slots'>, stock: Record<string, number>): string {
  const visited = new Set(plan.slots.flatMap((s) => s.items.map((i) => i.unitKey)));
  const skus = new Set(plan.units.filter((u) => visited.has(u.key)).flatMap((u) => u.skus.map((k) => k.sku)));
  const all = Object.keys(stock).filter((k) => stock[k]! > 0);
  const n = all.filter((k) => skus.has(k)).length;
  if (all.length > 0 && n >= all.length * MIN_COVERED) return '';
  return `el plan solo visita ${n} de ${all.length} productos con stock: revisa que el sorting del hub esté completo`;
}

/** Generates the hub's next plan from today's sorting, stock and configuration. Saves nothing. */
export async function buildDraft(hubSlug: string, active: Head | null, today: string): Promise<{ payload: DraftPayload; problem: string }> {
  const back = addDays(today, -LOOK_BACK);
  const from = active && active.cycle_start > back ? active.cycle_start : back;
  const [loaded, conf] = await Promise.all([loadGeneratorInput(hubSlug), active && active.cycle_start <= today ? fetchConf(hubSlug, from, today) : null]);
  if (loaded.counts.sorting === 0 || loaded.counts.products === 0) throw new Error('El hub no tiene sorting o Masterview: no se puede generar el plan.');
  const pending = conf ? pendingSkus(loaded.input.stock, conf.rows) : [];
  const plan = generate({ ...loaded.input, cycleStart: nextStart(active, today), pending });
  const payload = toDraftPayload(plan, loaded.input.hub.walkingOrder, {
    sorting_updated_at: loaded.sortingVersion,
    anchor_monday: loaded.input.anchorMonday,
    sizing_basis: loaded.input.hub.sizingBasis,
    counts: loaded.counts,
    pending: pending.length,
  });
  return { payload, problem: planProblem(plan, loaded.input.stock) };
}
