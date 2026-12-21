// "Editar plan activo": what a draft copied from the active plan changes. Pure, tested. The server applies the
// same rule when publishing (ic_plan_edit_publish, 0015): a day that already passed is never rewritten.
import type { ViewPlan } from './model';

/** The active plan this draft edits; null = a draft of its own. */
export function editOf(p: Pick<ViewPlan, 'params'> | null): number | null {
  const v = p?.params?.edit_of;
  return typeof v === 'number' ? v : null;
}

export interface PlanChange {
  unitKey: string;
  from: { day: string; role: string };
  to: { day: string; role: string };
  /** False when one of its days passed before publishing. */
  applies: boolean;
}

export function planChanges(active: ViewPlan, draft: ViewPlan, today: string): PlanChange[] {
  const now = new Map(active.slots.flatMap((s) => s.units.map((u) => [u.id, s] as const)));
  return draft.slots.filter((s) => !s.extra).flatMap((to) => to.units.flatMap((u): PlanChange[] => {
    const from = u.movedFrom == null ? undefined : now.get(u.movedFrom);
    if (!from || (from.day === to.day && from.role === to.role && !from.extra)) return [];
    return [{ unitKey: u.unitKey, from: { day: from.day, role: from.role }, to: { day: to.day, role: to.role }, applies: from.day >= today && to.day >= today }];
  }));
}
