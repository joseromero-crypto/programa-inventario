// What confirmations found against the system (ic_deltas: daily files and Masterview prices). Everything after the fetch is pure, tested.
import { supabase } from '../supabase';

export type DeltaCat = 'fyv' | 'carnes' | 'abarrotes' | null;
export type DeltaMode = 'money' | 'qty';
/** What one person confirmed in one category. expected = what the system had in it. */
export interface DeltaGroup { role: string; name: string | null; cat: DeltaCat; n: number; expected: number; expected_qty: number }
/** [sku, day, role, name, category, delta, 1 = kg, $ (null = no price), note] */
export type DeltaRow = [string, string, string, string | null, DeltaCat, number, 0 | 1, number | null, string | null];
export interface DeltaHalf { day: string; role: string; who: string | null; delta: number; money: number | null; note: string | null }
/** An error and its correction: outside every total. */
export interface DeltaFixed { sku: string; name: string; unit: 'kg' | 'pz'; halves: [DeltaHalf, DeltaHalf] }
export interface Deltas { days: number; first: string | null; groups: DeltaGroup[]; rows: DeltaRow[]; names: Record<string, string>; fixed: DeltaFixed[] }

export async function fetchDeltas(hub: string, from: string, to: string): Promise<Deltas> {
  const { data, error } = await supabase.rpc('ic_deltas', { p_hub: hub, p_from: from, p_to: to });
  if (error) throw new Error(error.message);
  if (!Array.isArray((data as Deltas | null)?.rows)) throw new Error('Falta la migración 0020 en Supabase.');
  return data as Deltas;
}

/** Weeks that aren't in a row come one by one. */
export function mergeDeltas(list: Deltas[]): Deltas {
  return {
    days: list.reduce((n, d) => n + d.days, 0),
    first: list.map((d) => d.first).filter((d) => d !== null).sort()[0] ?? null,
    groups: list.flatMap((d) => d.groups),
    rows: list.flatMap((d) => d.rows),
    names: Object.assign({}, ...list.map((d) => d.names)) as Record<string, string>,
    fixed: list.flatMap((d) => d.fixed),
  };
}

export type DeltaPart = Pick<Deltas, 'groups' | 'rows'>;

const person = (role: string, name: string | null) => `${role}|${name ?? ''}`;

/** The same numbers split by person or by category. */
export function splitDeltas(d: DeltaPart, by: 'person' | 'cat'): { role: string; name: string | null; cat: DeltaCat; part: DeltaPart }[] {
  const parts = new Map<string, { role: string; name: string | null; cat: DeltaCat; part: DeltaPart }>();
  for (const g of d.groups) {
    const k = by === 'cat' ? String(g.cat) : person(g.role, g.name);
    (parts.get(k) ?? parts.set(k, { role: g.role, name: g.name, cat: g.cat, part: { groups: [], rows: [] } }).get(k)!).part.groups.push(g);
  }
  for (const r of d.rows) parts.get(by === 'cat' ? String(r[4]) : person(r[2], r[3]))?.part.rows.push(r);
  return [...parts.values()];
}

/** Under 0.1 kg isn't counted as a confirmation with a difference: weighed products are almost never exact. */
const differs = (r: DeltaRow) => !r[6] || Math.abs(r[5]) >= 0.1;

export interface DeltaCount { n: number; diff: number; noPrice: number }
export function countDeltas(d: DeltaPart): DeltaCount {
  const real = d.rows.filter(differs);
  return { n: d.groups.reduce((t, g) => t + Number(g.n), 0), diff: real.length, noPrice: real.filter((r) => r[7] === null).length };
}

const amount = (r: DeltaRow, mode: DeltaMode) => (mode === 'money' ? r[7] ?? 0 : r[5]);

/** share = of what the system expected; null = nothing to compare with. pz and kg are only for the pieces view, apart. */
export interface DeltaLine { key: 'more' | 'less' | 'all' | 'net'; share: number | null; money: number; pz: number; kg: number }

/** Positive, negative, both added up (absolute) and the net. In pieces, the share counts a kilo as one piece. */
export function deltaLines(d: DeltaPart, mode: DeltaMode): DeltaLine[] {
  const expected = d.groups.reduce((t, g) => t + Number(mode === 'money' ? g.expected : g.expected_qty), 0);
  const line = (key: DeltaLine['key'], of: (n: number) => number): DeltaLine => {
    let money = 0, pz = 0, kg = 0;
    for (const r of d.rows) {
      money += of(r[7] ?? 0);
      if (r[6]) kg += of(r[5]);
      else pz += of(r[5]);
    }
    return { key, money, pz, kg, share: expected > 0 ? (mode === 'money' ? money : pz + kg) / expected : null };
  };
  return [line('more', (n) => Math.max(n, 0)), line('less', (n) => Math.min(n, 0)), line('all', Math.abs), line('net', (n) => n)];
}

/** The largest differences behind a line, in the chosen unit. */
export function topDeltas(d: DeltaPart, key: DeltaLine['key'], mode: DeltaMode, max = 5): DeltaRow[] {
  return d.rows.filter((r) => (key === 'more' ? amount(r, mode) > 0 : key === 'less' ? amount(r, mode) < 0 : amount(r, mode) !== 0))
    .sort((a, b) => Math.abs(amount(b, mode)) - Math.abs(amount(a, mode))).slice(0, max);
}
