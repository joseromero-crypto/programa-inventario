// Hub › Plan (spec 7.2, 5.1): generate a draft, review it week × role × day, move locations, activate.
// Every write asks for the admin PIN once (ic-admin); the PIN is never kept. Without a PIN only the active
// plan shows; the admin's or the hub's PIN opens its draft until leaving the hub. A draft can be seen in Mi día
// and Seguimiento (draftSession), and the active plan is edited through a copy (edit.ts).
import { generate } from '../generator';
import type { ExceptionCode, Layer, RoleKey } from '../generator/types';
import { syncServerNow } from '../lib/sources/clock';
import { fetchHubConfig, loadGeneratorInput, type HubConfigRow, type RoleRow } from '../lib/plan/inputs';
import { dayStats, isSheetPlan, slotTotals, toDraftPayload, viewFromPayload, type ExceptionRow, type StoredReport, type ViewPlan, type ViewSlot, type ViewUnit } from '../lib/plan/model';
import { editOf, planChanges, type PlanChange } from '../lib/plan/edit';
import { activatePlan, checkHubPin, discardEdit, fetchPlan, fetchPlanHeads, moveUnit, publishEdit, saveDraft, startEdit } from '../lib/plan/store';
import { draftShown, draftsOpen, hideDraft, openDrafts, showDraft } from '../lib/draftSession';
import { cycleName, dayInWeek, dayName, dayShort, momentName, weekdayOf } from '../lib/dayLabel';
import type { DraftPayload } from '../../supabase/functions/_shared/plan_admin';
import type { HubRef } from '../router';
import { paintDraftBar } from './draftBar';
import { mountClose } from './planClose';
import { priorityAlert } from './priorityParts';
import { errorBox, esc, fmtInt, header, loadBar, pinDialog, toast } from '../ui';

const LAYER_LABEL: Record<Layer, string> = {
  priority: 'Prioridad',
  cold_room: 'Frescos',
  tier0: 'Tier 0',
  freezer: 'Congeladores',
  tier_weekly: 'Tiers semanales',
  rotation: 'Rotación mensual',
  unidentified: 'Sin identificar',
};
const LAYER_ORDER: Layer[] = ['priority', 'cold_room', 'tier0', 'freezer', 'tier_weekly', 'rotation', 'unidentified'];

const EXC_LABEL: Record<ExceptionCode, string> = {
  AISLE_ONLY: 'Solo pasillo (se confirman al visitar el pasillo)',
  NO_POSITION: 'Sin posición en el sorting',
  UNKNOWN_CODE: 'Código sin regla',
  FROZEN_NO_FREEZER: 'Congelado sin congelador',
  NOT_IN_MV: 'No está en Masterview',
  DUP_POSITION: 'Posición duplicada',
  IGNORED_CODE: 'Código marcado como ignorar',
};
const EXC_ROWS_SHOWN = 300;

type Tab = 'preview' | 'draft' | 'active';

interface State {
  hub: HubRef;
  cfg: HubConfigRow;
  roles: RoleRow[];
  today: string;
  /** The hub has a saved draft, open here or not. */
  hasDraft: boolean;
  /** null also while no PIN has opened it. */
  draft: ViewPlan | null;
  active: ViewPlan | null;
  preview: { view: ViewPlan; payload: DraftPayload } | null;
  tab: Tab | null;
  week: number;
  /** Phone: the days opened in the week breakdown. */
  openDays: Set<string>;
  /** What the last action left to say. */
  notice: string;
}

const r0 = (n: number) => fmtInt(Math.round(n));

export async function renderPlan(root: HTMLElement, hub: HubRef): Promise<void> {
  root.innerHTML = `
    <main class="c-page c-page--wide">
      ${header({ title: 'Plan', sub: hub.display_name, back: hub.display_name })}
      <div class="ic-stack" id="plan"><div class="c-skeleton" style="height:120px"></div><div class="c-skeleton" style="height:420px"></div></div>
    </main>`;
  const box = root.querySelector<HTMLElement>('#plan')!;
  try {
    const [today, { hub: cfg, roles }, heads] = await Promise.all([syncServerNow(), fetchHubConfig(hub.hub_slug), fetchPlanHeads(hub.hub_slug)]);
    const [draft, active] = await Promise.all([heads.draft && draftsOpen(hub.hub_slug) ? fetchPlan(heads.draft) : null, heads.active ? fetchPlan(heads.active) : null]);
    if (!box.isConnected) return;
    const st: State = { hub, cfg, roles, today, hasDraft: heads.draft !== null, draft, active, preview: null, tab: draft ? 'draft' : active ? 'active' : null, week: 1, openDays: new Set(), notice: '' };
    st.week = currentWeek(shown(st), today);
    paint(box, st);
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar el plan', (e as Error).message);
  }
}

function shown(st: State): ViewPlan | null {
  if (st.tab === 'preview') return st.preview?.view ?? null;
  if (st.tab === 'draft') return st.draft;
  if (st.tab === 'active') return st.active;
  return null;
}

function currentWeek(p: ViewPlan | null, today: string): number {
  if (!p) return 1;
  const s = p.slots.find((x) => x.day >= today);
  return s?.week ?? 1;
}

async function reload(box: HTMLElement, st: State, tab: Tab): Promise<void> {
  const heads = await fetchPlanHeads(st.hub.hub_slug);
  st.hasDraft = heads.draft !== null;
  if (!heads.draft && draftShown()) hideDraft();
  paintDraftBar();
  [st.draft, st.active] = await Promise.all([heads.draft && draftsOpen(st.hub.hub_slug) ? fetchPlan(heads.draft) : null, heads.active ? fetchPlan(heads.active) : null]);
  st.tab = tab === 'draft' && !st.draft ? (st.active ? 'active' : null) : tab;
  if (box.isConnected) paint(box, st);
}

// ───────────── page ─────────────

function paint(box: HTMLElement, st: State): void {
  const p = shown(st);
  box.innerHTML = `
    ${tabsAndActions(st)}
    ${st.notice ? `<div class="c-highlight c-highlight--ink" role="status"><span>${esc(st.notice)}</span></div>` : ''}
    ${p && p === st.draft && editOf(p) !== null ? changesCard(st) : ''}
    ${p ? planBody(p, st) : emptyState(st)}`;
  wire(box, st);
  const closeEl = box.querySelector<HTMLElement>('#plan-close');
  if (p && closeEl) void mountClose(closeEl, p, st.roles, st.today, () => reload(box, st, st.tab ?? 'active'));
}

function emptyState(st: State): string {
  return `<div class="c-empty">${esc(st.hub.display_name)} todavía no tiene plan. Usa “Generar borrador” para armar el ciclo de ${st.cfg.cycle_weeks} semanas.</div>`;
}

function tabsAndActions(st: State): string {
  const tabs: [Tab, string][] = [];
  if (st.preview) tabs.push(['preview', 'Borrador sin guardar']);
  const editing = editOf(st.draft) !== null;
  if (st.draft) tabs.push(['draft', editing ? 'Cambios al plan' : 'Borrador guardado']);
  if (st.active) tabs.push(['active', 'Plan activo']);
  const p = shown(st);
  // One loud teal element per view: the next step for what's on screen.
  const primary = st.tab === 'preview' ? 'save' : st.tab === 'draft' ? (editing ? 'publish' : 'activate') : 'generate';
  const onDraft = st.tab === 'draft';
  const btn = (action: string, label: string) => `<button class="c-btn ${primary === action ? 'c-btn--teal' : 'c-btn--outline'}" data-action="${action}">${esc(label)}</button>`;
  return `
    <section class="ic-plan-top">
      <div class="c-between">
        ${tabs.length > 1 ? `<div class="c-seg" role="tablist">${tabs.map(([t, l]) => `<button role="tab" data-tab="${t}" class="${st.tab === t ? 'is-active' : ''}">${esc(l)}</button>`).join('')}</div>` : `<span class="c-label">${tabs[0] ? esc(tabs[0][1]) : ''}</span>`}
        <div class="c-row ic-actions">
          ${st.hasDraft && !st.draft ? btn('unlock', 'Ver borrador guardado') : ''}
          ${onDraft && draftShown() === null ? btn('show', 'Ver borrador en pantallas') : ''}
          ${st.tab === 'active' && !editing ? btn('edit', 'Editar plan activo') : ''}
          ${onDraft && editing ? btn('discard', 'Descartar') + btn('publish', 'Publicar cambios') : btn('generate', 'Generar borrador')}
          ${st.tab === 'preview' ? btn('save', 'Guardar borrador') : ''}
          ${onDraft && !editing ? btn('activate', 'Activar') : ''}
        </div>
      </div>
      ${p ? `<p class="c-sub">${esc(planLine(p, st))}</p>` : ''}
      <div id="plan-progress"></div>
    </section>`;
}

function planLine(p: ViewPlan, st: State): string {
  const weeks = cycleName(p);
  const gw = p.slots[0]?.globalWeek;
  const global = gw ? `, semana global ${gw}` : '';
  if (p.status === 'preview') return `Ciclo de ${weeks}${global}. Todavía no está guardado: revisa y guarda el borrador para poder mover ubicaciones.`;
  if (p.status === 'draft' && editOf(p) !== null) return `Copia del plan activo: ${weeks}${global}. Mueve ubicaciones de hoy en adelante; Mi día sigue igual hasta que publiques.`;
  if (p.status === 'draft') return `Borrador del ciclo ${p.cycleNo}: ${weeks}${global}. Guardado ${p.createdAt ? momentName(new Date(p.createdAt), p) : ''}. Mueve ubicaciones si hace falta y luego actívalo.${st.active ? ' Al activarlo, el plan activo actual se cierra sin cambios.' : ''}`;
  if (isSheetPlan(p)) return `Programa de la hoja: ${weeks}${global}. Importado ${p.activatedAt ? momentName(new Date(p.activatedAt), p) : ''}. Se cambia aquí con “Editar plan activo”, o en la hoja y se vuelve a importar en Administración.`;
  return `Ciclo ${p.cycleNo}: ${weeks}${global}. Activo desde ${p.activatedAt ? momentName(new Date(p.activatedAt), p) : ''}.`;
}

const changesOf = (st: State): PlanChange[] => (st.active && st.draft ? planChanges(st.active, st.draft, st.today) : []);

function changesCard(st: State): string {
  if (!st.active || st.active.id !== editOf(st.draft)) return errorBox('El plan activo cambió', 'Estos cambios ya no se pueden publicar. Descártalos y vuelve a empezar.');
  const list = changesOf(st);
  const place = (x: PlanChange['from']) => `${dayName(x.day, st.active!)}, ${roleLabel(st, x.role as RoleKey)}`;
  return `<section class="c-card ic-card"><h2 class="ic-subhead ic-mt0">${list.length ? `${fmtInt(list.length)} ${list.length === 1 ? 'cambio' : 'cambios'} sin publicar` : 'Sin cambios todavía'}</h2>
    ${list.length ? `<ul class="ic-changes">${list.map((c) => `<li><b class="ic-nowrap">${esc(c.unitKey)}</b> <span class="ic-small">${esc(place(c.from))} → ${esc(place(c.to))}</span>${c.applies ? '' : ' <span class="c-tag c-tag--ink">Su día ya pasó: no se aplica</span>'}</li>`).join('')}</ul>` : '<p class="c-help">Toca una ubicación del plan para moverla.</p>'}</section>`;
}

function planBody(p: ViewPlan, st: State): string {
  const report = p.report;
  const basisLabel = report.basis === 'catalog' ? 'SKUs' : 'esperados con stock';
  const normal = p.slots.filter((s) => !s.extra);
  const capacity = normal.reduce((t, s) => t + s.capacity, 0);
  const load = normal.reduce((t, s) => t + slotTotals(s.units).load, 0);
  const locations = new Set(p.slots.flatMap((s) => s.units.map((u) => u.unitKey))).size;
  const excTotal = report.exceptionList?.length ?? Object.values(report.exceptions ?? {}).reduce((a, b) => a + b, 0);

  return `
    ${catalogueCard(report.catalogue)}
    <div class="c-grid ic-stats">
      ${stat(`Carga (${basisLabel})`, r0(load))}
      ${stat('Guía de capacidad', r0(capacity))}
      ${stat('Ubicaciones', fmtInt(locations))}
      ${isSheetPlan(p) ? '' : stat('Excepciones', fmtInt(excTotal))}
    </div>
    ${priorityCard(report.priority)}
    ${rolesCard(p, st)}
    ${report.messages?.length ? `<section class="c-card ic-card"><h2 class="ic-subhead">Reporte de carga</h2><ul class="ic-msgs">${report.messages.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></section>` : ''}
    ${weekGrid(p, st)}
    ${p.id !== null && !isSheetPlan(p) && editOf(p) === null ? '<div id="plan-close"></div>' : ''}
    ${exceptionsPanel(report.exceptionList ?? [])}`;
}

const MISSING: Record<string, string> = {
  NO_POSITION: 'sin posición en el sorting',
  FROZEN_NO_FREEZER: 'congelados sin congelador',
  IGNORED_CODE: 'en códigos marcados como «no se confirma»',
  AISLE_ONLY: 'solo con pasillo',
  NO_VISIT: 'en ubicaciones sin día',
};

/** The rule of the plan: every product has a day. Plans saved before 2026-12-18 don't have the count. */
function catalogueCard(c: StoredReport['catalogue']): string {
  if (!c) return '';
  const left = c.total - c.scheduled;
  if (left === 0) return `<section class="c-card ic-card"><b>Catálogo completo: los ${fmtInt(c.total)} productos tienen día en el ciclo.</b></section>`;
  return `<div class="c-highlight c-highlight--ink ic-banner"><b>Catálogo: ${fmtInt(c.scheduled)} de ${fmtInt(c.total)} productos tienen día. ${left === 1 ? 'Falta 1' : `Faltan ${fmtInt(left)}`}.</b>
    <span>${c.missing.map((m) => `${fmtInt(m.skus)} ${esc(MISSING[m.code] ?? m.code)}`).join(' · ')}.</span>
    <span>${fmtInt(c.missingWithStock)} pueden tener stock. Se arreglan en el sorting o en los códigos especiales de Configuración; la lista está en Excepciones.</span></div>`;
}

/** The weekly priority racks of the plan and the alert. Plans saved before the list existed have none. */
function priorityCard(p: StoredReport['priority']): string {
  if (!p || (p.racks.length === 0 && !p.alert)) return '';
  const rows = p.days.map((d) => `
    <div class="ic-role">
      <div class="c-between"><b>${esc(weekdayOf(d.dow))}</b><span class="c-num ic-nowrap">${r0(d.used)} / ${r0(d.capacity)} lugares</span></div>
      ${loadBar(d.used, d.capacity * 1.05)}
      <div class="ic-units">${p.racks.filter((r) => r.days.includes(d.dow)).map((r) => `<span class="ic-unit" title="${esc(`${r.key}: ${r.level1 + r.level2} con prioridad de ${Math.round(r.load)} con stock`)}">${esc(r.key)}</span>`).join('') || '<span class="ic-muted ic-small">Sin estantes</span>'}</div>
    </div>`).join('');
  const levels = p.levels.filter((l) => l.total > 0).map((l) => `<span class="ic-nowrap">${fmtInt(l.covered)} de ${fmtInt(l.total)} SKUs de nivel ${l.level}</span>`).join(' · ');
  return `<section class="c-card ic-card"><h2 class="ic-subhead">Prioridad de cada semana</h2>${levels ? `<p class="c-help c-num">${levels}</p>` : ''}<div class="ic-roles">${rows}</div></section>${priorityAlert(p.alert)}`;
}

const stat = (label: string, value: string) => `<div class="c-stat"><span class="c-stat-label">${esc(label)}</span><span class="c-stat-value">${value}</span></div>`;

function roleLabel(st: State, key: RoleKey): string {
  return st.roles.find((r) => r.role_key === key)?.label ?? key;
}

function planRoleKeys(p: ViewPlan, st: State): RoleKey[] {
  const present = new Set(p.slots.map((s) => s.role));
  return st.roles.map((r) => r.role_key).filter((k) => present.has(k));
}

function rolesCard(p: ViewPlan, st: State): string {
  const sections = new Map((p.report.roles ?? []).map((r) => [r.role, r.section]));
  const rows = planRoleKeys(p, st).map((k) => {
    const slots = p.slots.filter((s) => s.role === k && !s.extra);
    const cap = slots.reduce((t, s) => t + s.capacity, 0);
    const load = slots.reduce((t, s) => t + slotTotals(s.units).load, 0);
    const d = dayStats(slots);
    return `
      <div class="ic-role">
        <div class="c-between"><b>${esc(roleLabel(st, k))}</b><span class="c-num ic-nowrap">${r0(load)} <span class="ic-muted">· guía ${r0(cap)}</span></span></div>
        ${loadBar(load, cap)}
        ${d ? `<dl class="ic-role-days">
          <div><dt>Días</dt><dd class="c-num">${fmtInt(d.days)}</dd></div>
          <div><dt>Promedio</dt><dd class="c-num">${r0(d.avg)}</dd></div>
          <div><dt>Mínimo</dt><dd class="c-num">${r0(d.min.load)}</dd><dd class="ic-role-when">${esc(dayShort(d.min.day, p))}</dd></div>
          <div><dt>Máximo</dt><dd class="c-num">${r0(d.max.load)}</dd><dd class="ic-role-when">${esc(dayShort(d.max.day, p))}</dd></div>
        </dl>` : ''}
        ${sections.get(k) ? `<span class="ic-muted ic-small">Sección ${esc(sections.get(k))}</span>` : ''}
      </div>`;
  });
  return `<section class="c-card ic-card"><h2 class="ic-subhead">Carga por rol en el ciclo</h2><p class="c-help">Días con ubicaciones por confirmar, y la carga de cada uno: promedio, el día con menos y el día con más.</p><div class="ic-roles">${rows.join('')}</div></section>`;
}

// ───────────── week × role × day grid ─────────────

function weekGrid(p: ViewPlan, st: State): string {
  const weeks = [...new Set(p.slots.map((s) => s.week))].sort((a, b) => a - b);
  if (!weeks.includes(st.week)) st.week = weeks[0] ?? 1;
  const slots = p.slots.filter((s) => s.week === st.week);
  const days = [...new Set(slots.map((s) => s.day))].sort();
  const roleKeys = planRoleKeys(p, st);
  const gw = slots[0]?.globalWeek;
  const movable = p.status === 'draft';

  const rows = roleKeys.filter((k) => slots.some((s) => s.role === k && !s.extra)).map((k) => `
    <tr><th scope="row">${esc(roleLabel(st, k))}</th>${days.map((d) => {
      const s = slots.find((x) => x.role === k && x.day === d && !x.extra);
      return `<td>${s ? cell(s, movable && d >= st.today) : '<span class="ic-muted">—</span>'}</td>`;
    }).join('')}${weekTotal(slots.filter((s) => s.role === k && !s.extra))}</tr>`);
  const extras = slots.filter((s) => s.extra);
  if (extras.length) {
    rows.push(`<tr class="ic-extra-row"><th scope="row">Bloque extra<span class="ic-muted ic-small">fuera de capacidad</span></th>${days.map((d) => {
      const s = extras.find((x) => x.day === d);
      return `<td>${s ? `<span class="ic-muted ic-small">${esc(roleLabel(st, s.role))}</span>${cell(s, movable && d >= st.today)}` : ''}</td>`;
    }).join('')}${weekTotal(extras)}</tr>`);
  }

  return `
    <section class="ic-week">
      <div class="c-between">
        <h2 class="c-h2">Semana ${st.week}${gw ? ` <span class="ic-muted ic-small">semana global ${gw}</span>` : ''}</h2>
        <div class="c-seg" role="tablist" aria-label="Semana">${weeks.map((w) => `<button data-week="${w}" class="${w === st.week ? 'is-active' : ''}">Semana ${w}</button>`).join('')}</div>
      </div>
      ${movable ? '<p class="c-help">Toca una ubicación para moverla a otro día o rol. Los días que ya pasaron no se cambian.</p>' : ''}
      <div class="c-table-wrap ic-grid-wrap">
        <table class="c-table ic-grid">
          <thead><tr><th>Rol</th>${days.map((d) => `<th${d === st.today ? ' class="is-today"' : ''}>${esc(dayInWeek(d))}${d === st.today ? ' · hoy' : ''}</th>`).join('')}<th>Total de la semana</th></tr></thead>
          <tbody>${rows.join('')}</tbody>
          <tfoot><tr><th scope="row">Total del día${extras.length ? '<span class="ic-muted ic-small">con bloque extra</span>' : ''}</th>${days.map((d) => `<td class="ic-total">${totalNums(slots.filter((s) => s.day === d))}</td>`).join('')}<td class="ic-total">${totalNums(slots)}</td></tr></tfoot>
        </table>
      </div>
      ${dayCards(slots, days, roleKeys, st, movable)}
    </section>`;
}

/** The same week on a phone: one card per day with its total, opened to see each role, and the week's total at the end. */
function dayCards(slots: ViewSlot[], days: string[], roleKeys: RoleKey[], st: State, movable: boolean): string {
  if (!days.some((d) => st.openDays.has(d))) {
    const first = days.includes(st.today) ? st.today : days[0];
    if (first) st.openDays.add(first);
  }
  const cards = days.map((d) => {
    const of = slots.filter((s) => s.day === d);
    const roles = roleKeys.flatMap((k) => of.filter((s) => s.role === k && !s.extra)).concat(of.filter((s) => s.extra));
    return `
      <details class="c-card ic-day" data-open-day="${d}"${st.openDays.has(d) ? ' open' : ''}>
        <summary><b class="ic-day-name">${esc(dayInWeek(d))}${d === st.today ? ' · hoy' : ''}</b>${totalNums(of)}<span class="ic-chev" aria-hidden="true">›</span></summary>
        ${roles.map((s) => `<div class="ic-day-role"><h3>${esc(roleLabel(st, s.role))}${s.extra ? ' <span class="ic-muted ic-small">bloque extra, fuera de capacidad</span>' : ''}</h3>${cell(s, movable && d >= st.today)}</div>`).join('')}
      </details>`;
  }).join('');
  const line = (label: string, of: ViewSlot[]) => (of.length ? `<div class="ic-day-line"><span>${esc(label)}</span>${totalNums(of)}</div>` : '');
  return `
    <div class="ic-days">${cards}
      <div class="c-card ic-day-total">
        <div class="ic-day-line"><b>Total de la semana</b>${totalNums(slots)}</div>
        ${roleKeys.map((k) => line(roleLabel(st, k), slots.filter((s) => s.role === k && !s.extra))).join('')}
        ${line('Bloque extra', slots.filter((s) => s.extra))}
      </div>
    </div>`;
}

/** Products on the locations of these visits and those expected with stock. */
function totalNums(slots: ViewSlot[]): string {
  const t = slotTotals(slots.flatMap((s) => s.units));
  return `<div class="ic-cell-nums"><b class="c-num">${fmtInt(t.skus)} SKUs</b><span class="c-num">${fmtInt(t.positive)} con stock</span></div>`;
}

/** What a person gets in the whole week. */
const weekTotal = (slots: ViewSlot[]): string => `<td class="ic-total">${totalNums(slots)}</td>`;

function cell(s: ViewSlot, movable: boolean): string {
  const t = slotTotals(s.units);
  const groups = LAYER_ORDER.map((layer) => {
    const us = s.units.filter((u) => u.layer === layer);
    if (!us.length) return '';
    const label = layer === 'freezer' ? `Congeladores grupo ${s.globalWeek % 2 === 1 ? 'A' : 'B'}` : LAYER_LABEL[layer];
    return `<div class="ic-layer"><span class="ic-layer-label">${esc(label)}</span><div class="ic-units">${us.map((u) => unitChip(u, s, movable)).join('')}</div></div>`;
  }).join('');
  return `
    <div class="ic-cell">
      <div class="ic-cell-nums"><b class="c-num">${fmtInt(t.skus)} SKUs</b><span class="c-num">${fmtInt(t.positive)} con stock</span></div>
      ${s.extra ? '' : loadBar(t.load, s.capacity)}
      ${s.extra ? '' : `<span class="ic-muted ic-small c-num ic-nowrap">carga ${r0(t.load)} · guía ${r0(s.capacity)}</span>`}
      ${groups || '<span class="ic-muted ic-small">Sin ubicaciones</span>'}
      ${s.notes.map((n) => `<span class="ic-note">${esc(n)}</span>`).join('')}
    </div>`;
}

function unitChip(u: ViewUnit, s: ViewSlot, movable: boolean): string {
  const title = `${u.unitKey}: ${Math.round(u.skuCount + u.looseCount)} SKUs, ${Math.round(u.positiveEst)} con stock${u.moved ? ' (movida)' : ''}`;
  const cls = `ic-unit${u.moved ? ' is-moved' : ''}`;
  return movable && u.id !== null
    ? `<button class="${cls}" data-su="${u.id}" data-day="${s.day}" data-role="${s.role}" data-extra="${s.extra}" title="${esc(title)}">${esc(u.unitKey)}</button>`
    : `<span class="${cls}" title="${esc(title)}">${esc(u.unitKey)}</span>`;
}

// ───────────── exceptions ─────────────

function exceptionsPanel(list: ExceptionRow[]): string {
  if (!list.length) return '';
  const byCode = new Map<ExceptionCode, ExceptionRow[]>();
  for (const e of list) (byCode.get(e[0]) ?? byCode.set(e[0], []).get(e[0])!).push(e);
  const groups = [...byCode].sort((a, b) => b[1].length - a[1].length).map(([code, rows]) => `
    <details class="ic-exc">
      <summary><span>${esc(EXC_LABEL[code] ?? code)}</span><span class="c-tag c-tag--on-white c-num">${fmtInt(rows.length)}</span></summary>
      <div class="c-table-wrap"><table class="c-table">
        <thead><tr><th>Producto</th><th>SKU</th><th>Posición en sorting</th><th>Dónde se cubre</th></tr></thead>
        <tbody>${rows.slice(0, EXC_ROWS_SHOWN).map(([, sku, name, rawPos, unitKey, aisle]) => `
          <tr><td>${esc(name)}</td><td class="ic-nowrap">${esc(sku ?? '—')}</td><td class="ic-nowrap">${esc(rawPos || '—')}</td>
          <td>${unitKey ? esc(unitKey) : aisle ? `buscar en pasillo ${esc(aisle)}` : '<span class="ic-muted">sin ubicación</span>'}</td></tr>`).join('')}</tbody>
      </table></div>
      ${rows.length > EXC_ROWS_SHOWN ? `<p class="c-help">Se muestran ${EXC_ROWS_SHOWN} de ${fmtInt(rows.length)}.</p>` : ''}
    </details>`).join('');
  return `<section class="c-card ic-card"><h2 class="ic-subhead">Excepciones <span class="ic-muted">por tipo</span></h2>${groups}</section>`;
}

// ───────────── actions ─────────────

function wire(box: HTMLElement, st: State): void {
  box.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    st.tab = b.dataset.tab as Tab;
    st.notice = '';
    st.week = currentWeek(shown(st), st.today);
    paint(box, st);
  }));
  box.querySelectorAll<HTMLButtonElement>('[data-week]').forEach((b) => b.addEventListener('click', () => {
    st.week = Number(b.dataset.week);
    paint(box, st);
  }));
  box.querySelectorAll<HTMLDetailsElement>('[data-open-day]').forEach((d) => d.addEventListener('toggle', () => {
    if (d.open) st.openDays.add(d.dataset.openDay!);
    else st.openDays.delete(d.dataset.openDay!);
  }));
  box.querySelector('[data-action="generate"]')?.addEventListener('click', () => void onGenerate(box, st));
  box.querySelector('[data-action="save"]')?.addEventListener('click', () => void onSave(box, st));
  const on = (action: string, run: () => unknown) => box.querySelector(`[data-action="${action}"]`)?.addEventListener('click', () => void run());
  on('unlock', () => onUnlock(box, st));
  on('show', () => {
    showDraft(st.hub);
    paintDraftBar();
    toast('Abre Mi día o Seguimiento para ver el borrador');
    paint(box, st);
  });
  on('edit', () => onEdit(box, st));
  on('publish', () => onPublish(box, st));
  on('discard', () => onDiscard(box, st));
  const publish = box.querySelector<HTMLButtonElement>('[data-action="publish"]');
  if (publish) publish.disabled = st.active?.id !== editOf(st.draft) || !changesOf(st).some((c) => c.applies);
  box.querySelector('[data-action="activate"]')?.addEventListener('click', () => void onActivate(box, st));
  box.querySelectorAll<HTMLButtonElement>('[data-su]').forEach((b) => b.addEventListener('click', () => void onMove(box, st, b)));
}

async function onGenerate(box: HTMLElement, st: State): Promise<void> {
  const progress = box.querySelector<HTMLElement>('#plan-progress')!;
  box.querySelectorAll<HTMLButtonElement>('.ic-actions button').forEach((b) => (b.disabled = true));
  progress.innerHTML = '<p class="c-help">Leyendo sorting, Masterview, tiers y stock…</p>';
  try {
    const loaded = await loadGeneratorInput(st.hub.hub_slug);
    progress.innerHTML = '<p class="c-help">Armando el plan…</p>';
    await new Promise((r) => setTimeout(r, 0)); // let the message paint before the generator runs
    const plan = generate(loaded.input);
    const payload = toDraftPayload(plan, loaded.input.hub.walkingOrder, {
      sorting_updated_at: loaded.sortingVersion,
      anchor_monday: loaded.input.anchorMonday,
      sizing_basis: loaded.input.hub.sizingBasis,
      counts: loaded.counts,
    });
    st.preview = { view: viewFromPayload(payload), payload };
    st.tab = 'preview';
    st.week = currentWeek(st.preview.view, st.today);
    if (box.isConnected) paint(box, st);
  } catch (e) {
    if (!box.isConnected) return;
    box.querySelectorAll<HTMLButtonElement>('.ic-actions button').forEach((b) => (b.disabled = false));
    progress.innerHTML = errorBox('No se pudo generar el borrador', (e as Error).message);
  }
}

async function onUnlock(box: HTMLElement, st: State): Promise<void> {
  const done = await pinDialog({
    title: 'Ver borrador guardado',
    text: 'Queda abierto en esta pestaña hasta que salgas del hub.',
    confirm: 'Ver',
    busy: 'Revisando…',
    pinLabel: 'PIN del hub o de administración',
    run: async (pin) => {
      await checkHubPin(pin, st.hub.hub_slug);
      openDrafts(st.hub.hub_slug);
    },
  });
  if (done) await reload(box, st, 'draft');
}

async function onEdit(box: HTMLElement, st: State): Promise<void> {
  const active = st.active;
  if (!active?.id) return;
  const done = await pinDialog({
    title: 'Editar plan activo',
    text: `Se hace una copia para mover ubicaciones de hoy en adelante. Mi día sigue igual hasta que publiques.${st.hasDraft ? ' El borrador guardado de este hub se borra y no se puede recuperar.' : ''}${isSheetPlan(active) ? ' Si después se vuelve a importar la hoja, estos cambios se pierden.' : ''}`,
    confirm: st.hasDraft ? 'Borrar borrador y editar' : 'Editar',
    busy: 'Copiando…',
    run: async (pin) => {
      await startEdit(pin, active.id!, st.hasDraft);
      openDrafts(st.hub.hub_slug);
    },
  });
  if (!done) return;
  hideDraft();
  st.notice = '';
  await reload(box, st, 'draft');
}

async function onPublish(box: HTMLElement, st: State): Promise<void> {
  const draft = st.draft;
  if (!draft?.id) return;
  const n = changesOf(st).filter((c) => c.applies).length;
  let skipped: string[] = [];
  const done = await pinDialog({
    title: 'Publicar cambios',
    text: `${n === 1 ? 'Se aplica 1 cambio' : `Se aplican ${fmtInt(n)} cambios`} al plan activo de ${st.hub.display_name}, y ya se ven en Mi día. Los días pasados y el ciclo no cambian.`,
    confirm: 'Publicar',
    busy: 'Publicando…',
    run: async (pin) => {
      skipped = (await publishEdit(pin, draft.id!)).skipped.map((s) => s.unit_key);
    },
  });
  if (!done) return;
  toast('Cambios publicados');
  hideDraft();
  st.notice = skipped.length ? `No se aplicó lo de un día que ya pasó: ${skipped.join(', ')}.` : '';
  await reload(box, st, 'active');
}

async function onDiscard(box: HTMLElement, st: State): Promise<void> {
  const draft = st.draft;
  if (!draft?.id) return;
  const done = await pinDialog({
    title: 'Descartar cambios',
    text: 'Se borra esta copia. El plan activo se queda como está.',
    confirm: 'Descartar',
    busy: 'Descartando…',
    run: async (pin) => {
      await discardEdit(pin, draft.id!);
    },
  });
  if (!done) return;
  toast('Cambios descartados');
  hideDraft();
  await reload(box, st, 'active');
}

async function onSave(box: HTMLElement, st: State): Promise<void> {
  const payload = st.preview?.payload;
  if (!payload) return;
  const done = await pinDialog({
    title: 'Guardar borrador',
    text: st.hasDraft ? 'Reemplaza el borrador guardado. El plan activo no cambia.' : 'Guarda el borrador para poder mover ubicaciones y activarlo. El plan activo no cambia.',
    confirm: 'Guardar',
    run: async (pin) => {
      await saveDraft(pin, payload);
      openDrafts(st.hub.hub_slug);
    },
  });
  if (!done) return;
  st.preview = null;
  toast('Borrador guardado');
  await reload(box, st, 'draft');
}

async function onActivate(box: HTMLElement, st: State): Promise<void> {
  const draft = st.draft;
  if (!draft?.id) return;
  const done = await pinDialog({
    title: 'Activar plan',
    text: st.active
      ? `El borrador pasa a ser el plan de ${st.hub.display_name}. El plan activo (ciclo ${st.active.cycleNo}) se cierra tal como está: las semanas pasadas no se reescriben.`
      : `El borrador pasa a ser el plan de ${st.hub.display_name} y aparece en Mi día.`,
    confirm: 'Activar',
    run: async (pin) => {
      await activatePlan(pin, draft.id!);
    },
  });
  if (!done) return;
  toast('Plan activado');
  hideDraft();
  await reload(box, st, 'active');
}

async function onMove(box: HTMLElement, st: State, chip: HTMLButtonElement): Promise<void> {
  const draft = st.draft;
  if (!draft?.id) return;
  const id = Number(chip.dataset.su);
  const fromDay = chip.dataset.day!;
  const fromRole = chip.dataset.role as RoleKey;
  const unit = draft.slots.flatMap((s) => s.units).find((u) => u.id === id);
  if (!unit) return;
  const targets = draft.slots.filter((s) => !s.extra && s.day >= st.today);
  const days = [...new Set(targets.map((s) => s.day))].sort();
  const roles = planRoleKeys(draft, st).filter((k) => targets.some((s) => s.role === k));
  const fields = `
    <div class="ic-move-from"><b>${esc(unit.unitKey)}</b><span class="ic-muted">${fmtInt(Math.round(unit.skuCount + unit.looseCount))} SKUs · ${fmtInt(Math.round(unit.positiveEst))} con stock · ahora ${esc(dayName(fromDay, draft))}, ${esc(roleLabel(st, fromRole))}${chip.dataset.extra === 'true' ? ' (bloque extra)' : ''}</span></div>
    <label class="c-field"><span class="c-label">Día</span>
      <select class="c-select c-select--sm" name="day">${days.map((d) => {
        return `<option value="${d}"${d === fromDay ? ' selected' : ''}>${esc(dayName(d, draft))}</option>`;
      }).join('')}</select></label>
    <label class="c-field"><span class="c-label">Rol</span>
      <select class="c-select c-select--sm" name="role">${roles.map((k) => `<option value="${k}"${k === fromRole ? ' selected' : ''}>${esc(roleLabel(st, k))}</option>`).join('')}</select></label>`;
  const done = await pinDialog({
    title: 'Mover ubicación',
    pinLabel: 'PIN del hub o de administración',
    text: 'Se mueve solo esta visita; las otras semanas no cambian.',
    confirm: 'Mover',
    fieldsHtml: fields,
    run: async (pin, modal) => {
      const day = modal.querySelector<HTMLSelectElement>('select[name="day"]')!.value;
      const role = modal.querySelector<HTMLSelectElement>('select[name="role"]')!.value as RoleKey;
      if (!targets.some((s) => s.day === day && s.role === role)) throw new Error(`${roleLabel(st, role)} no trabaja ese día en el plan.`);
      if (day === fromDay && role === fromRole && chip.dataset.extra !== 'true') throw new Error('La ubicación ya está en ese día y rol.');
      await moveUnit(pin, draft.id!, id, day, role);
      st.week = targets.find((s) => s.day === day)!.week;
    },
  });
  if (!done) return;
  toast(`${unit.unitKey} movida`);
  await reload(box, st, 'draft');
}
