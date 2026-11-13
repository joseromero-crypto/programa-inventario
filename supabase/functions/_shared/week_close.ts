// Weekly close (spec 5.2, hub-rules 2.1). Pure (no I/O), Deno-safe, Vitest-tested.
// ic-admin runs it twice: once for the preview the coordinator reads, and again on "Aplicar",
// where the result must be identical (same fingerprint) before the SQL function writes it.
//
// What it does for the closed week, touching only weeks that haven't started (past and current
// weeks are locked):
//   1. Missed locations (overdue / never confirmed) → rescheduled ("reprogramada") for the same role
//      (it's that role's section): the first coming week with room, else the role's emptiest coming
//      day (over capacity, reported). Skipped when the location already has a coming visit.
//   2. Moved SKUs: a visited location that now holds ≥ moved_threshold SKUs that weren't there at
//      the last snapshot and haven't been confirmed since the visit → "revisita".
//   3. New locations (in the sorting, nowhere in the plan) → the coming week with the most spare
//      capacity. Removed locations (no longer in the sorting) → dropped from coming weeks.
//   4. Layer 4 (tiers semanales) of the following week only is recalculated with the latest tiers.
import { indexBySku, isVisited, matchVisits, type ConfRow, type MatchConfig, type VisitResult, type Who } from './seguimiento.ts';

export interface CloseUnit {
  id: number; // ic_slot_units.id
  unitKey: string;
  unitKind: string;
  layer: string;
  load: number;
  skuCount: number;
  looseCount: number;
  positiveEst: number;
  walkRank: number;
}

export interface CloseSlot {
  id: number;
  week: number;
  day: string;
  role: string;
  capacity: number;
  extra: boolean;
  units: CloseUnit[];
}

/** A location in the current sorting, as the browser's normalize() sees it. */
export interface CurrentUnit {
  key: string;
  kind: string;
  skus: string[];
  load: number;
  count: number;
  looseCount: number;
  positiveEst: number;
  walkRank: number;
}

export interface CloseInput {
  plan: { id: number; status: string; cycleStart: string; cycleWeeks: number; slots: CloseSlot[] };
  week: number;
  today: string;
  cfg: { doneRatio: number; lateWindowDays: number; workdays: number[]; movedThreshold: number };
  events: ConfRow[];
  who: Who[];
  dataThrough: string | null;
  current: { sortingVersion: string; units: CurrentUnit[] };
  /** Layer-4 candidates from the latest tiers, best first: [unit key, tier]. null = the hub has
   *  weekly tiers off: layer 4 is left alone. */
  weeklyCandidates: [string, string][] | null;
  /** unit key → SKUs at the last snapshot (activation or previous close); null = none taken yet. */
  baseline: Record<string, string[]> | null;
  closedWeeks: number[];
  /** Role order for layer 4: aux_inv first, then the leads, then everyone else. */
  roleOrder: string[];
}

export type AddOrigin = 'rescheduled' | 'revisit' | 'auto_new_unit' | 'rebalance';

export interface AddChange {
  slotId: number;
  week: number;
  day: string;
  role: string;
  unitKey: string;
  unitKind: string;
  layer: string;
  load: number;
  skuCount: number;
  looseCount: number;
  positiveEst: number;
  walkRank: number;
  origin: AddOrigin;
  note: string;
}

export interface RemoveChange {
  slotUnitId: number;
  week: number;
  day: string;
  role: string;
  unitKey: string;
  reason: 'removed' | 'tiers_refresh';
}

export interface UnitState {
  unitKey: string;
  skusAtClose: number;
  skusConfirmed: number;
  skusPending: number;
  movedInAfterVisit: number;
}

export interface CloseResult {
  canApply: boolean;
  blockers: string[];
  warnings: string[];
  lines: string[];
  counts: {
    visits: number; done: number; late: number; other: number; missed: number;
    rescheduled: number; alreadyComing: number; notPlaced: number;
    revisits: number; minorMoves: number; newUnits: number; removedUnits: number;
    weeklyBefore: number; weeklyAfter: number;
  };
  add: AddChange[];
  remove: RemoveChange[];
  unitStates: UnitState[];
  snapshot: Record<string, string[]>;
  /** Coming days pushed over capacity by this close. */
  overSlots: { week: number; day: string; role: string; over: number }[];
  sortingVersion: string;
  fingerprint: string;
}

const KIND_TO_PLAN: Record<string, string> = { shelf: 'shelf', aisle_only: 'aisle_only', freezer: 'freezer', cold_room: 'cold_room', unidentified: 'unidentified' };
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Short stable hash of the changes, so "Aplicar" writes exactly what the preview showed. */
export function fingerprint(x: unknown): string {
  const s = JSON.stringify(x);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const list = (keys: string[], max = 6) => (keys.length <= max ? keys.join(', ') : `${keys.slice(0, max).join(', ')} y ${keys.length - max} más`);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function computeClose(inp: CloseInput): CloseResult {
  const { plan, week: W, today, cfg } = inp;
  const blockers: string[] = [];
  const warnings: string[] = [];
  const weekSlots = plan.slots.filter((s) => s.week === W);
  const lastDay = weekSlots.reduce((m, s) => (s.day > m ? s.day : m), '');
  const weeks = [...new Set(plan.slots.map((s) => s.week))].sort((a, b) => a - b);

  if (plan.status !== 'active') blockers.push('Solo se cierra una semana del plan activo. Este plan es un borrador: esto es solo una vista previa.');
  if (!weekSlots.length) blockers.push(`El plan no tiene Semana ${W}.`);
  if (inp.closedWeeks.includes(W)) blockers.push(`La Semana ${W} ya está cerrada.`);
  const prev = weeks.filter((w) => w < W && !inp.closedWeeks.includes(w));
  if (prev.length) blockers.push(`Primero cierra la Semana ${prev[0]}.`);
  if (lastDay && lastDay > today) blockers.push(`La Semana ${W} todavía no termina: se puede cerrar a partir de su último día.`);
  if (inp.dataThrough === null || (lastDay && inp.dataThrough < lastDay)) {
    warnings.push(`Las confirmaciones llegan solo hasta ${inp.dataThrough ?? 'ninguna fecha'}: lo que se hizo después cuenta como pendiente y se reprograma.`);
  }

  // Weeks that may change: after the closed week and not yet started (today is not in them).
  const currentWeek = plan.slots.find((s) => s.day === today)?.week ?? weeks.filter((w) => plan.slots.some((s) => s.week === w && s.day <= today)).pop() ?? 0;
  const editable = (s: CloseSlot) => !s.extra && s.week > W && s.week > currentWeek && s.day > today;
  const open = plan.slots.filter(editable);

  const current = new Map(inp.current.units.map((u) => [u.key, u]));
  const unitSkus = new Map(inp.current.units.map((u) => [u.key, u.skus]));
  const used = new Map(plan.slots.map((s) => [s.id, s.units.reduce((t, u) => t + u.load, 0)]));
  const spare = (s: CloseSlot) => s.capacity - (used.get(s.id) ?? 0);
  const add: AddChange[] = [];
  const remove: RemoveChange[] = [];
  const comingKeys = new Set(open.flatMap((s) => s.units.map((u) => u.unitKey)));

  const best = (slots: CloseSlot[]) =>
    [...slots].sort((a, b) => spare(b) - spare(a) || (a.day < b.day ? -1 : a.day > b.day ? 1 : 0) || a.id - b.id)[0] ?? null;
  // The first coming week with room among these slots; in it, the slot with the most room.
  const soonest = (slots: CloseSlot[], load: number) => {
    for (const w of [...new Set(slots.map((x) => x.week))].sort((a, b) => a - b)) {
      const pick = best(slots.filter((x) => x.week === w && spare(x) >= load - 1e-9));
      if (pick) return pick;
    }
    return null;
  };
  const place = (slot: CloseSlot, u: CurrentUnit | CloseUnit, layer: string, origin: AddOrigin, note: string) => {
    const c = 'key' in u ? { unitKey: u.key, unitKind: KIND_TO_PLAN[u.kind] ?? u.kind, load: u.load, skuCount: u.count, looseCount: u.looseCount, positiveEst: u.positiveEst, walkRank: u.walkRank } : { unitKey: u.unitKey, unitKind: u.unitKind, load: u.load, skuCount: u.skuCount, looseCount: u.looseCount, positiveEst: u.positiveEst, walkRank: u.walkRank };
    add.push({ slotId: slot.id, week: slot.week, day: slot.day, role: slot.role, layer, origin, note, ...c, load: r2(c.load), looseCount: r2(c.looseCount), positiveEst: r2(c.positiveEst) });
    used.set(slot.id, (used.get(slot.id) ?? 0) + c.load);
    comingKeys.add(c.unitKey);
  };

  // ── match the cycle so far ──
  const visits = plan.slots.filter((s) => s.week <= W).flatMap((s) => s.units.map((u) => ({ s, u })));
  const mcfg: MatchConfig = { doneRatio: cfg.doneRatio, lateWindowDays: cfg.lateWindowDays, workdays: cfg.workdays, today, dataThrough: inp.dataThrough };
  const results = matchVisits(visits.map(({ s, u }) => ({ id: u.id, day: s.day, week: s.week, role: s.role, unitKey: u.unitKey, positiveEst: u.positiveEst })), unitSkus, inp.events, inp.who, mcfg);
  const res = (id: number) => results.get(id) as VisitResult;
  const thisWeek = visits.filter(({ s }) => s.week === W);

  // ── 3b. removed locations: dropped from coming weeks ──
  const removedKeys = new Set<string>();
  for (const s of open) for (const u of s.units) {
    if (!current.has(u.unitKey)) {
      remove.push({ slotUnitId: u.id, week: s.week, day: s.day, role: s.role, unitKey: u.unitKey, reason: 'removed' });
      removedKeys.add(u.unitKey);
      used.set(s.id, (used.get(s.id) ?? 0) - u.load);
    }
  }
  for (const k of removedKeys) comingKeys.delete(k);

  // ── 1. missed locations ──
  const missed = thisWeek.filter(({ s, u }) => !s.extra && !isVisited(res(u.id).status) && current.has(u.unitKey))
    .sort((a, b) => a.u.walkRank - b.u.walkRank || a.u.id - b.u.id);
  let alreadyComing = 0;
  const notPlaced: string[] = [];
  const rescheduled: string[] = [];
  for (const { s, u } of missed) {
    if (comingKeys.has(u.unitKey)) {
      alreadyComing++;
      continue;
    }
    const slot = soonest(open.filter((x) => x.role === s.role), u.load) ?? best(open.filter((x) => x.role === s.role)) ?? best(open);
    if (!slot) {
      notPlaced.push(u.unitKey);
      continue;
    }
    const cu = current.get(u.unitKey)!;
    place(slot, { ...cu }, u.layer, 'rescheduled', `pendiente de la Semana ${W}`);
    rescheduled.push(u.unitKey);
  }
  const unidentifiedMissed = thisWeek.filter(({ s, u }) => s.extra && !isVisited(res(u.id).status)).length;

  // ── 2. moved SKUs → revisita ──
  const revisits: [string, number][] = [];
  let minorMoves = 0;
  const lastVisit = new Map<string, { day: string; id: number }>();
  for (const { s, u } of visits) {
    if (s.extra || !isVisited(res(u.id).status)) continue;
    const prevV = lastVisit.get(u.unitKey);
    if (!prevV || s.day > prevV.day) lastVisit.set(u.unitKey, { day: s.day, id: u.id });
  }
  const movedIn = new Map<string, number>();
  if (inp.baseline) {
    const bySku = indexBySku(inp.events);
    const confirmedSince = (sku: string, day: string) => (bySku.get(sku) ?? []).some((e) => e[1] >= day);
    for (const [key, v] of lastVisit) {
      const cu = current.get(key);
      if (!cu) continue;
      const before = new Set(inp.baseline[key] ?? []);
      const moved = cu.skus.filter((k) => !before.has(k) && !confirmedSince(k, v.day)).length;
      movedIn.set(key, moved);
      if (moved === 0) continue;
      if (moved < cfg.movedThreshold) {
        minorMoves += moved;
        continue;
      }
      if (comingKeys.has(key)) continue; // already visited again later in the cycle
      const slot = best(open);
      if (!slot) {
        notPlaced.push(key);
        continue;
      }
      place(slot, cu, 'rotation', 'revisit', `${moved} SKUs movidos después de la visita`);
      revisits.push([key, moved]);
    }
  } else {
    warnings.push('Primera foto del sorting de este plan: los SKUs movidos se miden a partir del próximo cierre.');
  }

  // ── 3a. new locations ──
  const inPlan = new Set(plan.slots.flatMap((s) => s.units.map((u) => u.unitKey)));
  const newUnits: string[] = [];
  const newSkipped: string[] = [];
  const weekSpare = (w: number) => open.filter((s) => s.week === w).reduce((t, s) => t + spare(s), 0);
  const openWeeks = [...new Set(open.map((s) => s.week))];
  for (const cu of [...inp.current.units].sort((a, b) => a.walkRank - b.walkRank)) {
    if (inPlan.has(cu.key) || comingKeys.has(cu.key)) continue;
    if (cu.kind === 'unidentified') {
      newSkipped.push(cu.key);
      continue;
    }
    const w = [...openWeeks].sort((a, b) => weekSpare(b) - weekSpare(a) || a - b)[0];
    if (w === undefined) {
      notPlaced.push(cu.key);
      continue;
    }
    const inWeek = open.filter((s) => s.week === w);
    const slot = (cu.kind === 'freezer' ? best(inWeek.filter((s) => s.role === 'aux_inv')) : null) ?? best(inWeek)!;
    place(slot, cu, cu.kind === 'freezer' ? 'freezer' : 'rotation', 'auto_new_unit', 'ubicación nueva en el sorting');
    newUnits.push(`${cu.key} (Semana ${w})`);
  }

  // ── 4. layer 4 of the following week ──
  const next = W + 1;
  const nextSlots = open.filter((s) => s.week === next);
  let weeklyBefore = 0;
  let weeklyAfter = 0;
  if (nextSlots.length && inp.weeklyCandidates) {
    for (const s of nextSlots) for (const u of s.units) {
      if (u.layer !== 'tier_weekly' || removedKeys.has(u.unitKey)) continue;
      weeklyBefore++;
      remove.push({ slotUnitId: u.id, week: s.week, day: s.day, role: s.role, unitKey: u.unitKey, reason: 'tiers_refresh' });
      used.set(s.id, (used.get(s.id) ?? 0) - u.load);
    }
    const removedTw = new Set(remove.filter((r) => r.reason === 'tiers_refresh').map((r) => r.slotUnitId));
    const inNext = new Set([
      ...nextSlots.flatMap((s) => s.units.filter((u) => !removedTw.has(u.id) && !removedKeys.has(u.unitKey)).map((u) => u.unitKey)),
      ...add.filter((a) => a.week === next).map((a) => a.unitKey),
    ]);
    const roles = [...inp.roleOrder.filter((r) => nextSlots.some((s) => s.role === r)), ...[...new Set(nextSlots.map((s) => s.role))].filter((r) => !inp.roleOrder.includes(r))];
    const roleSpare = (r: string) => nextSlots.filter((s) => s.role === r).reduce((t, s) => t + spare(s), 0);
    let tierIncomplete: string | null = null;
    for (const [key, tier] of inp.weeklyCandidates ?? []) {
      if (tierIncomplete !== null && tier !== tierIncomplete) break; // never jump to the next tier while this one is incomplete
      const cu = current.get(key);
      if (!cu || inNext.has(key)) continue;
      const role = roles.find((r) => roleSpare(r) >= cu.load - 1e-9);
      if (!role) {
        tierIncomplete = tier;
        continue;
      }
      place(best(nextSlots.filter((s) => s.role === role))!, cu, 'tier_weekly', 'rebalance', `tiers semanales (tier ${tier})`);
      inNext.add(key);
      weeklyAfter++;
    }
  }

  // ── unit states of the closed week ──
  const confirmedInCycle = new Set(inp.events.filter((e) => e[1] >= plan.cycleStart && e[1] <= (lastDay || today)).map((e) => e[0]));
  const stateKeys = [...new Set(thisWeek.filter(({ s }) => !s.extra).map(({ u }) => u.unitKey))].sort();
  const unitStates: UnitState[] = stateKeys.map((key) => {
    const skus = current.get(key)?.skus ?? [];
    const conf = skus.filter((k) => confirmedInCycle.has(k)).length;
    return { unitKey: key, skusAtClose: skus.length, skusConfirmed: conf, skusPending: skus.length - conf, movedInAfterVisit: movedIn.get(key) ?? 0 };
  });

  // ── summary ──
  const counted = thisWeek.filter(({ s }) => !s.extra).map(({ u }) => res(u.id).status);
  const counts = {
    visits: counted.length,
    done: counted.filter((x) => x === 'done').length,
    late: counted.filter((x) => x === 'late').length,
    other: counted.filter((x) => x === 'other').length,
    missed: missed.length,
    rescheduled: rescheduled.length,
    alreadyComing,
    notPlaced: notPlaced.length,
    revisits: revisits.length,
    minorMoves,
    newUnits: newUnits.length,
    removedUnits: removedKeys.size,
    weeklyBefore,
    weeklyAfter,
  };
  const lines: string[] = [];
  lines.push(`Semana ${W}: ${counts.done} de ${counts.visits} ubicaciones a tiempo, ${counts.late} tarde, ${counts.other} por otro rol, ${counts.missed} sin hacer.`);
  if (rescheduled.length) lines.push(`${plural(rescheduled.length, 'ubicación reprogramada', 'ubicaciones reprogramadas')}: ${list(rescheduled)}.`);
  if (alreadyComing) lines.push(`${plural(alreadyComing, 'pendiente ya tiene', 'pendientes ya tienen')} otra visita más adelante en el ciclo (no se duplican).`);
  if (revisits.length) lines.push(`${plural(revisits.length, 'revisita agregada', 'revisitas agregadas')} (${revisits.map(([k, n]) => `${k}: ${n} movidos`).join(', ')}).`);
  if (minorMoves) lines.push(`${plural(minorMoves, 'movimiento menor ignorado', 'movimientos menores ignorados')} (menos de ${cfg.movedThreshold} por ubicación).`);
  if (newUnits.length) lines.push(`${plural(newUnits.length, 'ubicación nueva', 'ubicaciones nuevas')}: ${list(newUnits)}.`);
  if (newSkipped.length) lines.push(`${plural(newSkipped.length, 'código nuevo sin regla', 'códigos nuevos sin regla')} (${list(newSkipped)}): no se programan hasta tener regla.`);
  if (removedKeys.size) lines.push(`${plural(removedKeys.size, 'ubicación quitada', 'ubicaciones quitadas')} de las semanas que vienen (ya no están en el sorting): ${list([...removedKeys])}.`);
  if (nextSlots.length && inp.weeklyCandidates) lines.push(`Tiers semanales de la Semana ${next}: ${plural(weeklyAfter, 'estante', 'estantes')} (antes ${weeklyBefore}), con los tiers actuales.`);
  else lines.push('No quedan semanas por venir en este ciclo: no se reprograma nada. Lo pendiente pasa al borrador del próximo ciclo.');
  if (notPlaced.length) lines.push(`Sin lugar en las semanas que vienen: ${list(notPlaced)}.`);
  if (unidentifiedMissed) lines.push(`${plural(unidentifiedMissed, 'ubicación sin identificar quedó pendiente', 'ubicaciones sin identificar quedaron pendientes')} (bloque extra, no se reprograma).`);

  const over = open.filter((s) => add.some((a) => a.slotId === s.id) && spare(s) < -0.5);
  const overSlots = over.map((s) => ({ week: s.week, day: s.day, role: s.role, over: Math.round(-spare(s)) }));
  if (over.length) warnings.push(`${plural(over.length, 'día queda', 'días quedan')} por encima de su capacidad con lo agregado: el equipo está al tope y lo pendiente se suma.`);

  const snapshot: Record<string, string[]> = {};
  for (const u of inp.current.units) snapshot[u.key] = [...u.skus].sort();
  const changes = { add, remove, unitStates, week: W, plan: plan.id, sorting: inp.current.sortingVersion };
  return {
    canApply: blockers.length === 0,
    blockers,
    warnings,
    lines,
    counts,
    add,
    remove,
    unitStates,
    snapshot,
    overSlots,
    sortingVersion: inp.current.sortingVersion,
    fingerprint: fingerprint(changes),
  };
}
