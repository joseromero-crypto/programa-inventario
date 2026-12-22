// Desempeño › Comparar hubs: the same numbers for every hub, of the whole hub or of one position. Pure, tested.
import type { DeltaPart } from './deltas';
import type { DayCount } from './stats';

/** '' = the whole hub; 'extra' = the coordinators. */
export const onlyRole = <T extends DeltaPart>(d: T, role: string): T =>
  role ? { ...d, groups: d.groups.filter((g) => g.role === role), rows: d.rows.filter((r) => r[2] === role) } : d;

/** What everyone (or one position) confirmed per day, added up. */
export function sumDays(days: Map<string, DayCount[]>, role: string): DayCount[] {
  const out = new Map<string, number>();
  for (const [r, list] of days) if (!role || r === role) for (const { day, n } of list) out.set(day, (out.get(day) ?? 0) + n);
  return [...out].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, n]) => ({ day, n }));
}

/** Largest first, whatever its sign; the ones without a number last. Keeps the order on ties. */
export const ranked = <T>(list: T[], value: (x: T) => number | null): T[] =>
  [...list].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    return x === null || y === null ? Number(x === null) - Number(y === null) : Math.abs(y) - Math.abs(x);
  });

/** At most `size` at a time, so seven hubs don't hit the database at once. An error stays with its own item. */
export async function pooled<T, R>(list: T[], size: number, run: (x: T) => Promise<R>): Promise<(R | Error)[]> {
  const out: (R | Error)[] = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await run(list[i]!).catch((e) => (e instanceof Error ? e : new Error(String(e))));
    }
  }));
  return out;
}
