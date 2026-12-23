// Administración › Desempeño (app spec, section 6, screen 4), for the period chosen on top (desempenoPeriodo.ts; the whole
// cycle to start): first what each person confirmed and how much of it was their task, then what it found (deltas), and
// who confirmed on a computer. Each person opens into their days against their capacity. Only Retool's data counts.
// A draft is never used to judge anyone. The quick look without a period is Cumplimiento.
import { fetchRangeDeltas, fetchRecent, type Recent } from '../lib/desempeno/data';
import type { DeltaMode } from '../lib/desempeno/deltas';
import { periodRanges, type Cycle, type Period, type Range } from '../lib/desempeno/period';
import { perWorkedDay, type DayCount } from '../lib/desempeno/stats';
import { addSums, completionOf, sumOf, verdictOf, type Completion, type Sum } from '../lib/cumplimiento/stats';
import { fetchHubConfig, type RoleRow } from '../lib/plan/inputs';
import { fetchActivePlanHead, fetchPlan } from '../lib/plan/store';
import { loadTracking } from '../lib/seguimiento/data';
import { syncServerNow } from '../lib/sources/clock';
import { formatDay, formatShortDay, isoWeekday, workdaysBetween } from '../lib/time';
import type { HubRef } from '../router';
import { errorBox, esc, fmtInt } from '../ui';
import { renderCompare } from './desempenoComparar';
import { personName, showDeltas } from './desempenoDeltas';
import { mountPeriod } from './desempenoPeriodo';
import { fetchPlanHubs, hubOptions } from './hubSwitch';

const STALE_WORKDAYS = 2;
const SKELETON = '<div class="c-skeleton" style="height:150px"></div><div class="c-skeleton" style="height:260px"></div><div class="c-skeleton" style="height:260px"></div>';

/** The tab: one hub's numbers, or all of them compared (desempenoComparar.ts). The chosen hub stays while Administración is open. */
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
      <div class="c-seg ic-seg-full ic-des-view" role="group" aria-label="Vista"><button type="button" data-view="hub">Un hub</button><button type="button" data-view="all">Comparar hubs</button></div>
      <label class="c-field ic-des-hub"><span class="c-label">Hub</span><select class="c-select c-select--sm">${hubOptions(hubs, first)}</select></label>
      <div data-body></div>`;
    const select = root.querySelector('select')!;
    const show = (view: 'hub' | 'all') => {
      root.querySelectorAll<HTMLElement>('[data-view]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.view === view);
        b.setAttribute('aria-pressed', String(b.dataset.view === view));
      });
      select.parentElement!.hidden = view === 'all';
      const box = document.createElement('div'); // a new box each time: a slow answer for the previous one is dropped
      box.className = 'ic-stack';
      root.querySelector('[data-body]')!.replaceChildren(box);
      if (view === 'all') return void renderCompare(box, hubs);
      const hub = hubs.find((h) => h.hub_slug === select.value)!;
      panel.dataset.hub = hub.hub_slug;
      void renderHub(box, hub);
    };
    select.addEventListener('change', () => show('hub'));
    root.querySelectorAll<HTMLElement>('[data-view]').forEach((b) => b.addEventListener('click', () => show(b.dataset.view as 'hub' | 'all')));
    show('hub');
  } catch (e) {
    if (root.isConnected) root.innerHTML = errorBox('No se pudo cargar el desempeño', (e as Error).message);
  }
}

async function renderHub(box: HTMLElement, hub: HubRef): Promise<void> {
  box.innerHTML = SKELETON;
  try {
    const [today, { hub: cfg, roles: all }, head] = await Promise.all([syncServerNow(), fetchHubConfig(hub.hub_slug), fetchActivePlanHead(hub.hub_slug)]);
    const roles = all.filter((r) => r.active);
    // Without its sorting or its plan, what was confirmed per day still shows.
    const tracking = head ? await fetchPlan(head).then((plan) => loadTracking(hub.hub_slug, plan, all, today)).catch((e: Error) => e) : null;
    if (!box.isConnected) return;

    const cycle: Cycle | null = head ? { start: head.cycle_start, weeks: head.cycle_weeks } : null;
    const period: Period = { by: cycle && cycle.start < today ? 'ciclo' : 'fecha', weeks: [], dates: '7d', cal: null };
    const view = { mode: 'money' as DeltaMode }; // stays while the period changes
    box.innerHTML = '<div class="ic-period" data-period></div><div class="ic-stack" data-cards></div>';

    const load = async () => {
      const cards = document.createElement('div'); // a new one per period: a slow answer for the previous one is dropped
      cards.className = 'ic-stack';
      cards.innerHTML = SKELETON;
      box.querySelector('[data-cards]')!.replaceChildren(cards);
      const asked = periodRanges(period, cycle, today);
      if (!asked.length) return void (cards.innerHTML = '<div class="c-empty">Elige los días en el calendario.</div>');
      try {
        const recent = await fetchRecent(hub.hub_slug, roles.map((r) => r.role_key), cfg.workdays, today, asked);
        // Its own answer: without it, the rest of the screen still shows.
        const deltas = recent.ranges.length ? await fetchRangeDeltas(hub.hub_slug, recent.ranges).catch((e: Error) => e) : null;
        if (!cards.isConnected) return;
        const done = tracking === null || tracking instanceof Error ? tracking : completionOf(tracking);
        cards.innerHTML = `
          ${dataNote(recent, today, asked)}
          ${taskCard(hub, roles, recent, done, asked)}
          <div data-deltas></div>
          ${deskCard(recent, all)}`;
        showDeltas(cards.querySelector<HTMLElement>('[data-deltas]')!, deltas, all, view);
      } catch (e) {
        if (cards.isConnected) cards.innerHTML = errorBox('No se pudo cargar el desempeño', (e as Error).message);
      }
    };

    mountPeriod(box.querySelector('[data-period]')!, period, cycle, today, () => void load());
    await load();
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar el desempeño', (e as Error).message);
  }
}

function dataNote(r: Recent, today: string, asked: Range[]): string {
  if (!r.through) return '<div class="c-empty">Todavía no hay confirmaciones de este hub.</div>';
  const text = (list: Range[]) => list.map((x) => (x.from === x.to ? formatDay(x.from) : `${formatDay(x.from)} a ${formatDay(x.to)}`)).join(', ');
  if (!r.ranges.length) return `<div class="c-empty">Sin datos del ${esc(text(asked))}. El último día con datos es el ${esc(formatDay(r.through))}.</div>`;
  const stale = workdaysBetween(r.through, today) > STALE_WORKDAYS;
  return `<div class="c-between"><span class="c-help">Datos del ${esc(text(r.ranges))}</span>${stale ? '<span class="c-tag c-tag--ink">Desactualizado</span>' : ''}</div>`;
}

// ───────────── what each person confirmed ─────────────

const pct = (s: Sum) => (s.assigned > 0 ? `${Math.round((s.done / s.assigned) * 100)} %` : '');
const taskCells = (s: Sum | null) => (s && s.assigned > 0 ? `<span class="c-num">${pct(s)}<span class="ic-when">${fmtInt(s.done)} de ${fmtInt(s.assigned)}</span></span>` : '<span class="ic-muted">—</span>');

/** One line per person: their task (products of their racks they confirmed) and everything they confirmed. */
function taskCard(hub: HubRef, roles: RoleRow[], recent: Recent, c: Completion | Error | null, asked: Range[]): string {
  const total = (list: DayCount[]) => list.reduce((n, d) => n + d.n, 0);
  const taskOf = (role: string): Sum | null => {
    const p = c && !(c instanceof Error) ? c.people.find((x) => x.role === role) : undefined;
    return p ? addSums(asked.map((r) => sumOf(p.days, r))) : null;
  };
  const rows = roles.map((r) => ({ r, days: recent.days.get(r.role_key) ?? [], task: taskOf(r.role_key) }));
  const hubTask = addSums(rows.flatMap((x) => x.task ?? []));
  const goal = c && !(c instanceof Error) ? c.goal : 0;
  const people = rows.map(({ r, days, task }) => {
    const usual = perWorkedDay(days);
    return `
      <details class="ic-dline is-group">
        <summary><span>${esc(r.label)}${task && verdictOf(task, goal) === 'short' ? `<span class="ic-when">Le faltaron ${fmtInt(task.assigned - task.done)}</span>` : ''}</span>${taskCells(task)}<b class="c-num">${fmtInt(total(days))}</b></summary>
        <dl class="ic-kv">
          <dt>Confirma por día</dt><dd class="c-num">${usual ? `${fmtInt(usual.perDay)} <span class="ic-when">en ${fmtInt(usual.worked)} ${usual.worked === 1 ? 'día trabajado' : 'días trabajados'}</span>` : 'Sin datos'}</dd>
          <dt>Capacidad por día</dt><dd class="c-num">${esc(capacityText(r))}</dd>
        </dl>
        ${usual ? chart(r, days) : ''}
      </details>`;
  }).join('');
  return `
    <section class="c-card ic-card">
      <h2 class="ic-subhead ic-mt0">Productos confirmados</h2>
      ${c === null ? `<p class="c-help">${esc(hub.display_name)} no tiene un plan activo, así que no hay tarea con qué comparar.</p>` : c instanceof Error ? errorBox('No se pudo comparar con el plan', c.message) : ''}
      <div class="ic-task">
        <div class="ic-crow ic-crow-head"><span></span><span>Su tarea</span><span>En total</span></div>
        ${people || '<p class="c-help">Este hub no tiene personas activas.</p>'}
        <div class="ic-crow"><b>Total del equipo</b>${taskCells(hubTask)}<b class="c-num">${fmtInt(rows.reduce((n, x) => n + total(x.days), 0))}</b></div>
      </div>
      <p class="c-help">Su tarea: los productos con stock de los estantes que le tocaban. Toca a una persona para ver sus días.</p>
    </section>`;
}

// ───────────── Registro de inventario ─────────────

/** Who confirmed lists on a computer instead of product by product with Registro móvil. */
function deskCard(r: Recent, roles: RoleRow[]): string {
  if (!r.ranges.length) return '';
  const name = (i: number) => personName(roles, ...(r.who[i] ?? ['', null] as [string, null]));
  const zeros = (n: number) => (n ? `, ${fmtInt(n)} en 0` : '');
  const people = r.desk.map((p) => `
    <details class="ic-exc">
      <summary><span>${esc(name(p.who))}<span class="ic-when">${fmtInt(p.days.length)} ${p.days.length === 1 ? 'día' : 'días'}${zeros(p.zeros)}</span></span><span class="c-num ic-nowrap">${fmtInt(p.n)} <span class="ic-muted">de ${fmtInt(p.total)}</span></span></summary>
      <ul class="ic-prods">${p.days.map((d) => `<li><span>${esc(formatDay(d.day))}<span class="ic-when">${esc(d.from === d.to ? d.from : `${d.from} a ${d.to}`)}</span></span><span class="c-num ic-nowrap">${fmtInt(d.n)}${zeros(d.zeros)}</span></li>`).join('')}</ul>
    </details>`).join('');
  if (!people) return '';
  return `
    <details class="c-card ic-card ic-fold">
      <summary><b>Confirmado en Registro de inventario</b><span class="c-tag c-num">${fmtInt(r.desk.length)} ${r.desk.length === 1 ? 'persona' : 'personas'}</span></summary>
      <p class="c-help">Guardaron varias confirmaciones en el mismo segundo: fue en la computadora y no con Registro móvil frente al estante.</p>
      <div>${people}</div>
    </details>`;
}

// ───────────── one person's days ─────────────

function capacityText(r: RoleRow): string {
  const caps = r.capacity_by_day.filter((n) => n > 0);
  if (!caps.length) return 'Sin definir';
  const lo = Math.round(Math.min(...caps));
  const hi = Math.round(Math.max(...caps));
  return lo === hi ? fmtInt(lo) : `${fmtInt(lo)} a ${fmtInt(hi)}`;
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
      <figcaption class="c-between"><span class="c-label">Productos confirmados por día</span>${r.capacity_by_day.some((n) => n > 0) ? '<span class="ic-small ic-cap-key">Capacidad</span>' : ''}</figcaption>
      <div class="ic-spark ic-spark--tall" role="group" aria-label="${esc(`Productos confirmados por día: ${r.label}`)}">${cols}</div>
      <div class="ic-spark-axis ic-muted"><span>${esc(formatShortDay(days[0]!.day))}</span><span>${esc(formatShortDay(days[days.length - 1]!.day))}</span></div>
    </figure>`;
}
