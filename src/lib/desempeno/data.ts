// Reads the hub's confirmations (roles only, never e-mails) of a period, or of the last 4 weeks, for Desempeño
// and the recommended capacity.
import { fetchConf, type ConfData } from '../seguimiento/data';
import { addDays } from '../time';
import { deskUse, type DeskUse } from './desk';
import { WINDOW_DAYS, confirmedPerDay, cutAtData, type DayCount } from './stats';

export interface Recent { through: string | null; window: { from: string; to: string } | null; days: Map<string, DayCount[]>; who: ConfData['who']; desk: DeskUse[] }

export async function fetchRecent(hubSlug: string, roles: string[], workdays: number[], today: string, range = { from: addDays(today, -WINDOW_DAYS), to: addDays(today, -1) }): Promise<Recent> {
  const conf = await fetchConf(hubSlug, range.from, range.to);
  const window = cutAtData(range, conf.last_local_date);
  return { through: conf.last_local_date, window, who: conf.who, desk: window ? deskUse(conf.rows, conf.who, window.from, window.to) : [], days: window ? confirmedPerDay({ rows: conf.rows, who: conf.who, roles, workdays, ...window }) : new Map() };
}
