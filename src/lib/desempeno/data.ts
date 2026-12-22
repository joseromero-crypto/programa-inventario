// Reads the hub's confirmations (roles only, never e-mails) of some days, or of the last 4 weeks, for Desempeño
// and the recommended capacity.
import { supabase } from '../supabase';
import { fetchConf, type ConfData } from '../seguimiento/data';
import { addDays } from '../time';
import { fetchDeltas, mergeDeltas, type Deltas } from './deltas';
import { deskUse, type DeskUse } from './desk';
import type { Range } from './period';
import { WINDOW_DAYS, confirmedPerDay, cutAtData, type DayCount } from './stats';

/** ranges = the days asked for that have data; through = the hub's last day with data. */
export interface Recent { through: string | null; ranges: Range[]; days: Map<string, DayCount[]>; who: ConfData['who']; desk: DeskUse[] }

export async function fetchRecent(hubSlug: string, roles: string[], workdays: number[], today: string, asked: Range[] = [{ from: addDays(today, -WINDOW_DAYS), to: addDays(today, -1) }]): Promise<Recent> {
  const conf = await fetchConf(hubSlug, asked[0]!.from, asked[asked.length - 1]!.to);
  const ranges = asked.flatMap((r) => cutAtData(r, conf.last_local_date) ?? []);
  const rows = conf.rows.filter((r) => ranges.some((x) => r[1] >= x.from && r[1] <= x.to));
  const days = new Map<string, DayCount[]>(roles.map((r) => [r, []]));
  for (const x of ranges) for (const [role, list] of confirmedPerDay({ rows, who: conf.who, roles, workdays, ...x })) days.get(role)!.push(...list);
  const desk = ranges.length ? deskUse(rows, conf.who, ranges[0]!.from, ranges[ranges.length - 1]!.to) : [];
  return { through: conf.last_local_date, ranges, who: conf.who, desk, days };
}

/** Different products confirmed. by: role ('' = the whole hub) → [confirmed, zeros included; confirmed on a day they had units]. */
export interface Coverage { catalog: number; stock: number; by: Record<string, [number, number]> }

export async function fetchCoverage(hubSlug: string, ranges: Range[]): Promise<Coverage> {
  const { data, error } = await supabase.rpc('ic_coverage', { p_hub: hubSlug, p_ranges: ranges.map((r) => [r.from, r.to]) });
  if (error) throw new Error(error.message);
  return data as Coverage;
}

export async function fetchRangeDeltas(hubSlug: string, ranges: Range[]): Promise<Deltas> {
  return mergeDeltas(await Promise.all(ranges.map((r) => fetchDeltas(hubSlug, r.from, r.to))));
}
