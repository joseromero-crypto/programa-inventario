// Desempeño (app spec, section 6, screen 4) and the recommended capacity (section 4). Pure, tested.
// What a person confirmed on a day = different SKUs with a confirmation from their login in Retool, zeros
// included. A worked day = a day with at least one. Days the data doesn't cover are left out, never zero.
import { addDays, isoWeekday } from '../time';
import type { TrackedVisit } from '../seguimiento/data';

export const WINDOW_DAYS = 28;

export interface DayCount { day: string; n: number }

/** The last 4 weeks up to yesterday, cut at the last day with data. null = no data in them. */
export function recentWindow(today: string, through: string | null): { from: string; to: string } | null {
  const from = addDays(today, -WINDOW_DAYS);
  const yesterday = addDays(today, -1);
  if (through === null || through < from) return null;
  return { from, to: through < yesterday ? through : yesterday };
}

/** Per role: the hub's workdays in the window, plus any other day they confirmed something. */
export function confirmedPerDay(a: {
  rows: readonly (readonly [string, string, number, ...unknown[]])[];
  who: readonly (readonly [string, string | null])[];
  roles: string[];
  workdays: number[];
  from: string;
  to: string;
}): Map<string, DayCount[]> {
  const seen = new Map<string, Map<string, Set<string>>>(a.roles.map((r) => [r, new Map()]));
  for (const [sku, day, w] of a.rows) {
    const days = day >= a.from && day <= a.to ? seen.get(a.who[w]?.[0] ?? '') : undefined;
    if (days) (days.get(day) ?? days.set(day, new Set()).get(day)!).add(sku);
  }
  return new Map([...seen].map(([role, days]) => {
    const out: DayCount[] = [];
    for (let d = a.from; d <= a.to; d = addDays(d, 1)) {
      const n = days.get(d)?.size ?? 0;
      if (n > 0 || a.workdays.includes(isoWeekday(d))) out.push({ day: d, n });
    }
    return [role, out];
  }));
}

/** The median of SKUs confirmed per worked day: what the person usually does, and the recommended capacity. */
export function perWorkedDay(days: DayCount[]): { perDay: number; worked: number } | null {
  const ns = days.map((d) => d.n).filter((n) => n > 0).sort((x, y) => x - y);
  if (ns.length === 0) return null;
  const m = ns.length >> 1;
  return { perDay: Math.round(ns.length % 2 ? ns[m]! : (ns[m - 1]! + ns[m]!) / 2), worked: ns.length };
}

/** Planned racks whose day already has data. onTime + late + other + pending = racks. */
export interface PlanStats {
  racks: number;
  onTime: number;
  late: number; // confirmed after its day
  other: number; // confirmed by another role or a coordinator
  pending: number;
  products: number; // expected with stock on those racks
  confirmed: number; // of them, confirmed by the assigned person
}

const empty = (): PlanStats => ({ racks: 0, onTime: 0, late: 0, other: 0, pending: 0, products: 0, confirmed: 0 });

type Visit = Pick<TrackedVisit, 'result'> & { slot: Pick<TrackedVisit['slot'], 'day' | 'week' | 'role' | 'extra'>; unit: Pick<TrackedVisit['unit'], 'unitKey' | 'positiveEst'> };

export function planStats(visits: Visit[], today: string, through: string | null): { total: PlanStats; byRole: Map<string, PlanStats> } {
  const byRole = new Map<string, PlanStats>();
  // A location done in parts (the cold room's halves) lists all its SKUs each time: count them once.
  const parts = new Map<string, { role: string; est: number; confirmed: number }>();
  for (const { slot, unit, result } of visits) {
    if (slot.extra || result.removed || through === null || slot.day > through || slot.day >= today) continue;
    const s = byRole.get(slot.role) ?? byRole.set(slot.role, empty()).get(slot.role)!;
    s.racks++;
    s[result.status === 'done' ? 'onTime' : result.status === 'overdue' ? 'pending' : result.status]++;
    const key = `${slot.week}|${slot.role}|${unit.unitKey.replace(/ parte \d$/, '')}`;
    const p = parts.get(key) ?? parts.set(key, { role: slot.role, est: 0, confirmed: 0 }).get(key)!;
    p.est += unit.positiveEst;
    p.confirmed = Math.max(p.confirmed, result.byRole);
  }
  for (const p of parts.values()) {
    const s = byRole.get(p.role)!;
    s.products += p.est;
    s.confirmed += Math.min(p.confirmed, p.est);
  }
  const total = empty();
  for (const s of byRole.values()) {
    s.products = Math.round(s.products);
    s.confirmed = Math.round(s.confirmed);
    for (const k of Object.keys(total) as (keyof PlanStats)[]) total[k] += s[k];
  }
  return { total, byRole };
}
