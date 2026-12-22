// Reads the hub's last 4 weeks of confirmations (roles only, never e-mails) for Desempeño and the
// recommended capacity.
import { fetchConf, type ConfData } from '../seguimiento/data';
import { addDays } from '../time';
import { deskUse, type DeskUse } from './desk';
import { WINDOW_DAYS, confirmedPerDay, recentWindow, type DayCount } from './stats';

export interface Recent { through: string | null; window: { from: string; to: string } | null; days: Map<string, DayCount[]>; who: ConfData['who']; desk: DeskUse[] }

export async function fetchRecent(hubSlug: string, roles: string[], workdays: number[], today: string): Promise<Recent> {
  const conf = await fetchConf(hubSlug, addDays(today, -WINDOW_DAYS), addDays(today, -1));
  const window = recentWindow(today, conf.last_local_date);
  return { through: conf.last_local_date, window, who: conf.who, desk: window ? deskUse(conf.rows, conf.who, window.from, window.to) : [], days: window ? confirmedPerDay({ rows: conf.rows, who: conf.who, roles, workdays, ...window }) : new Map() };
}
