// Administración › Desempeño (app spec, section 6, screen 4): what each person confirms per day against their
// capacity, last 4 weeks, and planned vs confirmed racks of the active plan. Only Retool's data counts.
// A draft is never used to judge anyone.
import { fetchRecent, type Recent } from '../lib/desempeno/data';
import { deltaLines, deltasBy, deltaShare, fetchDeltas, totalDeltas, type DeltaFixed, type DeltaGroup, type DeltaHalf, type Deltas, type DeltaSum, type DeltaTop } from '../lib/desempeno/deltas';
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
    // Its own answer: without it, the rest of the screen still shows.
    const deltas = recent.window ? await fetchDeltas(hub.hub_slug, recent.window.from, recent.window.to).catch((e: Error) => e) : null;
    if (!box.isConnected) return;
    const stats = tracking && !(tracking instanceof Error) ? planStats(tracking.visits, today, tracking.dataThrough) : null;
    box.innerHTML = `
      ${dataNote(recent, today)}
      ${planCard(hub, tracking, stats?.total ?? null)}
      ${deltasCard(deltas, all)}
      ${deskCard(recent, all)}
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

const personName = (roles: RoleRow[], role: string, name: string | null) =>
  role === 'extra' ? `${name ?? 'Sin nombre'} (coordinador)` : roles.find((x) => x.role_key === role)?.label ?? role;

// ───────────── deltas ─────────────

const LINE = { more: 'Positivos', less: 'Negativos', all: 'Absoluto', net: 'Neto' } as const;
const money = (n: number) => `${Math.round(n) < 0 ? '−' : ''}$${fmtInt(Math.abs(Math.round(n)))}`;
const pct1 = (n: number) => `${(n * 100).toFixed(1)}%`;

const CAT = { fyv: 'Frutas y verduras', carnes: 'Carnes', abarrotes: 'Abarrotes' } as const;
const share1 = (n: number | null) => (n === null ? '' : `${n < 0 ? '−' : ''}${pct1(Math.abs(n))}`);

function deltaTable(s: DeltaSum): string {
  return `<table class="ic-deltas"><thead><tr><th scope="col">Diferencias</th><th scope="col">% de lo esperado</th><th scope="col">Dinero</th></tr></thead>
    <tbody>${deltaLines(s).map((l) => `<tr><th scope="row">${LINE[l.key]}</th><td class="c-num">${share1(l.share)}</td><td class="c-num">${money(l.money)}</td></tr>`).join('')}</tbody></table>
    ${s.no_price ? `<p class="c-help">${fmtInt(s.no_price)} ${s.no_price === 1 ? 'diferencia no tiene precio en Masterview y no está' : 'diferencias no tienen precio en Masterview y no están'} en el dinero.</p>` : ''}`;
}

const catTable = (groups: DeltaGroup[]) => `
  <table class="ic-deltas"><thead><tr><th scope="col">Categoría</th><th scope="col">Confirm.</th><th scope="col">% absoluto</th></tr></thead>
    <tbody>${(['fyv', 'carnes', 'abarrotes', null] as const).flatMap((k) => deltasBy(groups, (g) => g.cat).filter((c) => c.key === k))
    .map((c) => `<tr><th scope="row">${c.key ? CAT[c.key] : 'Sin categoría'}</th><td class="c-num">${fmtInt(c.sum.n)}</td><td class="c-num">${share1(deltaShare(c.sum))}</td></tr>`).join('')}</tbody></table>`;

/** What was counted against what the system said, for the hub, per category and per person. */
function deltasCard(d: Deltas | Error | null, roles: RoleRow[]): string {
  if (d === null) return '';
  if (d instanceof Error) return errorBox('No se pudieron cargar los deltas', d.message);
  const card = (body: string) => `<section class="c-card ic-card"><h2 class="ic-subhead ic-mt0">Deltas</h2>${body}</section>`;
  const total = totalDeltas(d.groups);
  if (total.n === 0) return card('<p class="c-help">Todavía no hay archivos diarios de este hub en las últimas 4 semanas.</p>');
  const since = `${fmtInt(total.n)} confirmaciones de ${fmtInt(d.days)} ${d.days === 1 ? 'día' : 'días'} con archivo diario, desde el ${esc(formatDay(d.first!))}; ${fmtInt(total.diff)} con diferencia.`;
  if (total.expected === 0) return card(`<p class="c-help">${since}</p><p class="c-help"><b>Faltan los precios de Masterview,</b> así que todavía no se puede calcular el dinero ni el %.</p>`);

  const line = (h: DeltaHalf, unit: string) => `${personName(roles, h.role, h.who)}, ${formatDay(h.day)} · ${h.delta > 0 ? '+' : '−'}${fmtInt(Math.abs(h.delta))} ${unit}`;
  const note = (n: string | null) => (n ? `<span class="ic-when">Nota: ${esc(n)}</span>` : '');
  const top = (t: DeltaTop) => `<li><span class="ic-pick-name">${esc(t.name)}<span class="ic-when">${esc(line(t, t.unit))}</span>${note(t.note)}</span><b class="c-num ic-nowrap">${money(t.money)}</b></li>`;
  const fixed = (f: DeltaFixed) => `<li><span class="ic-pick-name">${esc(f.name)}${f.halves.map((h) => `<span class="ic-when">${esc(line(h, f.unit))} · ${money(h.money)}</span>${note(h.note)}`).join('')}</span></li>`;
  // The first of the list is the largest: when it weighs this much it's usually a typo.
  const big = d.top[0] && Math.abs(d.top[0].money) >= 0.25 * (total.more_money + total.less_money) ? d.top[0] : null;
  const people = deltasBy(d.groups, (g) => `${g.role}|${g.name ?? ''}`).sort((a, b) => b.sum.more_money + b.sum.less_money - a.sum.more_money - a.sum.less_money).map(({ groups, sum }) => `
    <details class="ic-exc">
      <summary><span>${esc(personName(roles, groups[0]!.role, groups[0]!.name))}<span class="ic-when">${fmtInt(sum.n)} confirmaciones</span></span><span class="c-num ic-nowrap">${share1(deltaShare(sum))} <span class="ic-muted">· ${money(sum.more_money + sum.less_money)}</span></span></summary>
      ${deltaTable(sum)}
      ${catTable(groups)}
    </details>`).join('');
  return card(`
      <p class="c-help">${since} El % es el dinero de las diferencias entre el dinero que el sistema esperaba. Positivo: se contó más. Negativo: se contó menos. La merma (MNA) no cuenta como diferencia.</p>
      ${deltaTable(total)}
      ${big ? `<p class="c-help"><b>Una sola diferencia es ${fmtPct(Math.abs(big.money) / (total.more_money + total.less_money))} del absoluto:</b> ${esc(big.name)}, ${money(big.money)} el ${esc(formatDay(big.day))}. ${big.note ? `Nota: ${esc(big.note)}` : 'No tiene nota. Revisa si fue un error de captura.'}</p>` : ''}
      ${catTable(d.groups)}
      <h3 class="ic-subhead">Por persona <span class="ic-muted">% y dinero en absoluto</span></h3>
      <div>${people}</div>
      ${d.top.length ? `<details class="ic-exc"><summary><span>Las ${fmtInt(d.top.length)} diferencias de más dinero</span></summary><ul class="ic-prods">${d.top.map(top).join('')}</ul></details>` : ''}
      ${d.fixed.length ? `<details class="ic-exc"><summary><span>Errores corregidos<span class="ic-when">No están en los totales</span></span><span class="c-num">${fmtInt(d.fixed.length)}</span></summary>
        <p class="c-help">El mismo producto con una diferencia y, en 7 días o menos, otra casi igual en sentido contrario. Las dos de $300 o más.</p>
        <ul class="ic-prods">${d.fixed.map(fixed).join('')}</ul></details>` : ''}`);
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
      <p class="c-help">Últimas 4 semanas. Confirmaciones guardadas en lista, varias en el mismo segundo: se hicieron en la computadora y no con Registro móvil frente al estante. Las que no son 0 sí cuentan en el avance.</p>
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
