// The load report: what each layer costs, how loaded each role is, what's left for weekly tiers,
// and, when something doesn't fit, the smallest fix. Messages are in Spanish for the UI.
import { aisleJumps } from './order';
import type { FreezerSplit } from './layers/freezers';
import { coveragePhrase, type HighRotation } from './layers/highRotation';
import type { Section } from './layers/rotation';
import type { CatalogueReport, ExceptionCode, HubConfig, Layer, LayerSummary, LoadReport, PlanException, PriorityReport, Role, RoleLoad, Slot, TierCoverage, Unit } from './types';

const LAYERS: Layer[] = ['priority', 'cold_room', 'freezer', 'rotation', 'tier_weekly'];
const CODES: ExceptionCode[] = ['NO_POSITION', 'AISLE_ONLY', 'UNKNOWN_CODE', 'FROZEN_NO_FREEZER', 'NOT_IN_MV', 'DUP_POSITION', 'IGNORED_CODE'];

export interface ReportInput {
  hub: HubConfig;
  roles: Role[]; // plan roles
  slots: Slot[];
  units: Unit[];
  exceptions: PlanException[];
  matching: LoadReport['matching'];
  specialCodes: { codes: string[]; skus: number };
  weekly: Unit[]; // priority racks and the cold room halves, visited every week
  priority: PriorityReport;
  catalogue: CatalogueReport;
  freezers: FreezerSplit;
  high: HighRotation;
  spare: number; // cycle capacity left after layers 1–3 (negative = overload)
  candidates: Unit[]; // rotation candidates before layer 4
  sections: Section[];
}

const r0 = (n: number) => Math.round(n);
const fmt = (n: number) => r0(n).toLocaleString('en-US');
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

export function buildReport(x: ReportInput): LoadReport {
  const W = x.hub.cycleWeeks;
  const plan = x.slots.filter((s) => !s.extra);
  const items = plan.flatMap((s) => s.items);
  const cycleCapacity = sum(plan.map((s) => s.capacity));
  const cycleLoad = sum(items.map((i) => i.load));
  const unitByKey = new Map(x.units.map((u) => [u.key, u]));

  const layers: LayerSummary[] = LAYERS.map((layer) => {
    const its = x.slots.flatMap((s) => s.items).filter((i) => i.layer === layer);
    const keys = new Set(its.map((i) => i.unitKey));
    const cl = sum(its.map((i) => i.load));
    return { layer, units: keys.size, skus: r0(sum([...keys].map((k) => (unitByKey.get(k)?.count ?? 0) + (unitByKey.get(k)?.looseCount ?? 0)))), perWeek: cl / W, cycleLoad: cl };
  });

  const roles: RoleLoad[] = x.roles.map((role) => {
    const mine = plan.filter((s) => s.role === role.key);
    const byLayer = Object.fromEntries(LAYERS.map((l) => [l, 0])) as Record<Layer, number>;
    for (const i of mine.flatMap((s) => s.items)) byLayer[i.layer] += i.load;
    const cap = sum(mine.map((s) => s.capacity));
    const assigned = sum(Object.values(byLayer));
    const sec = x.sections.find((s) => s.role === role.key);
    const section = sec?.first ? `${sec.first} → ${sec.last}${sec.carnes ? ` + ${sec.carnes} de Carnes` : ''}` : sec?.carnes ? `${sec.carnes} de Carnes` : '';
    return { role: role.key, label: role.label, cycleCapacity: cap, assigned, byLayer, over: Math.max(0, assigned - cap), section };
  });

  const aisleJumpsList = plan
    .filter((s) => s.items.some((i) => i.layer === 'rotation'))
    .map((s) => ({ role: s.role, day: s.day, jumps: aisleJumps(s.items.filter((i) => i.layer === 'rotation').map((i) => unitByKey.get(i.unitKey)!)) }));

  const exceptions = Object.fromEntries(CODES.map((c) => [c, 0])) as Record<ExceptionCode, number>;
  for (const e of x.exceptions) exceptions[e.code]++;

  // Overload is a hub-level shortfall. Per-role overs (shelves are never split) show in roles[].
  const over = Math.max(0, Math.round(cycleLoad - cycleCapacity));
  const fix = over > 0 ? smallestFix(over, x, roles) : null;
  const shorterCycle = fitsIn(x);
  const leftoverWeekly = Math.max(0, x.spare) / W;

  const messages: string[] = [];
  const [l1, l2] = [1, 2].map((n) => x.priority.levels.find((l) => l.level === n)!) as [PriorityReport['levels'][number], PriorityReport['levels'][number]];
  if (l1.total + l2.total + x.priority.racks.length === 0) messages.push('Prioridad semanal: la lista del hub está vacía. Todo se confirma una vez por ciclo.');
  else messages.push(`Prioridad semanal: ${x.priority.racks.length} estantes cubren ${l1.covered} de ${l1.total} SKUs de nivel 1` + (l2.total ? ` y ${l2.covered} de ${l2.total} de nivel 2` : '') + ' cada semana.');
  if (!x.hub.weeklyTiers) messages.push('Tiers semanales: apagado (opción por hub). Todo lo demás va a la rotación mensual en orden físico.');
  else messages.push(`Capacidad sobrante para tiers semanales: ${fmt(leftoverWeekly)} SKUs por semana → ${coveragePhrase(x.high.coverage)}.`);
  if (x.high.units.length) messages.push(`Estantes de tiers semanales: ${fmt(x.high.usefulSkus)} SKUs útiles de ${fmt(x.high.totalSkus)} SKUs totales.`);
  if (x.hub.weeklyTiers && !x.high.coverage.some((c: TierCoverage) => c.total > 0 && c.coveredWeekly >= c.total) && over === 0)
    messages.push('Casi no hay capacidad para tiers semanales. Opciones: subir la capacidad de los líderes (240 → 300) o tier 1 cada 2 semanas.');
  if (x.specialCodes.codes.length) messages.push(`Códigos especiales: ${fmt(x.specialCodes.skus)} SKUs en ${x.specialCodes.codes.length} códigos sin regla, planeados como pasillos. Su tipo se cambia en Configuración.`);
  if (x.matching.barcode > 0)
    messages.push(`${fmt(x.matching.barcode)} productos se encontraron solo por código de barras: su nombre en el sorting no coincide con Masterview.`);
  if (x.matching.none > 0) messages.push(`${fmt(x.matching.none)} productos del sorting no están en Masterview (ni por nombre ni por código de barras).`);
  if (fix) messages.push(fix);
  for (const r of roles) {
    if (r.over > 0.05 * r.cycleCapacity) messages.push(`${r.label}: ${fmt(r.assigned)} SKUs en el ciclo; su guía es ${fmt(r.cycleCapacity)}.`);
  }
  if (shorterCycle !== null) messages.push(`Con la capacidad actual, el ciclo completo cabe en ${shorterCycle} semanas.`);

  return {
    basis: x.hub.sizingBasis,
    cycleCapacity,
    cycleLoad,
    layers,
    roles,
    priority: x.priority,
    catalogue: x.catalogue,
    freezers: { a: x.freezers.a.map((u) => u.key), b: x.freezers.b.map((u) => u.key), kg: x.freezers.kg, pz: x.freezers.pz },
    weekly: { leftoverBeforeTiers: leftoverWeekly, tierCoverage: x.high.coverage, usefulSkus: x.high.usefulSkus, totalSkus: x.high.totalSkus },
    specialCodes: x.specialCodes,
    exceptions,
    matching: x.matching,
    aisleJumps: aisleJumpsList,
    overload: { over, fix },
    shorterCycle,
    messages,
  };
}

/**
 * Smallest single change that removes the overload: raise the most overloaded role's weekly
 * capacity by just enough. Adding Monday is offered as the alternative when the hub doesn't work it.
 */
function smallestFix(over: number, x: ReportInput, roles: RoleLoad[]): string {
  const W = x.hub.cycleWeeks;
  const worst = [...roles].sort((a, b) => b.over - a.over)[0]!;
  const role = x.roles.find((r) => r.key === worst.role)!;
  const need = Math.ceil(over / W);
  let msg = `Completar el catálogo pide ${fmt(over)} SKUs más que la guía de capacidad. Todo queda asignado. Para acercarlos: subir la capacidad de ${role.label} de ${role.weeklyCapacity} a ${role.weeklyCapacity + need} SKUs por semana.`;
  if (!x.hub.workdays.includes(1)) {
    const monday = sum(x.roles.map((r) => r.weeklyCapacity / Math.max(1, r.days.filter((d) => x.hub.workdays.includes(d)).length))) * W;
    msg += monday >= over ? ` Otra opción: agregar lunes (+${fmt(monday)} SKUs por ciclo).` : ` Agregar lunes ayuda pero no alcanza (+${fmt(monday)} SKUs por ciclo).`;
  }
  return msg;
}

/** Fewest weeks (below cycle_weeks) the full cycle would fit in: weekly layers every week + rotation once. */
function fitsIn(x: ReportInput): number | null {
  const weeklyCap = sum(x.roles.map((r) => r.weeklyCapacity));
  const weekly = sum(x.weekly.map((u) => u.load));
  const freezerAvg = (sum(x.freezers.a.map((u) => u.load)) + sum(x.freezers.b.map((u) => u.load))) / 2;
  const rotation = sum(x.candidates.map((u) => u.load));
  for (let w = 1; w < x.hub.cycleWeeks; w++) if (w * (weekly + freezerAvg) + rotation <= w * weeklyCap) return w;
  return null;
}
