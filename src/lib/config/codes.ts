// Configuración › códigos especiales: the aisle codes no rule matches, and the ones the admin gave a type
// with a rule of their own. Pure, tested. Similar codes (CAM-2 / CAM2) are always separate rows.
import { tempClass } from '../../generator/normalize';
import type { GeneratorInput } from '../../generator/types';
import { buildMatcher } from '../../generator/match';
import { compileRules, exactCodeRegex, matchCode, normalizeCode, type LocationKind, type LocationRule } from '../locationRules';

export interface SpecialCode {
  code: string;
  kind: LocationKind; // 'shelf_aisle' when it has no rule
  hasRule: boolean;
  products: number;
  frozen: number;
  coldRoom: number; // go to the cold room by category, whatever the code's type
  racks: number;
}

export function specialCodes(input: Pick<GeneratorInput, 'sorting' | 'products'>, rules: LocationRule[]): SpecialCode[] {
  const { compiled } = compileRules(rules);
  const byCategory = compiled.filter((r) => r.category);
  const match = buildMatcher(input.products);
  const out = new Map<string, SpecialCode & { estantes: Set<string> }>();
  for (const row of input.sorting) {
    const code = normalizeCode(row.pasillo);
    if (code === '') continue;
    const m = matchCode(code, compiled);
    const own = m !== null && m.rule.match_regex === exactCodeRegex(code);
    if (m !== null && !own) continue;
    const category = match(row).product?.category ?? null;
    if (category === 'fyv') continue;
    const c = out.get(code) ?? out.set(code, { code, kind: m?.kind ?? 'shelf_aisle', hasRule: own, products: 0, frozen: 0, coldRoom: 0, racks: 0, estantes: new Set() }).get(code)!;
    const frozen = tempClass(row.temp) === 'frozen';
    c.products++;
    if (frozen) c.frozen++;
    if (matchCode(code, byCategory, category, frozen)?.kind === 'cold_room') c.coldRoom++;
    const estante = String(row.estante ?? '').trim();
    if (estante) c.estantes.add(estante);
  }
  return [...out.values()].map(({ estantes, ...c }) => ({ ...c, racks: estantes.size })).sort((a, b) => b.products - a.products || (a.code < b.code ? -1 : 1));
}

/** Codes still waiting for a type. One whose products all go to the cold room by category needs none. */
export const untyped = (codes: SpecialCode[]): SpecialCode[] => codes.filter((c) => !c.hasRule && c.coldRoom < c.products);

/** The hub's rules after giving a special code a type. An aisle is what a code is without a rule. */
export function setCodeKind(rules: LocationRule[], code: string, kind: LocationKind): LocationRule[] {
  const regex = exactCodeRegex(code);
  const rest = rules.filter((r) => r.match_regex !== regex);
  if (kind === 'shelf_aisle') return rest;
  const priority = Math.max(49, ...rest.map((r) => r.priority)) + 1;
  return [...rest, { priority, match_regex: regex, normalize_to: null, kind, group_label: null, note: `Código especial ${code}`, active: true, category: null }];
}
