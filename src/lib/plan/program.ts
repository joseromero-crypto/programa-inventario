// A hub's hand-built program ("Control estantes <hub>") → the plan the app follows. Pure, tested.
// The Calendario tab is the source: it has aisle and rack in their own columns, so "1-1" (aisle 1,
// rack 1) and "E5-2" (aisle E, rack 5, level 2) can't be confused. Programa estantes, the tab the hubs
// read, is only compared against it. Nothing is guessed: what isn't in the sorting is imported with the
// sheet's name and reported.
import { COLD_HALVES } from '../../generator';
import { dayCapacity } from '../../generator/calendar';
import { unitComparator } from '../../generator/order';
import type { Normalized } from '../../generator/normalize';
import type { Layer, Role, RoleKey, UnitKind } from '../../generator/types';
import type { DraftItem, DraftPayload, DraftSlot } from '../../../supabase/functions/_shared/plan_admin';
import { compileRules, matchCode, normalizeCode, type LocationRule } from '../locationRules';
import { addDays, globalWeek, isoWeekday } from '../time';
import type { Cells } from '../xlsx';
import { levelKey, levelOf, planLocations, sitsAt, squash } from './levels';
import { SHEET_VERSION } from './model';
import type { HubConfigRow } from './inputs';

export const PROGRAM_TABS = ['Calendario', 'Programa estantes', 'Seguimiento catálogo'];
export const PROGRAM_WEEKS = 4;

type Group = 'abarrotes' | 'frescos' | 'congelados';

export interface ProgramRow {
  group: Group;
  label: string; // as the sheet writes it
  aisle: string;
  rack: string;
  level: string; // '' = the whole rack
  role: RoleKey;
  weekly: boolean;
  days: (number | null)[]; // ISO weekday per week
}

export interface Program {
  /** The hub the file says it belongs to; '' = it doesn't say. */
  hubName: string;
  rows: ProgramRow[];
  warnings: string[];
}

const plain = (s: string | undefined) => String(s ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const WEEKDAYS = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
const ROLES: Record<string, RoleKey> = {
  'auxiliar de inventarios': 'aux_inv', 'lider de turno matutino': 'lider_am', 'lider de turno vespertino': 'lider_pm', 'aux de recepcion': 'aux_rec', 'auxiliar de recepcion': 'aux_rec',
};
const HEADERS = ['grupo', 'unidad del recorrido', 'pasillo / codigo', 'estante', 'responsable', 'frecuencia', 'semana 1', 'semana 2', 'semana 3', 'semana 4', 'estado del plan'] as const;

const list = (xs: string[], max = 8) => (xs.length <= max ? xs.join(', ') : `${xs.slice(0, max).join(', ')} y ${xs.length - max} más`);

/** The level in a label, given its aisle and rack. null = the label doesn't match them. */
export function levelIn(label: string, aisle: string, rack: string): string | null {
  const whole = squash(aisle + rack);
  if (squash(label) === whole) return '';
  const m = /^(.*)-([^-]+)$/.exec(label);
  return m && squash(m[1]!) === whole ? levelOf(m[2]) : null;
}

export function parseProgram(tabs: Map<string, Cells>): Program {
  const cal = tabs.get('Calendario');
  if (!cal?.length) throw new Error('El archivo no tiene la pestaña Calendario. Descarga la hoja completa en Excel (.xlsx).');
  const head = cal[0]!.map(plain);
  const missing = HEADERS.filter((h) => !head.includes(h));
  if (missing.length) throw new Error(`A la pestaña Calendario le faltan columnas: ${missing.join(', ')}.`);
  const at = Object.fromEntries(HEADERS.map((h) => [h, head.indexOf(h)])) as Record<(typeof HEADERS)[number], number>;

  const rows: ProgramRow[] = [];
  const skipped: string[] = [];
  cal.slice(1).forEach((r, i) => {
    const get = (h: (typeof HEADERS)[number]) => (r[at[h]] ?? '').trim();
    const label = get('unidad del recorrido');
    if (label === '') return;
    const where = `Calendario, fila ${i + 2} (${label})`;
    if (plain(get('estado del plan')) !== 'asignado') return void skipped.push(label);
    const group = plain(get('grupo'));
    if (group !== 'abarrotes' && group !== 'frescos' && group !== 'congelados') throw new Error(`${where}: grupo desconocido «${get('grupo')}».`);
    const role = ROLES[plain(get('responsable'))];
    if (!role) throw new Error(`${where}: responsable desconocido «${get('responsable')}».`);
    const days = [1, 2, 3, 4].map((w) => {
      const d = plain(get(`semana ${w}` as (typeof HEADERS)[number]));
      if (d === '') return null;
      const n = WEEKDAYS.indexOf(d);
      if (n < 0) throw new Error(`${where}: día desconocido «${d}».`);
      return n + 1;
    });
    const aisle = levelOf(get('pasillo / codigo'));
    const rack = levelOf(get('estante'));
    const level = group === 'abarrotes' && rack !== '' ? levelIn(label, aisle, rack) : '';
    if (level === null) throw new Error(`${where}: el nombre no coincide con el pasillo ${aisle} y el estante ${rack}.`);
    rows.push({ group, label, aisle, rack, level, role, weekly: plain(get('frecuencia')) === 'semanal', days });
  });
  if (rows.length === 0) throw new Error('La pestaña Calendario no tiene estantes asignados.');

  const warnings: string[] = [];
  if (skipped.length) warnings.push(`Sin asignar en la hoja, no se importan: ${list(skipped)}.`);
  const differ = compareTabs(rows, tabs.get('Programa estantes'));
  if (differ.length) warnings.push(`Calendario y Programa estantes no dicen lo mismo; se importa Calendario. Diferencias: ${list(differ, 5)}.`);
  const title = tabs.get('Seguimiento catálogo')?.[0]?.[0] ?? '';
  return { hubName: title.includes('—') ? title.split('—').pop()!.trim() : '', rows, warnings };
}

/** Racks whose week, person or day differ between the two tabs. The cold room is written its own way. */
function compareTabs(rows: ProgramRow[], prog: Cells | undefined): string[] {
  if (!prog?.length) return [];
  const calendar = new Set(rows.filter((r) => r.group !== 'frescos').flatMap((r) => r.days.flatMap((d, w) => (d === null ? [] : [`${r.label}|${w + 1}|${r.role}|${d}`]))));
  const head = prog[0]!.map(plain);
  const program = new Set<string>();
  for (const r of prog.slice(1)) {
    const role = ROLES[plain(r[1])];
    if (!role) continue;
    head.forEach((h, c) => {
      const d = WEEKDAYS.indexOf(h) + 1;
      if (d === 0) return;
      for (const label of (r[c] ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
        if (!/ parte \d$/.test(label)) program.add(`${label}|${Number(r[0])}|${role}|${d}`);
      }
    });
  }
  const only = [...calendar].filter((x) => !program.has(x)).concat([...program].filter((x) => !calendar.has(x)));
  return [...new Set(only.map((x) => x.split('|')).map(([label, w]) => `${label} (Semana ${w})`))];
}

export interface ProgramInput {
  program: Program;
  hub: Pick<HubConfigRow, 'hub_slug' | 'workdays' | 'walking_order' | 'sizing_basis' | 'rotation_mode'>;
  roles: Role[];
  rules: LocationRule[];
  /** Current locations (currentLocations). */
  norm: Pick<Normalized, 'units' | 'unplaced'>;
  cycleStart: string;
  anchorMonday: string;
  sortingVersion: string | null;
}

export interface ProgramPlan {
  payload: DraftPayload;
  /** Names of the sheet with no products in the current sorting. */
  unmatched: string[];
  /** Names of the sheet whose products are on codes marked «no se confirma» in Configuración. */
  ignored: string[];
  locations: number;
}

/** What of the sheet the app can't follow, in words. */
export const programNotes = (unmatched: string[], ignored: string[]): string[] => [
  ...(unmatched.length ? [`En la hoja, pero sin productos en el sorting actual: ${unmatched.join(', ')}.`] : []),
  ...(ignored.length ? [`En la hoja, pero con código marcado como «no se confirma» en Configuración: ${ignored.join(', ')}.`] : []),
];

const GROUP_KIND: Record<Group, UnitKind> = { abarrotes: 'shelf', frescos: 'cold_room', congelados: 'freezer' };
const r2 = (n: number) => Math.round(n * 100) / 100;

export function programPlan(a: ProgramInput): ProgramPlan {
  const { program, hub } = a;
  if (isoWeekday(a.cycleStart) !== 1) throw new Error('La Semana 1 tiene que empezar en lunes.');
  const { compiled } = compileRules(a.rules);
  const present = new Map(a.norm.units.map((u) => [u.key, u]));

  /** The app's name for a row's location, or null when the sorting has no such place. */
  const locate = (r: ProgramRow): string | null => {
    const code = normalizeCode(r.aisle);
    if (r.group === 'congelados') {
      const hit = [matchCode(code, compiled, null, true)?.unit_key, code, normalizeCode(r.label)].find((k) => k !== undefined && present.get(k)?.kind === 'freezer');
      return hit ?? null;
    }
    const aisle = matchCode(code, compiled)?.unit_key ?? code;
    const keys = r.rack === '' ? [`${aisle} (sin estante)`] : [`${aisle}-${r.rack}`, `${code}-${r.rack}`];
    return keys.find((k) => present.has(k)) ?? null;
  };
  const keyOf = new Map(program.rows.filter((r) => r.group !== 'frescos').map((r): [ProgramRow, string] => {
    const rack = locate(r) ?? (r.level === '' ? r.label : r.label.replace(/-[^-]+$/, ''));
    return [r, r.level === '' ? rack : levelKey(rack, r.level)];
  }));

  const units = planLocations(a.norm, keyOf.values(), hub.sizing_basis);
  const byKey = new Map(units.map((u) => [u.key, u]));
  const rank = new Map([...units].sort(unitComparator(hub.walking_order)).map((u, i) => [u.key, i]));
  const unmatched = new Set<string>();
  const item = (key: string, group: Group, layer: Layer, label: string): DraftItem => {
    const u = byKey.get(key);
    if (!u) unmatched.add(label);
    return {
      unit_key: key, unit_kind: u?.kind ?? GROUP_KIND[group], layer, load: r2(u?.load ?? 0), sku_count: u?.count ?? 0,
      loose_count: r2(u?.looseCount ?? 0), positive_est: r2(u?.positiveEst ?? 0), walk_rank: rank.get(key) ?? units.length,
    };
  };

  const slots = new Map<string, DraftSlot>();
  const roles = new Map(a.roles.map((r) => [r.key, r]));
  const slot = (week: number, dow: number, role: RoleKey): DraftSlot => {
    const r = roles.get(role);
    if (!r) throw new Error('La hoja asigna estantes a un puesto que el hub no tiene en Configuración.');
    const day = addDays(a.cycleStart, 7 * (week - 1) + dow - 1);
    const key = `${day}|${role}`;
    return slots.get(key) ?? slots.set(key, {
      week, global_week: globalWeek(a.anchorMonday, addDays(a.cycleStart, 7 * (week - 1))), day, role,
      capacity: r2(dayCapacity(r, dow, Math.max(1, r.days.length))), extra: false, notes: [], items: [],
    }).get(key)!;
  };
  const put = (s: DraftSlot, i: DraftItem) => {
    if (!s.items.some((x) => x.unit_key === i.unit_key)) s.items.push(i); // two names of the same freezer
  };

  for (let w = 1; w <= PROGRAM_WEEKS; w++) {
    // Everyone in the program gets their workdays, so a day without racks reads as empty, not missing.
    for (const role of new Set(program.rows.map((r) => r.role))) for (const d of hub.workdays) slot(w, d, role);
    const cold = program.rows.filter((r) => r.group === 'frescos' && r.days[w - 1] !== null);
    const coldDays = [...new Set(cold.map((r) => r.days[w - 1]!))].sort();
    if (coldDays.length > COLD_HALVES.length) throw new Error(`Semana ${w}: el cuarto frío está en ${coldDays.length} días y la app lo divide en dos.`);
    for (const r of cold) put(slot(w, r.days[w - 1]!, r.role), item(COLD_HALVES[coldDays.indexOf(r.days[w - 1]!)]!, 'frescos', 'cold_room', 'Cuarto frío'));
    for (const [r, key] of keyOf) {
      const d = r.days[w - 1];
      if (d !== null && d !== undefined) put(slot(w, d, r.role), item(key, r.group, r.group === 'congelados' ? 'freezer' : r.weekly ? 'priority' : 'rotation', r.label));
    }
  }
  const ordered = [...slots.values()].sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : 0));
  const skipped = a.norm.unplaced.filter((x) => x.code === 'IGNORED_CODE').map((x) => x.sku);
  const all = [...unmatched].sort((x, y) => x.localeCompare(y, 'es', { numeric: true }));
  const ignored = all.filter((n) => skipped.some((k) => sitsAt(k, n)));
  const names = all.filter((n) => !ignored.includes(n));
  return {
    unmatched: names,
    ignored,
    locations: new Set(ordered.flatMap((s) => s.items.map((i) => i.unit_key))).size,
    payload: {
      hub_slug: hub.hub_slug,
      cycle_start: a.cycleStart,
      cycle_weeks: PROGRAM_WEEKS,
      rotation_mode: hub.rotation_mode,
      generator_version: SHEET_VERSION,
      params: { source: 'hoja', sorting_updated_at: a.sortingVersion, unmatched: names, ignored },
      report: { basis: hub.sizing_basis, exceptions: {}, messages: programNotes(names, ignored) },
      slots: ordered,
    },
  };
}

