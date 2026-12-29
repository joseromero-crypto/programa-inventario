// Seguimiento: match confirmations to the plan's location visits (spec 6 "Matching", 7.4).
// Pure (no I/O), Deno-safe (no imports outside _shared), Vitest-tested. Used by the browser
// (Seguimiento screens) and by ic-admin (weekly close).
//
// A visit = one location on one day for one role. Its status:
//   done     the assigned role confirmed ≥ target SKUs of the location by the visit day
//            (counting from the Monday of that week, so doing it early counts)
//   late     the assigned role reached the target within late_window_days hub workdays after
//   other    others (another role or a coordinator, "extra") got the location to the target and did at
//            least as much as the assigned role (when the assigned role did most, it's done/late)
//   overdue  not done, and the data covers the whole late window: shown as "Tarde · sin confirmar"
//   pending  not done yet, or the data doesn't reach that day yet (awaitingData)
// A confirmation of 0 units never counts here: it doesn't confirm what is physically there.
// target = ceil(done_ratio × SKUs expected with stock), capped at the SKUs on the location now.
// "Late" is never judged on a day the data doesn't cover: freshness = the latest confirmation date.

export type VisitStatus = 'done' | 'late' | 'other' | 'overdue' | 'pending';

export interface Visit {
  id: string | number;
  day: string; // 'YYYY-MM-DD'
  week: number;
  role: string;
  unitKey: string;
  positiveEst: number;
  /** Last day that counts, instead of late_window_days after the visit. */
  until?: string;
  /** Its aisle, and how many of the aisle's sin-estante SKUs its positiveEst was planned with (a share, not whole). */
  aisle?: string;
  loose?: number;
}

/** A person as the app may show them: a role, plus a name only for coordinators (role 'extra'). */
export interface Who {
  role: string;
  name: string | null;
}

/** One confirmation: [sku, local date, index into the who list, 'HH:MM' Monterrey], plus a 0 when 0 units were typed.
 *  A sixth element, 1, when it was saved together with others (the fifth is then 0 or 1). */
export type ConfRow = [string, string, number, string, (0 | 1)?, 1?];

/** Typed as 0: the product wasn't there, so it doesn't count toward a location's target (Jose, 2026-12-21). */
export const isZero = (r: ConfRow): boolean => r[4] === 0;

/** Saved in a list, less than 1 second from another one: Registro de inventario on a computer, not Registro móvil. */
export const isBulk = (r: ConfRow): boolean => r[5] === 1;

export interface MatchConfig {
  doneRatio: number;
  lateWindowDays: number;
  workdays: number[]; // 1 = Mon .. 7 = Sun
  today: string;
  /** Local date of the hub's latest confirmation the app has; null = none. */
  dataThrough: string | null;
}

export interface Person {
  who: number;
  skus: number; // distinct SKUs of the location they confirmed in the window
  lastDay: string;
  lastTime: string;
}

export interface VisitResult {
  id: string | number;
  status: VisitStatus;
  target: number;
  skus: number; // SKUs on the location now (current sorting)
  byRole: number; // distinct SKUs the assigned role confirmed in the whole window, plus its share of the aisle's sin-estante ones (not whole)
  byAnyone: number;
  zeros: number; // SKUs only confirmed as 0: not in byRole, byAnyone or people
  doneOn: string | null; // day the target was reached
  awaitingData: boolean; // the data doesn't reach the visit day yet
  removed: boolean; // the location has no SKUs in the current sorting
  people: Person[];
}

// ───────────── dates (local copies: _shared can't import src/lib/time) ─────────────

const anchor = (ymd: string) => Date.parse(`${ymd}T12:00:00Z`);
export const addDays = (ymd: string, n: number): string => new Date(anchor(ymd) + n * 86_400_000).toISOString().slice(0, 10);
export const isoDow = (ymd: string): number => {
  const d = new Date(anchor(ymd)).getUTCDay();
  return d === 0 ? 7 : d;
};
export const mondayOf = (ymd: string): string => addDays(ymd, 1 - isoDow(ymd));

/** The date n hub workdays after day (n = 0 → day itself). */
export function addWorkdays(day: string, n: number, workdays: number[]): string {
  if (n <= 0 || workdays.length === 0) return day;
  let d = day;
  for (let left = n; left > 0; ) {
    d = addDays(d, 1);
    if (workdays.includes(isoDow(d))) left--;
  }
  return d;
}

export function targetFor(positiveEst: number, skus: number, doneRatio: number): number {
  const est = Math.round(positiveEst);
  const base = est > 0 ? Math.min(est, skus) : skus;
  return Math.max(1, Math.ceil(doneRatio * base - 1e-9));
}

// ───────────── index ─────────────

/** Confirmations grouped by SKU, sorted by day then time. */
export function indexBySku(rows: ConfRow[]): Map<string, ConfRow[]> {
  const m = new Map<string, ConfRow[]>();
  for (const r of rows) (m.get(r[0]) ?? m.set(r[0], []).get(r[0])!).push(r);
  for (const list of m.values()) list.sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0));
  return m;
}

const nth = (dates: string[], n: number): string | null => {
  if (n <= 0 || dates.length < n) return null;
  return [...dates].sort()[n - 1]!;
};

// ───────────── matching ─────────────

/** Sin-estante SKUs of the aisle counted on a visit: how many, and the days they were confirmed (sorted). */
export interface LooseShare { onTime: number; byRole: number; byAnyone: number; roleDays: string[]; anyDays: string[] }
const NO_LOOSE: LooseShare = { onTime: 0, byRole: 0, byAnyone: 0, roleDays: [], anyDays: [] };

const lateEndOf = (v: Visit, cfg: MatchConfig) => v.until ?? addWorkdays(v.day, cfg.lateWindowDays, cfg.workdays);

export function matchVisit(v: Visit, unitSkus: string[] | undefined, bySku: Map<string, ConfRow[]>, who: Who[], cfg: MatchConfig, loose: LooseShare = NO_LOOSE): VisitResult {
  const skus = unitSkus ?? [];
  const from = mondayOf(v.day);
  const lateEnd = lateEndOf(v, cfg);
  const target = targetFor(v.positiveEst, skus.length, cfg.doneRatio);

  const roleFirst: string[] = []; // first day the assigned role confirmed each SKU
  const anyFirst: string[] = [];
  const people = new Map<number, Person>();
  let zeros = 0;
  let others = 0; // SKUs confirmed by someone other than the assigned role
  for (const sku of skus) {
    let r: string | null = null;
    let a: string | null = null;
    let o = false; // someone other than the assigned role confirmed it
    let z = false;
    const seen = new Set<number>();
    for (const row of bySku.get(sku) ?? []) {
      const [, day, w, hm] = row;
      if (day < from || day > lateEnd) continue;
      if (isZero(row)) {
        z = true;
        continue;
      }
      if (a === null) a = day;
      if (who[w]?.role === v.role) {
        if (r === null) r = day;
      } else o = true;
      const p = people.get(w) ?? people.set(w, { who: w, skus: 0, lastDay: day, lastTime: hm }).get(w)!;
      if (!seen.has(w)) {
        p.skus++;
        seen.add(w);
      }
      if (day > p.lastDay || (day === p.lastDay && hm > p.lastTime)) {
        p.lastDay = day;
        p.lastTime = hm;
      }
    }
    if (r) roleFirst.push(r);
    if (o) others++;
    if (a) anyFirst.push(a);
    else if (z) zeros++;
  }

  const onTime = roleFirst.filter((d) => d <= v.day).length + loose.onTime;
  const byRole = roleFirst.length + loose.byRole;
  const byAnyone = anyFirst.length + loose.byAnyone;
  /** The day the target was reached; the sin-estante share may have completed it. */
  const reached = (days: string[], extra: string[]) => {
    const all = [...days, ...extra];
    return nth(all, Math.min(target, all.length));
  };
  const base: Omit<VisitResult, 'status' | 'doneOn' | 'awaitingData'> = {
    id: v.id,
    target,
    skus: skus.length,
    byRole,
    byAnyone,
    zeros,
    removed: skus.length === 0,
    people: [...people.values()].sort((x, y) => y.skus - x.skus || x.who - y.who),
  };
  if (skus.length > 0 && onTime >= target) return { ...base, status: 'done', doneOn: reached(roleFirst, loose.roleDays), awaitingData: false };
  if (skus.length > 0 && byRole >= target) return { ...base, status: 'late', doneOn: reached(roleFirst, loose.roleDays), awaitingData: false };
  if (skus.length > 0 && byAnyone >= target) {
    // Reached together: it's the other role's when they did at least as much as the assigned role.
    const doneOn = reached(anyFirst, loose.anyDays)!;
    if (others + loose.byAnyone - loose.byRole >= byRole) return { ...base, status: 'other', doneOn, awaitingData: false };
    return { ...base, status: doneOn <= v.day ? 'done' : 'late', doneOn, awaitingData: false };
  }
  const covered = cfg.dataThrough !== null && lateEnd <= cfg.dataThrough && lateEnd < cfg.today;
  if (covered && skus.length > 0) return { ...base, status: 'overdue', doneOn: null, awaitingData: false };
  const awaitingData = v.day <= cfg.today && (cfg.dataThrough === null || cfg.dataThrough < v.day);
  return { ...base, status: 'pending', doneOn: null, awaitingData };
}

/** The cold room's halves list the same SKUs, and which half holds which isn't known. */
const COLD_HALF = /^(Frescos) parte \d$/;

/**
 * A location confirmed over several days of a week (the cold room's halves, a rack split over two
 * days) is judged on the running total: by the second day, both parts have to be confirmed.
 */
function runningTotals(visits: Visit[]): Visit[] {
  const sum = new Map<string, number>();
  const out = new Map<Visit, Visit>();
  for (const v of [...visits].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))) {
    const key = `${v.week}|${v.role}|${COLD_HALF.exec(v.unitKey)?.[1] ?? v.unitKey}`;
    const total = (sum.get(key) ?? 0) + v.positiveEst;
    sum.set(key, total);
    out.set(v, total === v.positiveEst ? v : { ...v, positiveEst: total });
  }
  return visits.map((v) => out.get(v)!);
}

/**
 * Sin-estante SKUs (Jose, 2026-12-29): the plan spreads an aisle's over its racks, so they raise what is assigned. The ones
 * confirmed in the window fill the racks the person visits in that aisle that week, earliest first, each up to its share.
 * Each SKU counts once per person, week and aisle.
 */
function looseShares(visits: Visit[], loose: Map<string, string[]>, bySku: Map<string, ConfRow[]>, who: Who[], cfg: MatchConfig): Map<Visit, LooseShare> {
  const out = new Map<Visit, LooseShare>();
  const groups = new Map<string, Visit[]>();
  for (const v of visits) {
    if (!v.loose || !v.aisle || !loose.get(v.aisle)?.length) continue;
    const k = `${v.week}|${v.role}|${v.aisle}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(v);
  }
  for (const list of groups.values()) {
    const monday = list.map((v) => mondayOf(v.day)).sort()[0]!;
    const first = (of: (r: ConfRow) => boolean) => loose.get(list[0]!.aisle!)!
      .flatMap((sku) => (bySku.get(sku) ?? []).find((r) => r[1] >= monday && !isZero(r) && of(r))?.[1] ?? []).sort();
    const role = first((r) => who[r[2]]?.role === list[0]!.role);
    const any = first(() => true);
    const used = { onTime: 0, byRole: 0, byAnyone: 0 };
    // A rack visited twice in the week is judged on its running total, so its share adds up too.
    const sum = new Map<string, LooseShare>();
    for (const v of [...list].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))) {
      const take = (key: keyof typeof used, days: string[], end: string) => {
        const n = Math.max(0, Math.min(v.loose!, days.filter((d) => d <= end).length - used[key]));
        used[key] += n;
        return n;
      };
      const end = lateEndOf(v, cfg);
      const before = sum.get(v.unitKey) ?? NO_LOOSE;
      const byRole = before.byRole + take('byRole', role, end);
      const byAnyone = before.byAnyone + take('byAnyone', any, end);
      const share = { onTime: before.onTime + take('onTime', role, v.day), byRole, byAnyone, roleDays: role.slice(0, Math.ceil(byRole)), anyDays: any.slice(0, Math.ceil(byAnyone)) };
      sum.set(v.unitKey, share);
      out.set(v, share);
    }
  }
  return out;
}

/** loose: aisle → its sin-estante SKUs. Without it they aren't counted (the weekly close). */
export function matchVisits(visits: Visit[], unitSkus: Map<string, string[]>, rows: ConfRow[], who: Who[], cfg: MatchConfig, loose: Map<string, string[]> = new Map()): Map<string | number, VisitResult> {
  const bySku = indexBySku(rows);
  const list = runningTotals(visits);
  const shares = looseShares(list, loose, bySku, who, cfg);
  return new Map(list.map((v) => [v.id, matchVisit(v, unitSkus.get(v.unitKey), bySku, who, cfg, shares.get(v))]));
}

/** A visit counts as visited (done, late or by someone else). */
export const isVisited = (s: VisitStatus) => s === 'done' || s === 'late' || s === 'other';

// ───────────── cycle numbers ─────────────

export interface Coverage {
  records: number; // confirmation rows in the cycle so far
  confirmed: number; // distinct SKUs confirmed by anyone (extra included)
  inSorting: number; // SKUs in the current sorting's locations
  confirmedInSorting: number;
}

export function cycleCoverage(unitSkus: Map<string, string[]>, rows: ConfRow[], from: string, to: string): Coverage {
  const inCycle = rows.filter((r) => r[1] >= from && r[1] <= to);
  const confirmed = new Set(inCycle.map((r) => r[0]));
  const all = new Set([...unitSkus.values()].flat());
  let hit = 0;
  for (const s of all) if (confirmed.has(s)) hit++;
  return { records: inCycle.length, confirmed: confirmed.size, inSorting: all.size, confirmedInSorting: hit };
}
