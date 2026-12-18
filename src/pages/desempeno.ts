// Administración › Desempeño (app spec, section 6, screen 4): what each person confirms per day against their
// capacity, last 4 weeks, and planned vs confirmed racks of the active plan. Only Retool's data counts.
// A draft is never used to judge anyone.
import { fetchRecent, type Recent } from '../lib/desempeno/data';
import { perWorkedDay, planStats, type DayCount, type PlanStats } from '../lib/desempeno/stats';
import { fetchHubConfig, type RoleRow } from '../lib/plan/inputs';
import { fetchActivePlanHead, fetchPlan } from '../lib/plan/store';
import { loadTracking, type Tracking } from '../lib/seguimiento/data';
import { syncServerNow } from '../lib/sources/clock';
import { formatDay, formatShortDay, isoWeekday, workdaysBetween } from '../lib/time';
import type { HubRef } from '../router';
import { errorBox, esc, fmtInt, fmtPct } from '../ui';
import { fetchPlanHubs, hubOptions } from './hubSwitch';

const STALE_WORKDAYS = 2;

/** The tab: a hub selector and that hub's numbers. The chosen hub stays while Administración is open. */
export async function renderDesempeno(root: HTMLElement): Promise<void> {
  const panel = root.parentElement!;
  root.innerHTML = '<div class="c-skeleton" style="height:320px"></div>';
  try {
    const hubs = await fetchPlanHubs();
    if (!root.isConnected) return;
    const first = hubs.find((h) => h.hub_slug === panel.dataset.hub) ?? hubs[0];
    if (!first) {
      root.innerHTML = '<div class="c-empty">No hay hubs activos.</div>';
      return;
    }
    root.className = 'ic-stack';
    root.innerHTML = `
      <label class="c-field ic-des-hub"><span class="c-label">Hub</span><select class="c-select c-select--sm">${hubOptions(hubs, first)}</select></label>
      <div data-body></div>`;
    const show = (hub: HubRef) => {
      panel.dataset.hub = hub.hub_slug;
      const box = document.createElement('div'); // a new box per hub: a slow answer for the previous one is dropped
      box.className = 'ic-stack';
      root.querySelector('[data-body]')!.replaceChildren(box);
      void renderHub(box, hub);
    };
    root.querySelector('select')!.addEventListener('change', (e) => show(hubs.find((h) => h.hub_slug === (e.target as HTMLSelectElement).value)!));
    show(first);
  } catch (e) {
    if (root.isConnected) root.innerHTML = errorBox('No se pudo cargar el desempeño', (e as Error).message);
  }
}

async function renderHub(box: HTMLElement, hub: HubRef): Promise<void> {
  box.innerHTML = '<div class="c-skeleton" style="height:150px"></div><div class="c-skeleton" style="height:260px"></div><div class="c-skeleton" style="height:260px"></div>';
  try {
    const [today, { hub: cfg, roles: all }, head] = await Promise.all([syncServerNow(), fetchHubConfig(hub.hub_slug), fetchActivePlanHead(hub.hub_slug)]);
    const roles = all.filter((r) => r.active);
    const [recent, tracking] = await Promise.all([
      fetchRecent(hub.hub_slug, roles.map((r) => r.role_key), cfg.workdays, today),
      // Without its sorting or its plan, what was confirmed per day still shows.
      head ? fetchPlan(head).then((plan) => loadTracking(hub.hub_slug, plan, all, today)).catch((e: Error) => e) : null,
    ]);
    if (!box.isConnected) return;
    const stats = tracking && !(tracking instanceof Error) ? planStats(tracking.visits, today, tracking.dataThrough) : null;
    box.innerHTML = `
      ${dataNote(recent, today)}
      ${planCard(hub, tracking, stats?.total ?? null)}
      <div class="ic-cards">${roles.map((r) => personCard(r, recent, stats ? stats.byRole.get(r.role_key) ?? null : null)).join('') || '<div class="c-empty">Este hub no tiene personas activas.</div>'}</div>
      <p class="c-help">Por día es la mediana: la mitad de los días confirmó más y la mitad menos. Cuenta los productos distintos que cada cuenta confirmó en Retool, también los confirmados en cero. Un día trabajado es un día con al menos una confirmación.</p>`;
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar el desempeño', (e as Error).message);
  }
}

function dataNote(r: Recent, today: string): string {
  if (!r.through) return '<div class="c-empty">Todavía no hay confirmaciones de este hub.</div>';
  const stale = workdaysBetween(r.through, today) > STALE_WORKDAYS;
  return `<div class="c-between"><span class="c-help">Datos hasta el ${esc(formatDay(r.through))}</span>${stale ? '<span class="c-tag c-tag--ink">Desactualizado</span>' : ''}</div>`;
}

// ───────────── planned vs confirmed ─────────────

const share = (s: PlanStats) => (s.racks ? (s.racks - s.pending) / s.racks : 0);

function planCard(hub: HubRef, t: Tracking | Error | null, s: PlanStats | null): string {
  if (t === null) return `<div class="c-empty">${esc(hub.display_name)} no tiene un plan activo, así que no hay estantes planeados para comparar. Abajo está lo confirmado por día.</div>`;
  if (t instanceof Error) return errorBox('No se pudo comparar con el plan', t.message);
  if (!s || s.racks === 0) return '<div class="c-empty">El plan activo todavía no tiene días con datos para comparar.</div>';
  return `
    <section class="c-highlight" aria-label="Plan activo del hub">
      <span class="c-label ic-on-teal">Estantes confirmados del plan activo</span>
      <b class="ic-cov c-num">${fmtPct(share(s))}</b>
      <span class="ic-small c-num">${fmtInt(s.racks - s.pending)} de ${fmtInt(s.racks)} planeados hasta el último día con datos.</span>
      ${cells(s, '')}
      <span class="ic-small">Un estante cuenta como confirmado con al menos ${Math.round(Number(t.thresholds.done_ratio) * 100)}% de sus productos con stock. Tarde = hasta ${t.thresholds.late_window_days} días hábiles después.</span>
    </section>`;
}

const cells = (s: PlanStats, cls: string) => `
  <div class="c-cells ic-sum-cells">${([['A tiempo', s.onTime], ['Tarde', s.late], ['Otro rol', s.other], ['Faltan', s.pending]] as const)
    .map(([k, n]) => `<div class="c-cell${cls}"><span>${k}</span><b class="c-num">${fmtInt(n)}</b></div>`).join('')}</div>`;

// ───────────── one person ─────────────

function capacityText(r: RoleRow): string {
  const caps = r.capacity_by_day.filter((n) => n > 0);
  if (!caps.length) return 'Sin definir';
  const lo = Math.round(Math.min(...caps));
  const hi = Math.round(Math.max(...caps));
  return lo === hi ? fmtInt(lo) : `${fmtInt(lo)} a ${fmtInt(hi)}`;
}

function personCard(r: RoleRow, recent: Recent, plan: PlanStats | null): string {
  const days = recent.days.get(r.role_key) ?? [];
  const usual = perWorkedDay(days);
  return `
    <article class="c-card ic-card">
      <h2 class="c-h2">${esc(r.label)}</h2>
      <dl class="ic-kv">
        <dt>Confirma por día</dt><dd class="c-num">${usual ? `${fmtInt(usual.perDay)} <span class="ic-when">en ${fmtInt(usual.worked)} ${usual.worked === 1 ? 'día trabajado' : 'días trabajados'}</span>` : 'Sin datos'}</dd>
        <dt>Capacidad por día</dt><dd class="c-num">${esc(capacityText(r))}</dd>
      </dl>
      ${usual ? chart(r, days) : '<p class="c-help">Sin confirmaciones en las últimas 4 semanas.</p>'}
      ${plan ? `
        <h3 class="ic-subhead">Plan activo</h3>
        <dl class="ic-kv">
          <dt>Estantes confirmados</dt><dd class="c-num">${fmtInt(plan.racks - plan.pending)} de ${fmtInt(plan.racks)}</dd>
          <dt>Productos que confirmó</dt><dd class="c-num">${fmtInt(plan.confirmed)} de ${fmtInt(plan.products)}</dd>
        </dl>
        ${cells(plan, ' c-cell--white')}` : ''}
    </article>`;
}

/** One bar per day; the line on each column is that weekday's capacity. Same scale for both. */
function chart(r: RoleRow, days: DayCount[]): string {
  const capOf = (d: string) => r.capacity_by_day[isoWeekday(d) - 1] ?? 0;
  const max = Math.max(1, ...days.map((x) => Math.max(x.n, capOf(x.day))));
  const pct = (n: number) => ((n / max) * 100).toFixed(1);
  const cols = days.map((x, i) => {
    const cap = Math.round(capOf(x.day));
    const text = `${formatDay(x.day)} · ${fmtInt(x.n)}${cap > 0 ? ` · capacidad ${fmtInt(cap)}` : ''}`;
    const edge = i < days.length / 2 ? ' is-start' : ' is-end';
    return `<div class="ic-spark-col${edge}" tabindex="0" role="img" data-tip="${esc(text)}" aria-label="${esc(text)}">
      <span class="ic-spark-bar${x.n === 0 ? ' is-zero' : ''}"${x.n === 0 ? '' : ` style="height:${Math.max(3, Number(pct(x.n)))}%"`}></span>${cap > 0 ? `<span class="ic-spark-cap" style="bottom:${pct(cap)}%"></span>` : ''}</div>`;
  }).join('');
  return `
    <figure class="ic-spark-fig">
      <figcaption class="c-between"><span class="c-label">Productos confirmados por día, 4 semanas</span>${r.capacity_by_day.some((n) => n > 0) ? '<span class="ic-small ic-cap-key">Capacidad</span>' : ''}</figcaption>
      <div class="ic-spark ic-spark--tall" role="group" aria-label="${esc(`Productos confirmados por día: ${r.label}`)}">${cols}</div>
      <div class="ic-spark-axis ic-muted"><span>${esc(formatShortDay(days[0]!.day))}</span><span>${esc(formatShortDay(days[days.length - 1]!.day))}</span></div>
    </figure>`;
}
