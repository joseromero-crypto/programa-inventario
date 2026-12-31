// ic-admin configuration actions (priorities, schedule, location rules, hub PINs): request validation,
// the SQL call for each, and who may do what. Pure (no I/O), Vitest-tested. Writes are one SQL
// transaction each (migrations 0011, 0014, 0027).
import { parseLayout, type Layout } from './layout.ts';

export const LOCATION_KINDS = ['shelf_aisle', 'freezer', 'cold_room', 'ignore'] as const;
const ROLE_KEYS = ['aux_inv', 'lider_am', 'lider_pm', 'aux_rec', 'aux_cal'];
export const MAX_RULES = 40;
export const MAX_PICKS = 1000;
export const MAX_DAY_SKUS = 2000;
export const PIN_RE = /^\d{4,12}$/;

export interface PriorityRuleRow { level: 1 | 2; tiers: string[]; max_days: number | null; suppliers: string[] }
export interface PriorityPickRow { kind: 'sku' | 'rack'; key: string; mode: 'include' | 'exclude' }
export interface LocationRuleRow {
  priority: number; match_regex: string; normalize_to: string | null; kind: (typeof LOCATION_KINDS)[number];
  group_label: string | null; note: string | null; active: boolean; category: 'carnes' | 'abarrotes' | null;
}

export type ConfigAction =
  | { action: 'save_priorities'; hub_slug: string; rules: PriorityRuleRow[]; picks: PriorityPickRow[] }
  | { action: 'copy_priorities'; hub_slug: string; to: string[] }
  | { action: 'save_schedule'; hub_slug: string; priority_days: number[]; cold_days: number[]; freezer_days: number[]; roles: { role: string; capacity_by_day: number[] }[] }
  | { action: 'save_location_rules'; hub_slug: string; rules: LocationRuleRow[] }
  | { action: 'set_hub_pin'; hub_slug: string; pin: string | null }
  | { action: 'solve_flag'; hub_slug: string; id: number }
  | { action: 'save_layout'; hub_slug: string; base_version: number; layout: Layout };

export const CONFIG_ACTIONS = ['save_priorities', 'copy_priorities', 'save_schedule', 'save_location_rules', 'set_hub_pin', 'solve_flag', 'save_layout'] as const;
export const isConfigAction = (a: unknown): a is ConfigAction['action'] => (CONFIG_ACTIONS as readonly unknown[]).includes(a);

// ───────────── who may do what ─────────────

/** What a hub's coordinator PIN may do, and only in its own hub. Everything else needs the admin PIN. */
export const COORDINATOR_ACTIONS: readonly string[] = ['ping', 'unlock', 'save_schedule', 'move', 'save_layout'];

export type Access = { role: 'admin' } | { role: 'coordinator'; hub: string };

/** hub: the hub the request writes to (for a plan action, the plan's hub). */
export function mayRun(access: Access, action: string, hub: string | null): boolean {
  if (access.role === 'admin') return true;
  return hub !== null && access.hub === hub && COORDINATOR_ACTIONS.includes(action);
}

// ───────────── validation ─────────────

class Invalid extends Error {}
const fail = (msg: string): never => {
  throw new Invalid(msg);
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function text(v: unknown, field: string, max = 200): string {
  if (typeof v !== 'string' || v.trim() === '' || v.length > max) fail(`${field}: texto inválido`);
  return (v as string).trim();
}
const textOrNull = (v: unknown, field: string, max = 200) => (v === null || v === undefined || v === '' ? null : text(v, field, max));
function int(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) fail(`${field}: número inválido`);
  return v as number;
}
function list(v: unknown, field: string, max: number): unknown[] {
  if (!Array.isArray(v)) fail(`${field}: lista inválida`);
  if ((v as unknown[]).length > max) fail(`${field}: demasiados`);
  return v as unknown[];
}
function oneOf<T extends string>(v: unknown, options: readonly T[], field: string): T {
  if (!(options as readonly unknown[]).includes(v)) fail(`${field}: valor no permitido`);
  return v as T;
}
const weekdays = (v: unknown, field: string) => [...new Set(list(v, field, 7).map((d) => int(d, field, 1, 7)))].sort((a, b) => a - b);
const texts = (v: unknown, field: string, max: number, len: number) => [...new Set(list(v, field, max).map((x) => text(x, field, len)))];

function priorityRule(v: unknown, i: number): PriorityRuleRow {
  const f = `Regla ${i + 1}`;
  if (!isObj(v)) return fail(`${f}: inválida`);
  const tiers = texts(v.tiers, f, 40, 8);
  if (!tiers.every((t) => /^(0|[1-8](\.\d+)?)$/.test(t))) fail(`${f}: tier inválido`);
  const max_days = v.max_days === null ? null : int(v.max_days, `${f}, días`, 0, 3650);
  const suppliers = texts(v.suppliers, f, 400, 120);
  if (tiers.length === 0 && max_days === null && suppliers.length === 0) fail(`${f}: elige al menos un filtro`);
  const level = int(v.level, `${f}, nivel`, 1, 2) as 1 | 2;
  return { level, tiers, max_days, suppliers };
}

function locationRule(v: unknown, i: number): LocationRuleRow {
  const f = `Regla ${i + 1}`;
  if (!isObj(v)) return fail(`${f}: inválida`);
  const match_regex = text(v.match_regex, `${f}, expresión`, 300);
  try {
    new RegExp(match_regex, 'u');
  } catch {
    fail(`${f}: la expresión no es válida`);
  }
  return {
    priority: int(v.priority, `${f}, orden`, 0, 100_000),
    match_regex,
    normalize_to: textOrNull(v.normalize_to, f, 100),
    kind: oneOf(v.kind, LOCATION_KINDS, `${f}, tipo`),
    group_label: textOrNull(v.group_label, f, 100),
    note: textOrNull(v.note, f, 300),
    active: v.active === true,
    category: v.category === null || v.category === undefined ? null : oneOf(v.category, ['carnes', 'abarrotes'] as const, `${f}, categoría`),
  };
}

function unique<T>(xs: T[], keyOf: (x: T) => string, msg: string): T[] {
  if (new Set(xs.map(keyOf)).size !== xs.length) fail(msg);
  return xs;
}

/** Validates a configuration request. Returns the request, or an error message in Spanish. */
export function parseConfigRequest(b: Record<string, unknown>): ConfigAction | string {
  try {
    const hub_slug = text(b.hub_slug, 'hub', 60);
    switch (b.action) {
      case 'save_priorities':
        return {
          action: 'save_priorities', hub_slug,
          rules: list(b.rules, 'Reglas', MAX_RULES).map(priorityRule),
          picks: unique(list(b.picks, 'Elegidos a mano', MAX_PICKS).map((p): PriorityPickRow => {
            if (!isObj(p)) return fail('Elegidos a mano: inválido');
            return { kind: oneOf(p.kind, ['sku', 'rack'] as const, 'Elegidos a mano'), key: text(p.key, 'Elegidos a mano', 120), mode: oneOf(p.mode, ['include', 'exclude'] as const, 'Elegidos a mano') };
          }), (p) => `${p.kind}|${p.key}`, 'Hay un SKU o estante repetido en los elegidos a mano.'),
        };
      case 'copy_priorities': {
        const to = texts(b.to, 'Hubs', 20, 60);
        if (to.length === 0) fail('Elige al menos un hub.');
        if (to.includes(hub_slug)) fail('No se puede copiar un hub sobre sí mismo.');
        return { action: 'copy_priorities', hub_slug, to };
      }
      case 'save_schedule':
        return {
          action: 'save_schedule', hub_slug,
          priority_days: weekdays(b.priority_days, 'Días de prioridad'),
          cold_days: weekdays(b.cold_days, 'Días de frescos'),
          freezer_days: weekdays(b.freezer_days, 'Días de congeladores'),
          roles: unique(list(b.roles, 'Roles', 10).map((r) => {
            if (!isObj(r)) return fail('Roles: inválido');
            const caps = list(r.capacity_by_day, 'Capacidad', 7).map((c) => int(c, 'Capacidad', 0, MAX_DAY_SKUS));
            if (caps.length !== 7) fail('Capacidad: faltan días');
            return { role: oneOf(r.role, ROLE_KEYS, 'Rol'), capacity_by_day: caps };
          }), (r) => r.role, 'Hay un rol repetido.'),
        };
      case 'save_location_rules':
        return { action: 'save_location_rules', hub_slug, rules: unique(list(b.rules, 'Reglas', 300).map(locationRule), (r) => String(r.priority), 'Dos reglas tienen el mismo orden.') };
      case 'set_hub_pin': {
        if (b.pin !== null && (typeof b.pin !== 'string' || !PIN_RE.test(b.pin))) fail('El PIN del hub debe tener de 4 a 12 números.');
        return { action: 'set_hub_pin', hub_slug, pin: b.pin as string | null };
      }
      case 'solve_flag':
        return { action: 'solve_flag', hub_slug, id: int(b.id, 'Marca', 1, Number.MAX_SAFE_INTEGER) };
      case 'save_layout': {
        const layout = parseLayout(b.layout);
        if (typeof layout === 'string') return layout;
        return { action: 'save_layout', hub_slug, base_version: int(b.base_version, 'Versión', 1, Number.MAX_SAFE_INTEGER), layout };
      }
      default:
        return 'acción desconocida';
    }
  } catch (e) {
    if (e instanceof Invalid) return e.message;
    throw e;
  }
}

/** SQL function and arguments. set_hub_pin gets the hash from the caller, never the PIN. */
export function configCall(a: ConfigAction, actor: string, pin: { salt: string; hash: string; iterations: number } | null = null): { fn: string; args: Record<string, unknown> } {
  switch (a.action) {
    case 'save_priorities': return { fn: 'ic_priorities_save', args: { p: { hub_slug: a.hub_slug, rules: a.rules, picks: a.picks }, p_actor: actor } };
    case 'copy_priorities': return { fn: 'ic_priorities_copy', args: { p_from: a.hub_slug, p_to: a.to, p_actor: actor } };
    case 'save_schedule': return { fn: 'ic_schedule_save', args: { p: { hub_slug: a.hub_slug, priority_days: a.priority_days, cold_days: a.cold_days, freezer_days: a.freezer_days, roles: a.roles }, p_actor: actor } };
    case 'save_location_rules': return { fn: 'ic_location_rules_save', args: { p: { hub_slug: a.hub_slug, rules: a.rules }, p_actor: actor } };
    case 'set_hub_pin': return { fn: 'ic_hub_pin_set', args: { p_hub: a.hub_slug, p_salt: pin?.salt ?? null, p_hash: pin?.hash ?? null, p_iterations: pin?.iterations ?? null, p_actor: actor } };
    case 'solve_flag': return { fn: 'ic_flag_solve', args: { p_hub: a.hub_slug, p_id: a.id, p_actor: actor } };
    case 'save_layout': return { fn: 'ic_layout_save', args: { p_hub: a.hub_slug, p_base: a.base_version, p_layout: a.layout, p_actor: actor } };
  }
}
