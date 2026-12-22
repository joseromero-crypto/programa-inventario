// What confirmations found against the system (ic_deltas: daily files and Masterview prices). The sums are pure, tested.
import { supabase } from '../supabase';

export interface DeltaSum {
  n: number; // confirmations
  diff: number; // how many found a difference
  more_money: number; // found more than the system said; both positive
  less_money: number;
  expected: number; // $ the system had in what was confirmed
  no_price: number; // differences without a price: not in the $
}
export type DeltaCat = 'fyv' | 'carnes' | 'abarrotes' | null;
/** One person in one category. */
export interface DeltaGroup extends DeltaSum { role: string; name: string | null; cat: DeltaCat }
export interface DeltaHalf { day: string; role: string; who: string | null; delta: number; money: number; note: string | null }
export interface DeltaTop extends DeltaHalf { sku: string; name: string; unit: 'kg' | 'pz' }
/** An error and its correction: outside every total. */
export interface DeltaFixed { sku: string; name: string; unit: 'kg' | 'pz'; halves: [DeltaHalf, DeltaHalf] }
export interface Deltas { days: number; first: string | null; groups: DeltaGroup[]; top: DeltaTop[]; fixed: DeltaFixed[] }

export async function fetchDeltas(hub: string, from: string, to: string): Promise<Deltas> {
  const { data, error } = await supabase.rpc('ic_deltas', { p_hub: hub, p_from: from, p_to: to });
  if (error) throw new Error(error.message);
  return data as Deltas;
}

export function totalDeltas(list: DeltaSum[]): DeltaSum {
  const t: DeltaSum = { n: 0, diff: 0, more_money: 0, less_money: 0, expected: 0, no_price: 0 };
  for (const p of list) for (const k of Object.keys(t) as (keyof DeltaSum)[]) t[k] += Number(p[k]);
  return t;
}

/** The groups added up by person or by category, in the order they first appear. */
export function deltasBy<K extends string | null>(list: DeltaGroup[], key: (g: DeltaGroup) => K): { key: K; groups: DeltaGroup[]; sum: DeltaSum }[] {
  const m = new Map<K, DeltaGroup[]>();
  for (const g of list) m.set(key(g), [...(m.get(key(g)) ?? []), g]);
  return [...m].map(([k, groups]) => ({ key: k, groups, sum: totalDeltas(groups) }));
}

/** $ of the differences, absolute, over the $ expected. null = nothing with a price to compare. */
export const deltaShare = (s: DeltaSum): number | null => (s.expected > 0 ? (s.more_money + s.less_money) / s.expected : null);

export interface DeltaLine { key: 'more' | 'less' | 'all' | 'net'; share: number | null; money: number }

/** Positive, negative, both added up (absolute) and the net, in $ and over the $ expected. */
export function deltaLines(s: DeltaSum): DeltaLine[] {
  const line = (key: DeltaLine['key'], money: number): DeltaLine => ({ key, money, share: s.expected > 0 ? money / s.expected : null });
  return [line('more', s.more_money), line('less', -s.less_money), line('all', s.more_money + s.less_money), line('net', s.more_money - s.less_money)];
}
