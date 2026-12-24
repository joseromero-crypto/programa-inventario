// Cumplimiento (Jose, 2026-12-22): is each person doing their task, counted in products, by day, by week and in the cycle.
// Pure, tested. Two numbers per person and day:
//   confirmed  different products their login confirmed in Retool that day, on any rack, zeros included (the work done);
//   done / assigned  of the products expected with stock on the racks the plan gave them that day, how many they confirmed
//            themselves, from the Monday of that week up to the late window. Zeros don't count here, as in Seguimiento.
// Weeks and the cycle are the sum of their days, so a product confirmed on two days counts twice in `confirmed`.
// `days` has only the days the data covers: a day without its file is never a miss. `planned` has the whole cycle, to compare
// what is done so far with all that was assigned; products done ahead of their day (same week) already count there.
// The bloque extra is left out, as in Desempeño.
import type { Tracking } from '../seguimiento/data';
import { addDays } from '../time';

export interface RackLine {
  key: string;
  assigned: number;
  done: number;
  /** The rack reached its goal thanks to someone else. */
  byOther: boolean;
}
export interface DayLine { day: string; confirmed: number; assigned: number; done: number; racks: RackLine[] }
export interface Sum { confirmed: number; assigned: number; done: number }
/** 'none' = nothing assigned. */
export type Verdict = 'met' | 'short' | 'none';

export interface PersonLine {
  role: string;
  label: string;
  /** Days with data that had racks or confirmations, in order. */
  days: DayLine[];
  /** Every day of the cycle that has racks or confirmations, also those to come. */
  planned: DayLine[];
  /** Products assigned in the whole cycle, past and to come. */
  cycleAssigned: number;
}

export interface Completion {
  /** The last day the data covers, never after today. null = no data yet. */
  through: string | null;
  cycle: { from: string; to: string };
  people: PersonLine[];
  /** Coordinators' and other logins' confirmations: they have no racks of their own. */
  others: DayLine[];
  goal: number;
}

const base = (key: string) => key.replace(/ parte \d$/, '');

export function completionOf(t: Pick<Tracking, 'plan' | 'roles' | 'who' | 'visits' | 'dataThrough' | 'today' | 'cycleEnd' | 'thresholds' | 'conf'>): Completion {
  const start = t.plan.cycleStart;
  const through = t.dataThrough === null ? '' : t.dataThrough < t.today ? t.dataThrough : t.today;
  const covered = (d: string) => d >= start && d <= t.cycleEnd && d <= through;

  // Different products per person and day.
  const seen = new Map<string, Set<string>>();
  for (const [sku, day, w] of t.conf) {
    if (!covered(day)) continue;
    const k = `${t.who[w]?.role ?? 'extra'}|${day}`;
    (seen.get(k) ?? seen.set(k, new Set()).get(k)!).add(sku);
  }

  // A place done in parts in a week (the cold room's halves) lists all its products each time: what was confirmed fills
  // its parts in order, so nothing counts twice.
  const visits = t.visits.filter((v) => !v.slot.extra && !v.result.removed).sort((a, b) => (a.slot.day < b.slot.day ? -1 : a.slot.day > b.slot.day ? 1 : a.unit.walkRank - b.unit.walkRank));
  const partOf = (v: (typeof visits)[number]) => `${v.slot.week}|${v.slot.role}|${base(v.unit.unitKey)}`;
  const left = new Map<string, number>();
  for (const v of visits) left.set(partOf(v), Math.max(left.get(partOf(v)) ?? 0, v.result.byRole));

  const cycleAssigned = new Map<string, number>();
  const racks = new Map<string, RackLine[]>();
  for (const v of visits) {
    const { role, day } = v.slot;
    cycleAssigned.set(role, (cycleAssigned.get(role) ?? 0) + v.unit.positiveEst);
    const n = left.get(partOf(v))!;
    const done = Math.min(n, v.unit.positiveEst);
    left.set(partOf(v), n - done);
    const k = `${role}|${day}`;
    (racks.get(k) ?? racks.set(k, []).get(k)!).push({ key: v.unit.unitKey, assigned: v.unit.positiveEst, done, byOther: v.result.status === 'other' });
  }

  const lines = (role: string): DayLine[] => {
    const out: DayLine[] = [];
    for (let d = start; d <= t.cycleEnd; d = addDays(d, 1)) {
      const list = racks.get(`${role}|${d}`) ?? [];
      const confirmed = seen.get(`${role}|${d}`)?.size ?? 0;
      if (list.length || confirmed) out.push({ day: d, confirmed, assigned: list.reduce((n, r) => n + r.assigned, 0), done: list.reduce((n, r) => n + r.done, 0), racks: list });
    }
    return out;
  };

  const people = t.roles.map((r): PersonLine => {
    const planned = lines(r.role_key);
    return { role: r.role_key, label: r.label, days: planned.filter((d) => covered(d.day)), planned, cycleAssigned: Math.round(cycleAssigned.get(r.role_key) ?? 0) };
  }).filter((p) => p.cycleAssigned > 0 || p.days.length > 0);
  return {
    through: through === '' ? null : through,
    cycle: { from: start, to: t.cycleEnd },
    people,
    others: lines('extra'),
    goal: Number(t.thresholds.done_ratio),
  };
}

/** The days between two dates added up; without dates, all of them. */
export function sumOf(days: DayLine[], range?: { from: string; to: string }): Sum {
  const s = { confirmed: 0, assigned: 0, done: 0 };
  for (const d of days) {
    if (range && (d.day < range.from || d.day > range.to)) continue;
    s.confirmed += d.confirmed;
    s.assigned += d.assigned;
    s.done += d.done;
  }
  return { confirmed: s.confirmed, assigned: Math.round(s.assigned), done: Math.round(s.done) };
}

export const addSums = (list: Sum[]): Sum => list.reduce((a, b) => ({ confirmed: a.confirmed + b.confirmed, assigned: a.assigned + b.assigned, done: a.done + b.done }), { confirmed: 0, assigned: 0, done: 0 });

/** Did their task: at least the hub's goal (80%) of what was assigned. */
export const verdictOf = (s: Pick<Sum, 'assigned' | 'done'>, goal: number): Verdict => (s.assigned <= 0 ? 'none' : s.done >= goal * s.assigned - 1e-9 ? 'met' : 'short');
