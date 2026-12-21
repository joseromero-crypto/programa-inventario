// Hub › Mi día (app spec, section 6, screen 2), phone first: person + day → the active plan's racks in
// walking order, each with its products and a check mark, and below them Pendientes. No PIN. The check
// mark is personal tracking on this device; what counts as confirmed is always Retool's data.
// The route only needs the plan; Pendientes reads the sorting and the confirmations afterwards.
import type { RoleKey, Unit } from '../generator/types';
import { LABEL_MODE, cycleDays, cycleWeekOf, dayInWeek, dayName, dayShort, dayTitle } from '../lib/dayLabel';
import { readChecks, writeChecks } from '../lib/midia/checks';
import { pendingFor, type Pending, type PendingItem, type PendingRack, type StockThen } from '../lib/midia/pending';
import { fetchHubConfig, loadGeneratorInput, type RoleRow } from '../lib/plan/inputs';
import { byWalk, slotTotals, unitTags, type ViewPlan } from '../lib/plan/model';
import { fetchTrackedPlan, planUnits, fetchConf, type ConfData } from '../lib/seguimiento/data';
import { addFlag, fetchFlags, undoFlag, type Flag } from '../lib/flags';
import { syncServerNow } from '../lib/sources/clock';
import { NoSortingError } from '../lib/sources/sorting';
import { fetchStockOn } from '../lib/sources/stock';
import { addDays, formatShortDay, isoWeekday } from '../lib/time';
import type { HubRef } from '../router';
import { errorBox, esc, fmtInt, header, toast } from '../ui';
import { qtyText } from './estructura';

interface Sources { flags: Flag[]; units: Unit[]; stock: Record<string, number>; stockDate: string | null; conf: ConfData }

interface State {
  hub: HubRef;
  roles: RoleRow[];
  workdays: number[];
  plan: ViewPlan;
  today: string;
  days: string[];
  day: string;
  role: RoleKey | null;
  done: Set<number>;
  /** What Pendientes needs. null while it loads. */
  src: Sources | Error | null;
  /** What had stock on the days each person's racks were due, once asked. */
  then: Map<RoleKey, StockThen | Error>;
  /** Racks left open in Pendientes, so a flag doesn't close them. */
  openRacks: Set<string>;
}

const MAX_CONF_DAYS = 70; // what ic_conf_for_plan returns in one call

export async function renderMiDia(root: HTMLElement, hub: HubRef): Promise<void> {
  root.innerHTML = `
    <main class="c-page">
      ${header({ title: 'Mi día', sub: hub.display_name, back: hub.display_name })}
      <div class="ic-stack" id="midia"><div class="c-skeleton" style="height:44px"></div><div class="c-skeleton" style="height:120px"></div><div class="c-skeleton" style="height:360px"></div></div>
    </main>`;
  const box = root.querySelector<HTMLElement>('#midia')!;
  try {
    const [today, { hub: cfg, roles }, plan] = await Promise.all([syncServerNow(), fetchHubConfig(hub.hub_slug), fetchTrackedPlan(hub.hub_slug)]);
    if (!plan) {
      if (box.isConnected) box.innerHTML = `<div class="c-empty">${esc(hub.display_name)} no tiene un plan activo. Se genera y se activa en Plan.</div>`;
      return;
    }
    if (!box.isConnected) return;
    const days = cycleDays(plan, plan.slots.map((s) => s.day));
    const inPlan = new Set(plan.slots.filter((s) => s.units.length).map((s) => s.role));
    const st: State = {
      hub, plan, today, days, workdays: cfg.workdays,
      roles: roles.filter((r) => inPlan.has(r.role_key) || (r.active && r.weekly_capacity > 0)),
      day: days.find((d) => d >= today) ?? days[days.length - 1] ?? today,
      role: null,
      // A draft's marks aren't kept: they would replace the active plan's on this device.
      done: plan.status === 'draft' ? new Set() : readChecks(localStorageOrNone(), hub.hub_slug, plan.id!),
      src: null,
      then: new Map(),
      openRacks: new Set(),
    };
    wire(box, st);
    paint(box, st);
    st.src = await loadSources(st).catch((e: Error) => e);
    if (box.isConnected) paintPending(box, st);
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar tu día', (e as Error).message);
  }
}

/** Some browsers throw just by reading localStorage when storage is blocked. */
function localStorageOrNone(): Pick<Storage, 'getItem' | 'setItem'> {
  try {
    return window.localStorage;
  } catch {
    return { getItem: () => null, setItem: () => { throw new Error('storage blocked'); } };
  }
}

async function loadSources(st: State): Promise<Sources> {
  const from = st.plan.cycleStart;
  const limit = addDays(from, MAX_CONF_DAYS);
  const to = st.today < from ? from : st.today > limit ? limit : st.today;
  const [loaded, conf, flags] = await Promise.all([loadGeneratorInput(st.hub.hub_slug), fetchConf(st.hub.hub_slug, from, to), st.plan.status === 'draft' ? [] : fetchFlags(st.hub.hub_slug)]);
  if (loaded.counts.sorting === 0) throw new NoSortingError();
  return { flags, units: planUnits(loaded, st.plan), stock: loaded.input.stock, stockDate: loaded.stockDate, conf };
}

const label = (st: State) => st.roles.find((r) => r.role_key === st.role)?.label ?? st.role ?? '';
const weekOf = (st: State, d: string) => cycleWeekOf(st.plan, d) ?? 0;
const visits = (st: State) => st.plan.slots.filter((s) => s.day === st.day && s.role === st.role)
  .flatMap((s) => s.units.map((u) => ({ u, gw: s.globalWeek }))).sort((a, b) => byWalk(a.u, b.u));

// ───────────── page ─────────────

/** Until launch the day is picked by week + weekday; at launch, by the calendar date box. */
function dayPicker(st: State): string {
  if (LABEL_MODE === 'fecha') {
    return `<label class="c-field ic-date"><span class="c-label">Día</span>
      <input class="c-input c-input--sm" type="date" value="${st.day}" min="${st.days[0] ?? ''}" max="${st.days[st.days.length - 1] ?? ''}"></label>`;
  }
  const w = weekOf(st, st.day);
  const weeks = [...new Set(st.days.map((d) => weekOf(st, d)))].sort((a, b) => a - b);
  return `
    <div class="c-field"><span class="c-label">Semana</span>
      <div class="c-seg ic-seg-full" role="group" aria-label="Semana">${weeks.map((x) => `<button data-week="${x}" class="${x === w ? 'is-active' : ''}" aria-pressed="${x === w}" aria-label="Semana ${x}">${x}</button>`).join('')}</div></div>
    <div class="c-field"><span class="c-label">Día</span>
      <div class="ic-chipset">${st.days.filter((d) => weekOf(st, d) === w).map((d) => `<button class="c-chip${d === st.day ? ' is-active' : ''}" data-day="${d}" aria-pressed="${d === st.day}">${esc(dayInWeek(d))}${d === st.today ? ' · hoy' : ''}</button>`).join('')}</div></div>`;
}

function paint(box: HTMLElement, st: State): void {
  box.innerHTML = `
    <div class="c-field"><span class="c-label">Persona</span>
      <div class="ic-chipset">${st.roles.map((r) => `<button class="c-chip ic-chip-full${r.role_key === st.role ? ' is-active' : ''}" data-role="${r.role_key}" aria-pressed="${r.role_key === st.role}">${esc(r.label)}</button>`).join('') || '<span class="c-help">Este hub no tiene personas activas.</span>'}</div></div>
    ${dayPicker(st)}
    ${st.role ? `${route(st)}<section class="ic-pend" id="pend" aria-live="polite"></section>` : '<div class="c-empty">Elige quién eres para ver tus estantes.</div>'}`;
  paintPending(box, st);
}

function route(st: State): string {
  const vs = visits(st);
  if (!st.days.includes(st.day)) return `<div class="c-empty">${st.plan.status === 'draft' ? 'El borrador' : 'El plan activo'} no cubre esta fecha.</div>`;
  if (!vs.length) return `<div class="c-empty">${esc(label(st))} no tiene estantes este día.</div>`;
  const notes = st.plan.slots.filter((s) => s.day === st.day && s.role === st.role).flatMap((s) => s.notes);
  const t = slotTotals(vs.map((v) => v.u));
  return `
    <section class="c-highlight ic-route-sum" aria-label="Resumen del día">
      <span class="c-label ic-on-teal">${esc(dayTitle(st.day, st.plan, st.today))}</span>
      <div class="c-cells">
        <div class="c-cell"><span>Estantes</span><b class="c-num">${fmtInt(t.locations)}</b></div>
        <div class="c-cell"><span>Productos</span><b class="c-num">${fmtInt(t.skus)}</b></div>
        <div class="c-cell"><span>Marcados</span><b class="c-num" data-marked>${marked(st)}</b></div>
      </div>
    </section>
    ${notes.map((x) => `<div class="c-card ic-note-card">${esc(x)}</div>`).join('')}
    <ol class="ic-route">${vs.map(({ u, gw }) => {
      const on = u.id !== null && st.done.has(u.id);
      const n = Math.round(u.skuCount + u.looseCount);
      return `
        <li class="ic-stop${on ? ' is-done' : ''}">
          <div class="ic-stop-body">
            <b class="ic-stop-key">${esc(u.unitKey)}</b>
            <div class="ic-stop-nums c-num"><span><b>${fmtInt(n)}</b> ${n === 1 ? 'producto' : 'productos'}</span><span><b>${fmtInt(Math.round(u.positiveEst))}</b> con stock, estimado</span></div>
            <div class="ic-tags">${unitTags(u, gw).map((x) => `<span class="c-tag">${esc(x)}</span>`).join('')}</div>
          </div>
          <button class="ic-check" data-check="${u.id}" role="checkbox" aria-checked="${on}" aria-label="${esc(`Marcar ${u.unitKey} como terminado`)}"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></button>
        </li>`;
    }).join('')}</ol>
    <p class="c-help">${st.plan.status === 'draft' ? 'Es un borrador: las marcas no se guardan.' : 'La marca es solo para ti y se queda en este teléfono. Lo que cuenta es lo que confirmas en Retool.'}</p>`;
}

const marked = (st: State) => {
  const vs = visits(st);
  return `${fmtInt(vs.filter((v) => v.u.id !== null && st.done.has(v.u.id)).length)} de ${fmtInt(vs.length)}`;
};

// ───────────── pendientes ─────────────

function paintPending(box: HTMLElement, st: State): void {
  const el = box.querySelector<HTMLElement>('#pend');
  if (!el || !st.role) return;
  const role = st.role;
  const p = pendingOf(st, role);
  el.innerHTML = `<h2 class="c-h2">Pendientes</h2>${pendingBody(st, p)}${flaggedCard(st, role)}${arrivedCard(st, p)}`;
  el.querySelectorAll<HTMLDetailsElement>('[data-rack]').forEach((d) => d.addEventListener('toggle', () => {
    if (d.open) st.openRacks.add(d.dataset.rack!);
    else st.openRacks.delete(d.dataset.rack!);
  }));
  if (p && p.state === 'ask' && !st.then.has(role)) {
    void fetchStockOn(st.hub.hub_slug, p.pairs).catch((e: Error) => e).then((r) => {
      st.then.set(role, r);
      if (box.isConnected && st.role === role) paintPending(box, st);
    });
  }
}

function pendingOf(st: State, role: RoleKey): Pending | null {
  const src = st.src;
  if (src === null || src instanceof Error) return null;
  const then = st.then.get(role);
  return pendingFor({
    plan: st.plan, role, today: st.today, workdays: st.workdays, units: src.units, stock: src.stock, conf: src.conf, flags: src.flags,
    then: then === undefined || then instanceof Error ? null : then,
  });
}

const LOADING = '<p class="c-help">Leyendo las confirmaciones…</p><div class="c-skeleton" style="height:90px"></div>';

/** What this person said isn't there and nobody has fixed yet. */
function flaggedCard(st: State, role: RoleKey): string {
  if (st.src === null || st.src instanceof Error) return '';
  const mine = st.src.flags.filter((f) => f.open && f.role === role);
  if (!mine.length) return '';
  return `
    <h3 class="ic-subhead">Marcados como «No está ahí» <span class="ic-muted">${fmtInt(mine.length)}</span></h3>
    <div class="c-card ic-card"><ul class="ic-prods">${mine.map((f) => `
      <li><span class="ic-pick-name">${esc(f.name)}<span class="ic-when">${esc([f.rack, f.place, f.sku].filter(Boolean).join(' · '))}</span></span>
        <button class="c-btn c-btn--ghost c-btn--sm" data-undo="${f.id}">Deshacer</button></li>`).join('')}</ul></div>
    <p class="c-help">Ya no están en tus pendientes. Administración revisa si está mal el inventario o la posición.</p>`;
}

/** Optional work: products that had none when their rack was due and have stock now. */
function arrivedCard(st: State, p: Pending | null): string {
  if (p?.state !== 'ok' || !p.arrived.length) return '';
  const n = p.arrived.reduce((t, r) => t + r.items.length, 0);
  return `
    <h2 class="c-h2">¿Nada que hacer?</h2>
    <p class="c-help"><b class="c-num">${fmtInt(n)}</b> ${n === 1 ? 'producto no tenía stock el día que tocaba y ahora sí tiene' : 'productos no tenían stock el día que tocaban y ahora sí tienen'}. No ${n === 1 ? 'cuenta' : 'cuentan'} como ${n === 1 ? 'pendiente' : 'pendientes'}: ${n === 1 ? 'confírmalo' : 'confírmalos'} si te sobra tiempo.</p>
    <div class="c-card ic-card">${p.arrived.map((r) => `
      <details class="ic-exc" data-rack="extra ${esc(r.key)}"${st.openRacks.has(`extra ${r.key}`) ? ' open' : ''}>
        <summary><span class="ic-pend-rack"><span class="ic-nowrap">${esc(r.key)}</span><span class="ic-when">Tocaba: ${esc(dayShort(r.day, st.plan))}</span></span><span class="c-tag c-num">${fmtInt(r.items.length)} ${r.items.length === 1 ? 'producto' : 'productos'}</span></summary>
        <ul class="ic-prods">${r.items.map((i) => `<li><span class="ic-pick-name">${esc(i.name)}<span class="ic-when">${esc([i.where || 'sin nivel', i.sku].join(' · '))}</span></span><b class="c-num ic-nowrap">${esc(qtyText(i.qty, i.unit))}</b></li>`).join('')}</ul>
      </details>`).join('')}</div>`;
}

function pendingBody(st: State, p: Pending | null): string {
  const src = st.src;
  if (src === null) return LOADING;
  if (src instanceof NoSortingError) return `<div class="c-empty">${esc(st.hub.display_name)} todavía no tiene sorting: no se sabe qué productos van en cada estante.</div>`;
  if (src instanceof Error) return errorBox('No se pudieron cargar los pendientes', src.message);
  if (p === null) return LOADING;
  switch (p.state) {
    case 'ask': {
      const then = st.role && st.then.get(st.role);
      return then instanceof Error ? errorBox('No se pudieron cargar los pendientes', then.message) : LOADING;
    }
    case 'none_before': return '<div class="c-empty">Todavía no hay estantes de días anteriores.</div>';
    case 'no_data': return '<div class="c-empty">Todavía no hay confirmaciones de este hub. Sin ellas no se marca nada como faltante.</div>';
    case 'stale': return `<section class="c-card c-card--outline ic-card"><b>Faltan los datos de ${isYesterday(st, p.expected) ? 'ayer' : esc(dayName(p.expected, st.plan))}</b><p class="c-help">Las confirmaciones llegan hasta: ${esc(dayName(p.through, st.plan))}. Mientras no lleguen las demás, no se marca nada como faltante.</p></section>`;
    case 'ok': {
      const noFile = p.noFile.length ? `
        <section class="c-card c-card--outline ic-card"><b>Días sin archivo de inventario</b>
          <p class="c-help">Sin el archivo de ese día no se sabe qué había, así que en estos estantes no se marca nada como pendiente.</p>
          <dl class="ic-nofile">${p.noFile.map((d) => `<div><dt>${esc(dayShort(d.day, st.plan))}</dt><dd>${d.racks.map((r) => `<span class="ic-nowrap">${esc(r)}</span>`).join(', ')}</dd></div>`).join('')}</dl></section>` : '';
      if (p.total === 0) return noFile || '<div class="c-empty">Nada pendiente de tus días anteriores.</div>';
      return `
        <p class="c-help"><b class="c-num">${fmtInt(p.total)}</b> ${p.total === 1 ? 'producto tenía stock el día que tocaba y sigue' : 'productos tenían stock el día que tocaban y siguen'} sin confirmar. ${p.total === 1 ? 'Sale' : 'Salen'} de aquí cuando Retool los muestre confirmados. Si vas al estante y no lo encuentras, toca «No está ahí».</p>
        <div class="c-card ic-card">${p.racks.map((r) => `
          <details class="ic-exc" data-rack="${esc(r.key)}"${st.openRacks.has(r.key) ? ' open' : ''}>
            <summary><span class="ic-pend-rack"><span class="ic-nowrap">${esc(r.key)}</span><span class="ic-when">Tocaba: ${esc(dayShort(r.day, st.plan))} · ${fmtInt(r.confirmed)} de ${fmtInt(r.products)} confirmados</span></span><span class="c-tag c-num">${fmtInt(r.items.length)} ${r.items.length === 1 ? 'producto' : 'productos'}</span></summary>
            <ul class="ic-prods">${r.items.map((i) => `<li><span class="ic-pick-name">${esc(i.name)}<span class="ic-when">${esc([i.where || 'sin nivel', i.sku].join(' · '))}</span></span><span class="ic-prod-flag"><b class="c-num ic-nowrap">${esc(qtyText(i.qty, i.unit))}</b>${st.plan.status === 'draft' ? '' : `<button class="c-btn c-btn--outline c-btn--sm" data-flag="${esc(i.sku)}" data-flag-rack="${esc(r.key)}" aria-label="${esc(`No está ahí: ${i.name}`)}">No está ahí</button>`}</span></li>`).join('')}</ul>
          </details>`).join('')}</div>
        <p class="c-help">${src.stockDate ? `La cantidad es el stock del ${esc(formatShortDay(src.stockDate))}.` : 'La cantidad es la última confirmada.'}</p>${noFile}`;
    }
  }
}

const isYesterday = (st: State, d: string) => d === addDays(st.today, -1);

// ───────────── actions ─────────────

function wire(box: HTMLElement, st: State): void {
  box.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button');
    if (!b) return;
    const { role, week, day, check, flag, flagRack, undo } = b.dataset;
    if (flag && flagRack) return void onFlag(box, st, b, flag, flagRack);
    if (undo) return void onUndo(box, st, b, Number(undo));
    if (check !== undefined) return onCheck(box, st, b);
    if (role) st.role = role as RoleKey;
    else if (day) st.day = day;
    else if (week) {
      const days = st.days.filter((d) => weekOf(st, d) === Number(week));
      st.day = days.find((d) => isoWeekday(d) === isoWeekday(st.day)) ?? days[0] ?? st.day;
    } else return;
    paint(box, st);
    const sel = role ? `[data-role="${role}"]` : day ? `[data-day="${day}"]` : `[data-week="${week}"]`;
    box.querySelector<HTMLElement>(sel)?.focus({ preventScroll: true });
  });
  box.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.type !== 'date' || !t.value) return;
    st.day = t.value;
    paint(box, st);
  });
}

async function onFlag(box: HTMLElement, st: State, b: HTMLButtonElement, sku: string, rack: string): Promise<void> {
  const role = st.role;
  const src = st.src;
  if (!role || !src || src instanceof Error) return;
  const p = pendingOf(st, role);
  const r: PendingRack | undefined = p?.state === 'ok' ? p.racks.find((x) => x.key === rack) : undefined;
  const i: PendingItem | undefined = r?.items.find((x) => x.sku === sku);
  if (!r || !i) return;
  b.disabled = true;
  const f = { hub_slug: st.hub.hub_slug, sku, rack, place: i.where, qty: i.qty, role, due_day: r.day };
  try {
    const { id } = await addFlag(f);
    src.flags.unshift({ ...f, id, name: i.name, created_at: new Date().toISOString(), open: true });
    if (box.isConnected) paintPending(box, st);
    toast('Marcado: no está ahí');
  } catch (e) {
    b.disabled = false;
    toast((e as Error).message);
  }
}

async function onUndo(box: HTMLElement, st: State, b: HTMLButtonElement, id: number): Promise<void> {
  const src = st.src;
  if (!src || src instanceof Error) return;
  b.disabled = true;
  try {
    await undoFlag(st.hub.hub_slug, id);
    src.flags = src.flags.filter((f) => f.id !== id);
    // It may not have been among the products asked about.
    st.then.clear();
    if (box.isConnected) paintPending(box, st);
  } catch (e) {
    b.disabled = false;
    toast((e as Error).message);
  }
}

function onCheck(box: HTMLElement, st: State, b: HTMLButtonElement): void {
  const id = Number(b.dataset.check);
  const on = !st.done.has(id);
  if (on) st.done.add(id);
  else st.done.delete(id);
  b.setAttribute('aria-checked', String(on));
  b.closest('.ic-stop')!.classList.toggle('is-done', on);
  box.querySelector('[data-marked]')!.textContent = marked(st);
  if (st.plan.status !== 'draft' && !writeChecks(localStorageOrNone(), st.hub.hub_slug, st.plan.id!, st.done)) toast('Este teléfono no deja guardar la marca');
}
