// Administración › Desempeño (app spec, section 6, screen 4): what each person confirms per day against their
// capacity, planned vs confirmed racks of the active plan, and what the confirmations found, for the period chosen
// on top (last 4 weeks to start). Only Retool's data counts.
// A draft is never used to judge anyone.
import { fetchRecent, type Recent } from '../lib/desempeno/data';
import { countDeltas, deltaLines, fetchDeltas, splitDeltas, topDeltas, type DeltaFixed, type DeltaHalf, type DeltaLine, type DeltaMode, type DeltaPart, type DeltaRow, type Deltas } from '../lib/desempeno/deltas';
import { periodRange, startedWeeks, weekRange, type Cycle, type Period } from '../lib/desempeno/period';
import { perWorkedDay, planStats, type DayCount, type PlanStats } from '../lib/desempeno/stats';
import { fetchHubConfig, type RoleRow } from '../lib/plan/inputs';
import { fetchActivePlanHead, fetchPlan } from '../lib/plan/store';
import { loadTracking, type Tracking } from '../lib/seguimiento/data';
import { syncServerNow } from '../lib/sources/clock';
import { addDays, formatDay, formatShortDay, isoWeekday, workdaysBetween } from '../lib/time';
import type { HubRef } from '../router';
import { errorBox, esc, fmtInt, fmtPct } from '../ui';
import { fetchPlanHubs, hubOptions } from './hubSwitch';

const STALE_WORKDAYS = 2;
const SKELETON = '<div class="c-skeleton" style="height:150px"></div><div class="c-skeleton" style="height:260px"></div><div class="c-skeleton" style="height:260px"></div>';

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
  box.innerHTML = SKELETON;
  try {
    const [today, { hub: cfg, roles: all }, head] = await Promise.all([syncServerNow(), fetchHubConfig(hub.hub_slug), fetchActivePlanHead(hub.hub_slug)]);
    const roles = all.filter((r) => r.active);
    // Without its sorting or its plan, what was confirmed per day still shows.
    const tracking = head ? await fetchPlan(head).then((plan) => loadTracking(hub.hub_slug, plan, all, today)).catch((e: Error) => e) : null;
    if (!box.isConnected) return;

    const cycle: Cycle | null = head ? { start: head.cycle_start, weeks: head.cycle_weeks } : null;
    const yesterday = addDays(today, -1);
    const last = tracking && !(tracking instanceof Error) && tracking.dataThrough && tracking.dataThrough < today ? tracking.dataThrough : yesterday;
    const period: Period = { kind: '4s', day: last, from: addDays(last, -6), to: last };
    const view = { mode: 'money' as DeltaMode }; // stays while the period changes
    box.innerHTML = `<div class="ic-des-period" data-period></div><div class="ic-stack" data-cards></div>`;
    const controls = box.querySelector<HTMLElement>('[data-period]')!;

    const load = async () => {
      const cards = document.createElement('div'); // a new one per period: a slow answer for the previous one is dropped
      cards.className = 'ic-stack';
      cards.innerHTML = SKELETON;
      box.querySelector('[data-cards]')!.replaceChildren(cards);
      const range = periodRange(period, cycle, today);
      if ('error' in range) return void (cards.innerHTML = `<div class="c-empty">${esc(range.error)}</div>`);
      try {
        const recent = await fetchRecent(hub.hub_slug, roles.map((r) => r.role_key), cfg.workdays, today, range);
        // Its own answer: without it, the rest of the screen still shows.
        const deltas = recent.window ? await fetchDeltas(hub.hub_slug, recent.window.from, recent.window.to).catch((e: Error) => e) : null;
        if (!cards.isConnected) return;
        // The plan's racks are of the whole plan so far with the default period, or of the days chosen.
        const visits = tracking && !(tracking instanceof Error) ? tracking.visits.filter((v) => period.kind === '4s' || (v.slot.day >= range.from && v.slot.day <= range.to)) : [];
        const stats = tracking && !(tracking instanceof Error) ? planStats(visits, today, tracking.dataThrough) : null;
        cards.innerHTML = `
          ${dataNote(recent, today, range)}
          ${planCard(hub, tracking, stats?.total ?? null)}
          <div data-deltas></div>
          ${deskCard(recent, all)}
          <div class="ic-cards">${roles.map((r) => personCard(r, recent, stats ? stats.byRole.get(r.role_key) ?? null : null)).join('') || '<div class="c-empty">Este hub no tiene personas activas.</div>'}</div>
          <p class="c-help">Por día es la mediana: la mitad de los días confirmó más y la mitad menos. Cuenta los productos distintos que cada cuenta confirmó en Retool, también los confirmados en cero. Un día trabajado es un día con al menos una confirmación.</p>`;
        showDeltas(cards.querySelector<HTMLElement>('[data-deltas]')!, deltas, all, view);
      } catch (e) {
        if (cards.isConnected) cards.innerHTML = errorBox('No se pudo cargar el desempeño', (e as Error).message);
      }
    };

    const drawPeriod = () => {
      const date = (key: 'day' | 'from' | 'to', label: string) => `<label class="c-field"><span class="c-label">${label}</span><input class="c-input c-input--sm" type="date" data-date="${key}" value="${period[key]}" max="${yesterday}"></label>`;
      const opt = (v: string, text: string) => `<option value="${v}"${v === period.kind ? ' selected' : ''}>${esc(text)}</option>`;
      controls.innerHTML = `
        <label class="c-field"><span class="c-label">Periodo</span><select class="c-select c-select--sm">
          ${opt('4s', 'Últimas 4 semanas')}
          ${cycle && cycle.start < today ? opt('ciclo', 'Todo el ciclo') + startedWeeks(cycle, today).map((w) => {
            const { from, to } = weekRange(cycle, w);
            return opt(String(w), `Semana ${w}: ${formatShortDay(from)} a ${formatShortDay(to)}`);
          }).join('') : ''}
          ${opt('dia', 'Un día')}${opt('rango', 'Un rango de fechas')}
        </select></label>
        ${period.kind === 'dia' ? date('day', 'Día') : period.kind === 'rango' ? date('from', 'Desde') + date('to', 'Hasta') : ''}`;
      controls.querySelector('select')!.addEventListener('change', (e) => {
        period.kind = (e.target as HTMLSelectElement).value;
        drawPeriod();
        void load();
      });
      controls.querySelectorAll<HTMLInputElement>('[data-date]').forEach((el) => el.addEventListener('change', () => {
        period[el.dataset.date as 'day' | 'from' | 'to'] = el.value;
        void load();
      }));
    };
    drawPeriod();
    await load();
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar el desempeño', (e as Error).message);
  }
}

function dataNote(r: Recent, today: string, range: { from: string; to: string }): string {
  if (!r.through) return '<div class="c-empty">Todavía no hay confirmaciones de este hub.</div>';
  if (!r.window) return `<div class="c-empty">No hay datos en este periodo. El último día con datos es el ${esc(formatDay(r.through))}.</div>`;
  const stale = workdaysBetween(r.through, today) > STALE_WORKDAYS;
  return `<div class="c-between"><span class="c-help">${range.from === range.to ? esc(formatDay(range.from)) : `${esc(formatDay(r.window.from))} a ${esc(formatDay(r.window.to))}`}. Datos hasta el ${esc(formatDay(r.through))}</span>${stale ? '<span class="c-tag c-tag--ink">Desactualizado</span>' : ''}</div>`;
}

// ───────────── planned vs confirmed ─────────────

const share = (s: PlanStats) => (s.racks ? (s.racks - s.pending) / s.racks : 0);

function planCard(hub: HubRef, t: Tracking | Error | null, s: PlanStats | null): string {
  if (t === null) return `<div class="c-empty">${esc(hub.display_name)} no tiene un plan activo, así que no hay estantes planeados para comparar. Abajo está lo confirmado por día.</div>`;
  if (t instanceof Error) return errorBox('No se pudo comparar con el plan', t.message);
  if (!s || s.racks === 0) return '<div class="c-empty">El plan activo no tiene días con datos para comparar en este periodo.</div>';
  return `
    <section class="c-highlight" aria-label="Plan activo del hub">
      <span class="c-label ic-on-teal">Estantes confirmados del plan activo</span>
      <b class="ic-cov c-num">${fmtPct(share(s))}</b>
      <span class="ic-small c-num">${fmtInt(s.racks - s.pending)} de ${fmtInt(s.racks)} planeados en los días con datos.</span>
      ${cells(s, '')}
      <span class="ic-small">Un estante cuenta como confirmado con al menos ${Math.round(Number(t.thresholds.done_ratio) * 100)}% de sus productos con stock. Tarde = hasta ${t.thresholds.late_window_days} días hábiles después.</span>
    </section>`;
}

const cells = (s: PlanStats, cls: string) => `
  <div class="c-cells ic-sum-cells">${([['A tiempo', s.onTime], ['Tarde', s.late], ['Otro rol', s.other], ['Faltan', s.pending]] as const)
    .map(([k, n]) => `<div class="c-cell${cls}"><span>${k}</span><b class="c-num">${fmtInt(n)}</b></div>`).join('')}</div>`;

const personName = (roles: RoleRow[], role: string, name: string | null) =>
  role === 'extra' ? `${name ?? 'Sin nombre'} (coordinador)` : roles.find((x) => x.role_key === role)?.label ?? role;

// ───────────── deltas ─────────────

const LINE = { more: 'Positivos', less: 'Negativos', all: 'Absoluto', net: 'Neto' } as const;
const CAT = { fyv: 'Frutas y verduras', carnes: 'Carnes', abarrotes: 'Abarrotes' } as const;
const money = (n: number) => `${Math.round(n) < 0 ? '−' : ''}$${fmtInt(Math.abs(Math.round(n)))}`;
const units = (n: number, unit: string) => `${n < 0 ? '−' : ''}${Math.abs(n) < 10 && unit === 'kg' ? Math.abs(n).toFixed(1) : fmtInt(Math.abs(Math.round(n)))} ${unit}`;
const share1 = (n: number | null) => (n === null ? '' : `${n < 0 ? '−' : ''}${(Math.abs(n) * 100).toFixed(1)}%`);
const lineAmount = (l: DeltaLine, mode: DeltaMode) =>
  mode === 'money' ? money(l.money) : [l.pz || !l.kg ? units(l.pz, 'pz') : '', l.kg ? units(l.kg, 'kg') : ''].filter(Boolean).map((t) => `<span class="ic-block">${t}</span>`).join('');
const signed = (n: number, unit: string) => `${n > 0 ? '+' : ''}${units(n, unit)}`;
const noteText = (n: string | null) => (n ? `<span class="ic-when">Nota: ${esc(n)}</span>` : '');

/** Draws the card; the switch between $ and pieces redraws only it. */
function showDeltas(root: HTMLElement, d: Deltas | Error | null, roles: RoleRow[], view: { mode: DeltaMode }): void {
  root.innerHTML = deltasCard(d, roles, view.mode);
  root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    view.mode = b.dataset.mode as DeltaMode;
    showDeltas(root, d, roles, view);
  }));
}

/** What was counted against what the system said, for the hub, per category and per person. Every line opens its top 5. */
function deltasCard(d: Deltas | Error | null, roles: RoleRow[], wanted: DeltaMode): string {
  if (d === null) return '';
  if (d instanceof Error) return errorBox('No se pudieron cargar los deltas', d.message);
  const card = (body: string, side = '') => `<section class="c-card ic-card"><div class="c-between"><h2 class="ic-subhead ic-mt0">Deltas</h2>${side}</div>${body}</section>`;
  const c = countDeltas(d);
  if (c.n === 0) return card('<p class="c-help">Todavía no hay archivos diarios de este hub en este periodo.</p>');
  const priced = d.groups.some((g) => Number(g.expected) > 0);
  const mode: DeltaMode = priced ? wanted : 'qty';

  const top = (part: DeltaPart, key: DeltaLine['key']) => {
    const rows = topDeltas(part, key, mode);
    const item = (r: DeltaRow) => {
      const [sku, day, role, name, , delta, kg, cash, note] = r;
      const amount = signed(delta, kg ? 'kg' : 'pz');
      return `<li><span class="ic-pick-name">${esc(d.names[sku] ?? sku)}<span class="ic-when">${esc(`${formatDay(day)} · ${personName(roles, role, name)}`)}</span>${noteText(note)}</span>
        <span class="c-num ic-nowrap ic-right"><b>${mode === 'money' ? money(cash ?? 0) : amount}</b><span class="ic-when">${mode === 'money' ? amount : cash === null ? 'Sin precio' : money(cash)}</span></span></li>`;
    };
    return rows.length ? `<ul class="ic-prods">${rows.map(item).join('')}</ul>` : '<p class="c-help">Sin diferencias.</p>';
  };
  const row = (part: DeltaPart, l: DeltaLine, label: string) => `
    <details class="ic-dline"><summary><span>${label}</span><span class="c-num">${share1(l.share)}</span><b class="c-num">${lineAmount(l, mode)}</b></summary>${top(part, l.key)}</details>`;
  const lines = (part: DeltaPart) => deltaLines(part, mode).map((l) => row(part, l, LINE[l.key])).join('');
  const abs = (part: DeltaPart) => deltaLines(part, mode).find((l) => l.key === 'all')!;
  const cats = (part: DeltaPart) => {
    const by = splitDeltas(part, 'cat');
    return (['fyv', 'carnes', 'abarrotes', null] as const).flatMap((k) => by.filter((x) => x.cat === k))
      .map((x) => row(x.part, abs(x.part), `${x.cat ? CAT[x.cat] : 'Sin categoría'}<span class="ic-when">${fmtInt(countDeltas(x.part).n)} confirmaciones</span>`)).join('');
  };
  const size = (l: DeltaLine) => (mode === 'money' ? l.money : l.pz + l.kg);
  const people = splitDeltas(d, 'person').map((x) => ({ ...x, abs: abs(x.part) })).sort((a, b) => size(b.abs) - size(a.abs)).map((x) => `
    <details class="ic-dline is-person">
      <summary><span>${esc(personName(roles, x.role, x.name))}<span class="ic-when">${fmtInt(countDeltas(x.part).n)} confirmaciones</span></span><span class="c-num">${share1(x.abs.share)}</span><b class="c-num">${lineAmount(x.abs, mode)}</b></summary>
      <div class="ic-dnest">${lines(x.part)}${cats(x.part)}</div>
    </details>`).join('');
  const half = (h: DeltaHalf, unit: string) => `<span class="ic-when">${esc(`${formatDay(h.day)} · ${personName(roles, h.role, h.who)} · ${signed(h.delta, unit)}`)}${h.money === null ? '' : ` · ${money(h.money)}`}</span>${noteText(h.note)}`;
  const fixed = (f: DeltaFixed) => `<li><span class="ic-pick-name">${esc(f.name)}${f.halves.map((h) => half(h, f.unit)).join('')}</span></li>`;

  const buttons = ([['money', 'Dinero'], ['qty', 'Piezas']] as const).map(([k, t]) => `<button type="button" data-mode="${k}" class="${k === mode ? 'is-active' : ''}" aria-pressed="${k === mode}"${priced ? '' : ' disabled'}>${t}</button>`).join('');
  return card(`
    <p class="c-help">${fmtInt(c.n)} confirmaciones de ${fmtInt(d.days)} ${d.days === 1 ? 'día' : 'días'} con archivo diario, desde el ${esc(formatDay(d.first!))}; ${fmtInt(c.diff)} con diferencia. El % es la diferencia entre lo que el sistema esperaba${mode === 'money' ? ', en dinero' : '; un kilo cuenta como una pieza'}. La merma (MNA) no cuenta. Toca una línea para ver sus 5 productos con más diferencia.</p>
    ${priced ? '' : '<p class="c-help"><b>Faltan los precios de Masterview,</b> así que por ahora solo se puede ver en piezas.</p>'}
    ${priced && c.noPrice ? `<p class="c-help">${fmtInt(c.noPrice)} ${c.noPrice === 1 ? 'diferencia no tiene precio en Masterview y solo está' : 'diferencias no tienen precio en Masterview y solo están'} en piezas.</p>` : ''}
    <div>${lines(d)}</div>
    <h3 class="ic-subhead">Por categoría <span class="ic-muted">en absoluto</span></h3>
    <div>${cats(d)}</div>
    <h3 class="ic-subhead">Por persona <span class="ic-muted">en absoluto</span></h3>
    <div>${people}</div>
    ${d.fixed.length ? `<details class="ic-exc"><summary><span>Errores corregidos<span class="ic-when">No están en los totales</span></span><span class="c-num">${fmtInt(d.fixed.length)}</span></summary>
      <p class="c-help">El mismo producto con una diferencia y, en 7 días o menos, otra casi igual en sentido contrario. Las dos de $300 o más (sin precio, de 30 piezas o kilos o más).</p>
      <ul class="ic-prods">${d.fixed.map(fixed).join('')}</ul></details>` : ''}`,
  `<div class="c-seg" role="group" aria-label="Ver los deltas en">${buttons}</div>`);
}

// ───────────── Registro de inventario ─────────────

/** Who confirmed lists on a computer instead of product by product with Registro móvil. */
function deskCard(r: Recent, roles: RoleRow[]): string {
  if (!r.window) return '';
  const name = (i: number) => personName(roles, ...(r.who[i] ?? ['', null] as [string, null]));
  const zeros = (n: number) => (n ? `, ${fmtInt(n)} en 0` : '');
  const people = r.desk.map((p) => `
    <details class="ic-exc">
      <summary><span>${esc(name(p.who))}<span class="ic-when">${fmtInt(p.days.length)} ${p.days.length === 1 ? 'día' : 'días'}${zeros(p.zeros)}</span></span><span class="c-num ic-nowrap">${fmtInt(p.n)} <span class="ic-muted">de ${fmtInt(p.total)}</span></span></summary>
      <ul class="ic-prods">${p.days.map((d) => `<li><span>${esc(formatDay(d.day))}<span class="ic-when">${esc(d.from === d.to ? d.from : `${d.from} a ${d.to}`)}</span></span><span class="c-num ic-nowrap">${fmtInt(d.n)}${zeros(d.zeros)}</span></li>`).join('')}</ul>
    </details>`).join('');
  return `
    <section class="c-card ic-card">
      <h2 class="ic-subhead ic-mt0">Confirmado en Registro de inventario</h2>
      <p class="c-help">Confirmaciones guardadas en lista, varias en el mismo segundo: se hicieron en la computadora y no con Registro móvil frente al estante. Las que no son 0 sí cuentan en el avance.</p>
      ${people ? `<div>${people}</div>` : '<p class="c-help">Nadie: todo se confirmó producto por producto.</p>'}
    </section>`;
}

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
      ${usual ? chart(r, days) : '<p class="c-help">Sin confirmaciones en este periodo.</p>'}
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
      <figcaption class="c-between"><span class="c-label">Productos confirmados por día</span>${r.capacity_by_day.some((n) => n > 0) ? '<span class="ic-small ic-cap-key">Capacidad</span>' : ''}</figcaption>
      <div class="ic-spark ic-spark--tall" role="group" aria-label="${esc(`Productos confirmados por día: ${r.label}`)}">${cols}</div>
      <div class="ic-spark-axis ic-muted"><span>${esc(formatShortDay(days[0]!.day))}</span><span>${esc(formatShortDay(days[days.length - 1]!.day))}</span></div>
    </figure>`;
}
