// Hub › Mi día (app spec, section 6, screen 2), phone first, and what a hub opens on: person → today's racks of the active
// plan in walking order, each with its products and a check mark, and folded below them what is left from earlier days.
// Always today (Jose, 2026-12-22): another day is the coordinador's to look at, in Plan, behind the Coordinador button.
// No PIN. The check mark is personal tracking on this device; what counts as confirmed is always Retool's data.
// The route only needs the plan; Pendientes reads the sorting and the confirmations afterwards.
import type { RoleKey, Unit } from '../generator/types';
import { dayName, dayShort, dayTitle } from '../lib/dayLabel';
import { readChecks, writeChecks } from '../lib/midia/checks';
import { pendingFor, type Pending, type PendingItem, type PendingRack, type StockThen } from '../lib/midia/pending';
import { fetchHubConfig, loadGeneratorInput, type RoleRow } from '../lib/plan/inputs';
import { byWalk, slotTotals, type ViewPlan, type ViewUnit } from '../lib/plan/model';
import { fetchTrackedPlan, planUnits, fetchConf, type ConfData } from '../lib/seguimiento/data';
import { addFlag, fetchFlags, undoFlag, type Flag } from '../lib/flags';
import { syncServerNow } from '../lib/sources/clock';
import { NoSortingError } from '../lib/sources/sorting';
import { fetchStockOn } from '../lib/sources/stock';
import { addDays, formatShortDay, localDate, now } from '../lib/time';
import { go, refresh, type HubRef } from '../router';
import { errorBox, esc, fmtInt, header, toast } from '../ui';
import { askCoordinador } from './coordinador';
import { qtyText } from './estructura';

interface Sources { flags: Flag[]; units: Unit[]; stock: Record<string, number>; stockDate: string | null; conf: ConfData }

interface State {
  hub: HubRef;
  roles: RoleRow[];
  workdays: number[];
  plan: ViewPlan;
  today: string;
  role: RoleKey | null;
  done: Set<number>;
  /** What Pendientes needs. null while it loads. */
  src: Sources | Error | null;
  /** What had stock on the days each person's racks were due, once asked. */
  then: Map<RoleKey, StockThen | Error>;
  /** The list of people is on screen: to start, and after "Cambiar". */
  picking: boolean;
  /** Sections and racks left open in Pendientes, so a flag doesn't close them. */
  openRacks: Set<string>;
}

const MAX_CONF_DAYS = 70; // what ic_conf_for_plan returns in one call

export async function renderMiDia(root: HTMLElement, hub: HubRef): Promise<void> {
  root.innerHTML = `
    <main class="c-page">
      ${header({ title: 'Mi día', sub: hub.display_name, back: 'Hubs', side: '<button class="c-btn c-btn--outline c-btn--sm" data-coord>Coordinador</button>' })}
      <div class="ic-stack" id="midia"><div class="c-skeleton" style="height:44px"></div><div class="c-skeleton" style="height:120px"></div><div class="c-skeleton" style="height:360px"></div></div>
    </main>`;
  const box = root.querySelector<HTMLElement>('#midia')!;
  root.querySelector('[data-coord]')!.addEventListener('click', () => void askCoordinador(hub).then((ok) => ok && box.isConnected && go({ name: 'coordinador', hub })));
  try {
    const [today, { hub: cfg, roles }, plan] = await Promise.all([syncServerNow(), fetchHubConfig(hub.hub_slug), fetchTrackedPlan(hub.hub_slug)]);
    if (!plan) {
      if (box.isConnected) box.innerHTML = `<div class="c-empty">${esc(hub.display_name)} no tiene un plan activo. Lo activa el coordinador.</div>`;
      return;
    }
    if (!box.isConnected) return;
    const inPlan = new Set(plan.slots.filter((s) => s.units.length).map((s) => s.role));
    const st: State = {
      hub, plan, today, workdays: cfg.workdays,
      roles: roles.filter((r) => inPlan.has(r.role_key) || (r.active && r.weekly_capacity > 0)),
      role: null,
      picking: true,
      // A draft's marks aren't kept: they would replace the active plan's on this device.
      done: plan.status === 'draft' ? new Set() : readChecks(localStorageOrNone(), hub.hub_slug, plan.id!),
      src: null,
      then: new Map(),
      openRacks: new Set(),
    };
    wire(box, st);
    followToday(box, st);
    paint(box, st);
    st.src = await loadSources(st).catch((e: Error) => e);
    if (box.isConnected) paintPending(box, st);
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar tu día', (e as Error).message);
  }
}

/** A phone left open since yesterday starts over on the new day when it's looked at again. */
function followToday(box: HTMLElement, st: State): void {
  const check = () => {
    if (!box.isConnected) return document.removeEventListener('visibilitychange', check);
    if (document.visibilityState !== 'visible' || localDate(now()) === st.today) return;
    document.removeEventListener('visibilitychange', check);
    refresh();
  };
  document.addEventListener('visibilitychange', check);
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
const visits = (st: State) => st.plan.slots.filter((s) => s.day === st.today && s.role === st.role)
  .flatMap((s) => s.units).sort(byWalk);

// ───────────── page ─────────────

function paint(box: HTMLElement, st: State): void {
  box.innerHTML = `
    ${st.role && !st.picking
      ? `<div class="c-between"><h2 class="c-h2">${esc(label(st))}</h2><button class="c-btn c-btn--ghost c-btn--sm" data-change>Cambiar persona</button></div>`
      : `<div class="c-field"><span class="c-label">¿Quién eres?</span>
      <div class="c-list">${st.roles.map((r) => `<button class="c-list-row" data-role="${r.role_key}"><span class="c-list-row-title">${esc(r.label)}</span></button>`).join('') || '<span class="c-help">Este hub no tiene personas activas.</span>'}</div></div>`}
    ${st.role && !st.picking ? `${route(st)}<section class="ic-pend" id="pend" aria-live="polite"></section>` : ''}`;
  paintPending(box, st);
}

/** Products it was planned with: the same count Cumplimiento measures against. */
function stopText(u: ViewUnit): string {
  const n = Math.round(u.positiveEst);
  const loose = Math.round(u.looseCount);
  return `<span><b>${fmtInt(n)}</b> ${n === 1 ? 'producto' : 'productos'}</span>${loose > 0 ? `<span>Incluye unos ${fmtInt(loose)} sin estante en ese pasillo</span>` : ''}`;
}

function route(st: State): string {
  const vs = visits(st);
  if (!vs.length) return `<div class="c-empty">Hoy no tienes estantes asignados.</div>`;
  const notes = st.plan.slots.filter((s) => s.day === st.today && s.role === st.role).flatMap((s) => s.notes);
  return `
    <section class="c-highlight ic-route-sum" aria-label="Resumen del día">
      <span class="c-label ic-on-teal">${esc(dayTitle(st.today, st.plan, st.today))}</span>
      <div class="c-cells">
        <div class="c-cell"><span>Productos</span><b class="c-num">${fmtInt(slotTotals(vs).positive)}</b></div>
        <div class="c-cell"><span>Estantes marcados</span><b class="c-num" data-marked>${marked(st)}</b></div>
      </div>
    </section>
    ${notes.map((x) => `<div class="c-card ic-note-card">${esc(x)}</div>`).join('')}
    <ol class="ic-route">${vs.map((u) => {
      const on = u.id !== null && st.done.has(u.id);
      return `
        <li class="ic-stop${on ? ' is-done' : ''}">
          <div class="ic-stop-body">
            <b class="ic-stop-key">${esc(u.unitKey)}</b>
            <div class="ic-stop-nums c-num">${stopText(u)}</div>
          </div>
          <button class="ic-check" data-check="${u.id}" role="checkbox" aria-checked="${on}" aria-label="${esc(`Marcar ${u.unitKey} como terminado`)}"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></button>
        </li>`;
    }).join('')}</ol>
    <p class="c-help">${st.plan.status === 'draft' ? 'Es un borrador: las marcas no se guardan.' : 'La marca es solo para ti. Lo que cuenta es lo que confirmas en Retool.'}</p>`;
}

const marked = (st: State) => {
  const vs = visits(st);
  return `${fmtInt(vs.filter((u) => u.id !== null && st.done.has(u.id)).length)} de ${fmtInt(vs.length)}`;
};

// ───────────── pendientes ─────────────

function paintPending(box: HTMLElement, st: State): void {
  const el = box.querySelector<HTMLElement>('#pend');
  if (!el || !st.role || st.picking) return;
  const role = st.role;
  const p = pendingOf(st, role);
  el.innerHTML = `${pendingBody(st, p)}${flaggedCard(st, role)}${arrivedCard(st, p)}`;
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

const LOADING = '<p class="c-help">Leyendo tus pendientes…</p><div class="c-skeleton" style="height:58px"></div>';

/** A folded section: its name and how many products it has. */
const fold = (st: State, key: string, title: string, n: number, body: string) => `
  <details class="c-card ic-card ic-fold" data-rack="${esc(key)}"${st.openRacks.has(key) ? ' open' : ''}>
    <summary><b>${esc(title)}</b><span class="c-tag c-num">${fmtInt(n)}</span></summary>${body}
  </details>`;

/** What this person said isn't there and nobody has fixed yet. */
function flaggedCard(st: State, role: RoleKey): string {
  if (st.src === null || st.src instanceof Error) return '';
  const mine = st.src.flags.filter((f) => f.open && f.role === role);
  if (!mine.length) return '';
  return fold(st, 'fold flagged', 'Marcados como «No está ahí»', mine.length, `
    <ul class="ic-prods">${mine.map((f) => `
      <li><span class="ic-pick-name">${esc(f.name)}<span class="ic-when">${esc([f.rack, f.place, f.sku].filter(Boolean).join(' · '))}</span></span>
        <button class="c-btn c-btn--ghost c-btn--sm" data-undo="${f.id}">Deshacer</button></li>`).join('')}</ul>`);
}

/** Optional work: products that had none when their rack was due and have stock now. */
function arrivedCard(st: State, p: Pending | null): string {
  if (p?.state !== 'ok' || !p.arrived.length) return '';
  const n = p.arrived.reduce((t, r) => t + r.items.length, 0);
  return fold(st, 'fold arrived', '¿Nada que hacer?', n, `
    <p class="c-help">No tenían stock el día que tocaban y ahora sí. Confírmalos solo si te sobra tiempo.</p>
    <div>${p.arrived.map((r) => `
      <details class="ic-exc" data-rack="extra ${esc(r.key)}"${st.openRacks.has(`extra ${r.key}`) ? ' open' : ''}>
        <summary><span class="ic-nowrap">${esc(r.key)}</span><span class="c-num ic-muted">${fmtInt(r.items.length)}</span></summary>
        <ul class="ic-prods">${r.items.map((i) => `<li><span class="ic-pick-name">${esc(i.name)}<span class="ic-when">${esc([i.where || 'sin nivel', i.sku].join(' · '))}</span></span><b class="c-num ic-nowrap">${esc(qtyText(i.qty, i.unit))}</b></li>`).join('')}</ul>
      </details>`).join('')}</div>`);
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
    case 'none_before': return '';
    case 'no_data': return '<p class="c-help">Todavía no hay confirmaciones de este hub, así que no se sabe si te falta algo.</p>';
    case 'stale': return `<p class="c-help">Faltan los datos de ${isYesterday(st, p.expected) ? 'ayer' : esc(dayName(p.expected, st.plan))}. Tus pendientes salen cuando lleguen.</p>`;
    case 'ok': {
      const noFile = p.noFile.length ? '<p class="c-help">De algunos días no hay archivo de inventario, así que no se sabe si quedó algo pendiente.</p>' : '';
      if (p.total === 0) return noFile || '<p class="c-help">No tienes pendientes de otros días.</p>';
      return fold(st, 'fold pending', 'Pendientes de otros días', p.total, `
        <p class="c-help">Tenían stock el día que tocaban y siguen sin confirmar. Si vas y no lo encuentras, toca «No está ahí».</p>
        <div>${p.racks.map((r) => `
          <details class="ic-exc" data-rack="${esc(r.key)}"${st.openRacks.has(r.key) ? ' open' : ''}>
            <summary><span class="ic-pend-rack"><span class="ic-nowrap">${esc(r.key)}</span><span class="ic-when">Tocaba: ${esc(dayShort(r.day, st.plan))}</span></span><span class="c-num ic-muted">${fmtInt(r.items.length)}</span></summary>
            <ul class="ic-prods">${r.items.map((i) => `<li><span class="ic-pick-name">${esc(i.name)}<span class="ic-when">${esc([i.where || 'sin nivel', i.sku].join(' · '))}</span></span><span class="ic-prod-flag"><b class="c-num ic-nowrap">${esc(qtyText(i.qty, i.unit))}</b>${st.plan.status === 'draft' ? '' : `<button class="c-btn c-btn--outline c-btn--sm" data-flag="${esc(i.sku)}" data-flag-rack="${esc(r.key)}" aria-label="${esc(`No está ahí: ${i.name}`)}">No está ahí</button>`}</span></li>`).join('')}</ul>
          </details>`).join('')}</div>
        <p class="c-help">${src.stockDate ? `La cantidad es el stock del ${esc(formatShortDay(src.stockDate))}.` : 'La cantidad es la última confirmada.'}</p>`) + noFile;
    }
  }
}

const isYesterday = (st: State, d: string) => d === addDays(st.today, -1);

// ───────────── actions ─────────────

function wire(box: HTMLElement, st: State): void {
  box.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button');
    if (!b) return;
    const { role, check, flag, flagRack, undo } = b.dataset;
    if (flag && flagRack) return void onFlag(box, st, b, flag, flagRack);
    if (undo) return void onUndo(box, st, b, Number(undo));
    if (check !== undefined) return onCheck(box, st, b);
    if (role) {
      st.role = role as RoleKey;
      st.picking = false;
      st.openRacks.clear();
    } else if (b.dataset.change !== undefined) st.picking = true;
    else return;
    paint(box, st);
    window.scrollTo(0, 0);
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
