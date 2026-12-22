// What confirmations found against the system (ic_deltas). percent and total are pure, tested.
import { supabase } from '../supabase';

export interface DeltaSum {
  n: number; // confirmations
  more: number; // found more than the system said
  less: number;
  more_money: number; // both positive
  less_money: number;
  no_price: number; // differences without a price: not in the $
}
export interface DeltaPerson extends DeltaSum { role: string; name: string | null }
export interface DeltaTop { sku: string; name: string; day: string; role: string; who: string | null; delta: number; unit: 'kg' | 'pz'; money: number }
export interface Deltas { people: DeltaPerson[]; top: DeltaTop[] }

export async function fetchDeltas(hub: string, from: string, to: string): Promise<Deltas> {
  const { data, error } = await supabase.rpc('ic_deltas', { p_hub: hub, p_from: from, p_to: to });
  if (error) throw new Error(error.message);
  return data as Deltas;
}

export function totalDeltas(list: DeltaSum[]): DeltaSum {
  const t: DeltaSum = { n: 0, more: 0, less: 0, more_money: 0, less_money: 0, no_price: 0 };
  for (const p of list) for (const k of Object.keys(t) as (keyof DeltaSum)[]) t[k] += Number(p[k]);
  return t;
}

export interface DeltaLine { key: 'more' | 'less' | 'all' | 'net'; share: number | null; money: number }

/** Positive, negative, both added up (absolute) and the net. Shares are of all the confirmations; the net has none. */
export function deltaLines(s: DeltaSum): DeltaLine[] {
  const share = (n: number) => (s.n ? n / s.n : 0);
  return [
    { key: 'more', share: share(s.more), money: s.more_money },
    { key: 'less', share: share(s.less), money: -s.less_money },
    { key: 'all', share: share(s.more + s.less), money: s.more_money + s.less_money },
    { key: 'net', share: null, money: s.more_money - s.less_money },
  ];
}
