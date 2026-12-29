// Builds what ic-history saves: each day's result per person, with the same code Cumplimiento and Desempeño show.
// Run by scripts/registros.mjs (through Vite) after a daily file is loaded. historyDays is pure, tested.
import type { HistoryDay, HistoryPayload } from '../../../supabase/functions/_shared/history_handler';
import { completionOf, type Completion } from '../cumplimiento/stats';
import { fetchDeltas, type Deltas } from '../desempeno/deltas';
import { fetchHubConfig } from '../plan/inputs';
import { fetchPastPlanHeads, fetchPlan, type PlanRow } from '../plan/store';
import { loadTracking } from '../seguimiento/data';
import { syncServerNow } from '../sources/clock';
import { addDays } from '../time';

/** Days after a cycle ends in which its last days can still change. */
const KEEP_OPEN = 21;

export const cycleEndOf = (h: Pick<PlanRow, 'cycle_start' | 'cycle_weeks'>) => addDays(h.cycle_start, h.cycle_weeks * 7 - 1);

/** The cycles to save: the active one, and one that just ended. heads: newest first; a plan replaced by a newer one over the same days is left out. */
export function openCycles<T extends Pick<PlanRow, 'cycle_start' | 'cycle_weeks'>>(heads: T[], today: string): T[] {
  const out: T[] = [];
  for (const h of heads) {
    if (h.cycle_start > today || addDays(cycleEndOf(h), KEEP_OPEN) < today) continue;
    if (!out.some((x) => h.cycle_start <= cycleEndOf(x) && x.cycle_start <= cycleEndOf(h))) out.push(h);
  }
  return out;
}

export function historyDays(c: Pick<Completion, 'people' | 'others' | 'cycle' | 'through'>, d: Pick<Deltas, 'groups' | 'rows'>): HistoryDay[] {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const priced = d.groups.some((g) => Number(g.expected) > 0);
  const out = new Map<string, HistoryDay>();
  const at = (day: string, role: string) => {
    const k = `${day}|${role}`;
    return out.get(k) ?? out.set(k, { day, role, assigned: 0, done: 0, confirmed: 0, delta: priced ? 0 : null }).get(k)!;
  };
  for (const [role, days] of [...c.people.map((p) => [p.role, p.days] as const), ['extra', c.others] as const]) {
    for (const x of days) Object.assign(at(x.day, role), { assigned: r2(x.assigned), done: r2(x.done), confirmed: x.confirmed });
  }
  if (priced) {
    for (const [, day, role, , , , , money] of d.rows) {
      if (c.through === null || day < c.cycle.from || day > c.cycle.to || day > c.through) continue;
      const x = at(day, role);
      x.delta = r2(x.delta! + Math.abs(money ?? 0));
    }
  }
  return [...out.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.role < b.role ? -1 : 1));
}

/** One payload per open cycle of the hub. */
export async function buildHistory(hub: string, force = false): Promise<HistoryPayload[]> {
  const [today, { roles }, heads] = await Promise.all([syncServerNow(), fetchHubConfig(hub), fetchPastPlanHeads(hub)]);
  const out: HistoryPayload[] = [];
  for (const head of openCycles(heads, today)) {
    // A correction up to 7 days later takes its error out, also after the cycle.
    const last = addDays(cycleEndOf(head), 7);
    const [t, deltas] = await Promise.all([
      fetchPlan(head).then((plan) => loadTracking(hub, plan, roles, today)),
      fetchDeltas(hub, head.cycle_start, last < today ? last : today),
    ]);
    const days = historyDays(completionOf(t), deltas);
    if (days.length) out.push({ hub_slug: hub, cycle_no: head.cycle_no, cycle_start: head.cycle_start, cycle_weeks: head.cycle_weeks, force, days });
  }
  return out;
}
