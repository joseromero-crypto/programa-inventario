// Per-hub location rules (spec 4.1): first match by priority wins. Pure, no I/O.

export type LocationKind = 'shelf_aisle' | 'freezer' | 'cold_room' | 'ignore';
/** A rule can be limited to one assembly category (e.g. Cumbres: aisle A + Carnes = cold room). */
export type RuleCategory = 'carnes' | 'abarrotes';

export interface LocationRule {
  id?: number;
  priority: number;
  match_regex: string;
  normalize_to: string | null;
  kind: LocationKind;
  group_label: string | null;
  note?: string | null;
  active: boolean;
  /** Only products of this assembly category match; null/absent = any product. */
  category?: RuleCategory | null;
}

export interface CompiledRule extends LocationRule {
  re: RegExp;
}

export interface RuleMatch {
  unit_key: string;
  kind: LocationKind;
  rule: CompiledRule;
}

/** Codes from sorting are compared trimmed and upper-cased ('b01' and 'B01 ' are the same code). */
export function normalizeCode(raw: unknown): string {
  return String(raw ?? '').trim().toUpperCase();
}

export function compileRules(rules: LocationRule[]): { compiled: CompiledRule[]; errors: { rule: LocationRule; message: string }[] } {
  const compiled: CompiledRule[] = [];
  const errors: { rule: LocationRule; message: string }[] = [];
  for (const r of [...rules].filter((r) => r.active).sort((a, b) => a.priority - b.priority)) {
    try {
      compiled.push({ ...r, re: new RegExp(r.match_regex, 'u') });
    } catch (e) {
      errors.push({ rule: r, message: (e as Error).message });
    }
  }
  return { compiled, errors };
}

/**
 * First rule (by priority) that matches the code for a product. Rules limited to a category only
 * match products of it, so code-only checks (no `category`, e.g. "códigos especiales") skip them.
 * A cold-room rule never takes a frozen product: the cold room is Carnes that isn't frozen.
 */
export function matchCode(code: string, rules: CompiledRule[], category?: string | null, frozen = false): RuleMatch | null {
  for (const rule of rules) {
    if (rule.category && rule.category !== category) continue;
    if (frozen && rule.kind === 'cold_room') continue;
    if (rule.re.test(code)) {
      const unit_key = rule.normalize_to === null ? code : code.replace(rule.re, rule.normalize_to);
      return { unit_key, kind: rule.kind, rule };
    }
  }
  return null;
}

/**
 * Special codes: the ones no rule matches (C2, D1, CABECERA H…), most-used first. They are planned as
 * aisles of their own, never merged with a similar code; a rule only changes their type.
 */
export function unmatchedCodes(codeCounts: Map<string, number>, rules: CompiledRule[]): { code: string; rows: number }[] {
  return [...codeCounts]
    .filter(([code]) => matchCode(code, rules) === null)
    .map(([code, rows]) => ({ code, rows }))
    .sort((a, b) => b.rows - a.rows || a.code.localeCompare(b.code));
}

/** The regex that matches exactly one code (Configuración: the type of a special code). */
export function exactCodeRegex(code: string): string {
  return `^${normalizeCode(code).replace(/[\\^$.*+?()[\]{}|/-]/g, (c) => (c === '-' || c === '/' ? c : `\\${c}`))}$`;
}
