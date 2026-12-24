// Cumplimiento: how much of their task each team and person has done, in products, in % and count. Two columns (Jose, 2026-12-23):
//   Asignado   done of what they have been assigned SO FAR in the period (the days with data): it grows every day and should be 100%;
//   Progreso   done of everything assigned in the period: it reaches 100% when the week or the cycle ends.
// A single day has only Asignado. The filter is shared with Desempeño (desempenoPeriodo.ts). Administración opens on it with a line per
// hub; a hub opens into its people and one line of deltas; a person into weeks, days and racks. The coordinador's screen has the
// people of its hub. Always the active plan, never a draft.
import { completionOf, addSums, sumOf, verdictOf, type Completion, type DayLine, type PersonLine, type Sum } from '../lib/cumplimiento/stats';
import { fetchDeltas, type Deltas } from '../lib/desempeno/deltas';
import { pooled } from '../lib/desempeno/compare';
import { firstPeriod, periodChoice, weekRange, type Choice, type Cycle } from '../lib/desempeno/period';
import { dayInWeek } from '../lib/dayLabel';
import { lastWorkday } from '../lib/midia/pending';
import { fetchHubConfig } from '../lib/plan/inputs';
import { fetchActivePlanHead, fetchPlan } from '../lib/plan/store';
import { loadTracking } from '../lib/seguimiento/data';
import { syncServerNow } from '../lib/sources/clock';
import { addDays, formatDay } from '../lib/time';
import type { HubRef } from '../router';
import { errorBox, esc, fmtInt } from '../ui';
import { hasPrices, money } from './desempenoDeltas';
import { mountPeriod } from './desempenoPeriodo';
import { fetchPlanHubs } from './hubSwitch';

const AT_ONCE = 3; // hubs asked at the same time

interface HubData { c: Completion; cycle: Cycle; deltas: Deltas | null; today: string; stale: boolean }
type Loaded = HubData | Error | null | undefined; // null = no active plan, undefined = still reading

async function load(hub: HubRef, today: string): Promise<HubData | null> {
  const [{ roles }, head] = await Promise.all([fetchHubConfig(hub.hub_slug), fetchActivePlanHead(hub.hub_slug)]);
  if (!head) return null;
  const end = addDays(head.cycle_start, head.cycle_weeks * 7 - 1);
  const to = today < end ? today : end;
  const [t, deltas] = await Promise.all([
    fetchPlan(head).then((plan) => loadTracking(hub.hub_slug, plan, roles, today)),
    // Without them the table still says who did their task.
    head.cycle_start <= to ? fetchDeltas(hub.hub_slug, head.cycle_start, to).catch(() => null) : null,
  ]);
  return {
    c: completionOf(t), cycle: { start: head.cycle_start, weeks: head.cycle_weeks }, deltas, today,
    stale: t.dataThrough === null || t.dataThrough < lastWorkday(today, t.thresholds.workdays),
  };
}

/** Every hub in one table. Each line fills in as soon as its hub answers. */
export async function renderCumplimiento(box: HTMLElement): Promise<void> {
  box.className = 'ic-stack ic-col';
  box.innerHTML = '<div class="c-skeleton" style="height:420px"></div>';
  try {
    const [today, hubs] = await Promise.all([syncServerNow(), fetchPlanHubs()]);
    // Every hub runs the same cycle; if one day they don't, the filter follows the latest one to start.
    const heads = await Promise.all(hubs.map((h) => fetchActivePlanHead(h.hub_slug).catch(() => null)));
    if (!box.isConnected) return;
    const head = heads.filter((h) => h !== null).sort((a, b) => (a.cycle_start < b.cycle_start ? 1 : -1))[0];
    const got = new Map<string, Loaded>();
    const update = board(box, today, head ? { start: head.cycle_start, weeks: head.cycle_weeks } : null, 'Toca un hub para ver a su gente.', (p) =>
      hubs.map((h) => `<div class="ic-comp-row">${hubRow(h, got.get(h.hub_slug), p)}</div>`).join(''));
    await pooled(hubs, AT_ONCE, async (h) => {
      got.set(h.hub_slug, await load(h, today).catch((e: Error) => e));
      if (box.isConnected) update();
    });
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar el cumplimiento', (e as Error).message);
  }
}

/** One hub's people, for its coordinador. */
export async function mountHubCumplimiento(box: HTMLElement, hub: HubRef): Promise<void> {
  box.innerHTML = '<div class="c-skeleton" style="height:240px"></div>';
  try {
    const today = await syncServerNow();
    const d = await load(hub, today);
    if (!box.isConnected) return;
    if (!d) box.innerHTML = '<div class="c-empty">Este hub no tiene un plan activo.</div>';
    else board(box, today, d.cycle, 'Toca a una persona para ver su detalle.', (p) =>
      `<div class="ic-comp-row">${line(nameOf('Equipo', note(d, p)), teamCells(d, p))}</div>${people(d, p, hub.hub_slug)}`);
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar el cumplimiento', (e as Error).message);
  }
}

// ───────────── filter and table ─────────────

/** The filter and the table under it. Returns the function that repaints the table, keeping
 *  open what was open. */
function board(box: HTMLElement, today: string, cycle: Cycle | null, help: string, rows: (p: Choice) => string): () => void {
  const period = firstPeriod(cycle, today);
  box.innerHTML = `
    <div class="ic-period" data-period></div>
    <section class="c-card ic-comp">
      <div class="ic-comp-line ic-comp-head"><span></span><span data-h1></span><span data-h2></span></div>
      <div data-rows></div>
    </section>
    <p class="c-help"><span data-about></span> ${help}</p>`;
  const el = (q: string) => box.querySelector<HTMLElement>(q)!;
  const paint = () => {
    const p = periodChoice(period, cycle, today);
    const day = p.kind === 'dia';
    el('[data-h1]').textContent = day ? '' : 'Asignado';
    el('[data-h2]').textContent = day ? 'Asignado' : 'Progreso';
    el('[data-about]').textContent = day ? 'Productos confirmados, de los asignados ese día.'
      : `Asignado: de lo que ha tocado hasta el último día con datos. Progreso: de ${p.kind === 'semana' ? 'toda la semana' : 'todo el ciclo'}.`;
    const open = new Set([...box.querySelectorAll<HTMLElement>('details[open][data-k]')].map((x) => x.dataset.k));
    el('[data-rows]').innerHTML = rows(p);
    box.querySelectorAll<HTMLDetailsElement>('details[data-k]').forEach((x) => { x.open = open.has(x.dataset.k); });
  };
  mountPeriod(el('[data-period]'), period, cycle, today, paint);
  paint();
  return paint;
}

// ───────────── lines ─────────────

const cap = (s: string) => s.replace(/^./, (x) => x.toUpperCase());
const nameOf = (name: string, small = '') => `<b>${esc(name)}</b>${small ? `<span class="ic-when">${esc(small)}</span>` : ''}`;
const line = (name: string, [asked, done]: [string, string], tag = 'div') => `<${tag} class="ic-comp-line"><span>${name}</span><span class="c-num">${asked}</span><span class="c-num">${done}</span></${tag}>`;

/** Some day of the period has its data. */
const hasData = (d: HubData, p: Choice) => d.c.through !== null && p.range.from <= d.c.through;

/** 100 only when nothing is missing. */
const percent = (s: Sum) => (s.done >= s.assigned ? 100 : Math.min(99, Math.round((s.done / s.assigned) * 100)));
const cell = (s: Sum, cls = '') => (s.assigned > 0 ? `<b class="${cls}">${percent(s)}%</b><span class="ic-when">${fmtInt(s.done)} de ${fmtInt(s.assigned)}</span>` : '—');

/** `soFar` only has the days with data; `whole` the full period. Teal: Asignado at the hub's goal (80%) or more. */
const cells = (soFar: Sum, whole: Sum, goal: number): [string, string] => [cell(soFar, verdictOf(soFar, goal) === 'met' ? 'is-met' : ''), cell(whole)];
/** One day: only Asignado. Before its data arrives, how many products it has. */
const dayCell = (soFar: Sum, whole: Sum, goal: number) => (soFar.assigned > 0 || whole.assigned <= 0 ? cells(soFar, whole, goal)[0] : `<b>—</b><span class="ic-when">de ${fmtInt(whole.assigned)}</span>`);

const periodCells = (d: HubData, list: PersonLine[], p: Choice): [string, string] => {
  const soFar = addSums(list.map((x) => sumOf(x.days, p.range)));
  const whole = addSums(list.map((x) => sumOf(x.planned, p.range)));
  return p.kind === 'dia' ? ['', dayCell(soFar, whole, d.c.goal)] : cells(soFar, whole, d.c.goal);
};
const teamCells = (d: HubData, p: Choice) => periodCells(d, d.c.people, p);

/** Only what explains a missing or old number. */
function note(d: HubData, p: Choice): string {
  if (p.kind === 'dia') return p.range.from < d.today && !hasData(d, p) ? 'Sin datos de ese día' : '';
  return d.stale ? (d.c.through === null ? 'Sin confirmaciones' : `Datos hasta ${formatDay(d.c.through)}`) : '';
}

function hubRow(h: HubRef, d: Loaded, p: Choice): string {
  if (!d || d instanceof Error) return line(nameOf(h.display_name, d === undefined ? 'Leyendo…' : d === null ? 'Sin plan activo' : `No se pudo leer: ${d.message}`), ['', '']);
  return `<details data-k="${esc(h.hub_slug)}">${line(nameOf(h.display_name, note(d, p)), teamCells(d, p), 'summary')}<div class="ic-comp-in">${people(d, p, h.hub_slug)}</div></details>`;
}

/** One line per person with racks or confirmations in the period. Whoever has no racks shows what they confirmed. */
function people(d: HubData, p: Choice, hub: string): string {
  const { c, deltas } = d;
  const rows = c.people.map((x) => {
    const s = sumOf(x.planned, p.range);
    if (s.assigned <= 0 && s.confirmed <= 0) return '';
    if (s.assigned <= 0) return `<div class="ic-comp-row">${line(`${esc(x.label)}<span class="ic-when">Sin tarea</span>`, ['', fmtInt(s.confirmed)])}</div>`;
    return `<details class="ic-comp-row" data-k="${esc(`${hub}|${x.role}`)}">${line(esc(x.label), periodCells(d, [x], p), 'summary')}<div class="ic-comp-in">${detail(d, x, p, s)}</div></details>`;
  }).join('');
  if (!rows) return '<p class="c-help ic-comp-row">Nadie tiene tarea en este periodo.</p>';
  if (!hasData(d, p) || !deltas || !hasPrices(deltas)) return rows;
  const found = deltas.rows.reduce((n, x) => (x[1] < p.range.from || x[1] > p.range.to ? n : n + Math.abs(x[7] ?? 0)), 0);
  return `${rows}<div class="ic-comp-row ic-muted">${line('Diferencias encontradas', ['', money(found)])}</div>`;
}

/** The next step down: the cycle's weeks, a week's days or a day's racks. Then everything they confirmed, also outside their racks. */
function detail(d: HubData, x: PersonLine, p: Choice, s: Sum): string {
  const covered = (y: DayLine) => d.c.through !== null && y.day <= d.c.through;
  const days = (w: Choice['range']) => x.planned.filter((y) => y.racks.length && y.day >= w.from && y.day <= w.to);
  const dayLines = (w: Choice['range']) => days(w).map((y) =>
    `<details class="ic-comp-row">${line(esc(cap(dayInWeek(y.day))), [dayCell(sumOf(covered(y) ? [y] : []), sumOf([y]), d.c.goal), ''], 'summary')}${racks(y, covered(y))}</details>`).join('');
  const body = p.kind === 'dia' ? days(p.range).map((y) => racks(y, covered(y))).join('')
    : p.kind === 'semana' ? dayLines(p.range)
    : Array.from({ length: d.cycle.weeks }, (_, i) => {
      const range = weekRange(d.cycle, i + 1);
      return days(range).length ? `<details class="ic-comp-row">${line(`Semana ${i + 1}`, periodCells(d, [x], { kind: 'semana', range }), 'summary')}<div class="ic-comp-in">${dayLines(range)}</div></details>` : '';
    }).join('');
  return body + (hasData(d, p) ? `<div class="ic-comp-row ic-muted">${line('Todo lo que confirmó', ['', fmtInt(s.confirmed)])}</div>` : '');
}

const racks = (y: DayLine, covered: boolean) => `<ul class="ic-prods">${y.racks.map((r) =>
  `<li><span><b class="ic-nowrap">${esc(r.key)}</b>${covered && r.byOther ? '<span class="ic-when">Lo hizo otra persona</span>' : ''}</span><span class="c-num ic-nowrap">${covered ? `${fmtInt(Math.round(r.done))} de ` : ''}${fmtInt(Math.round(r.assigned))}</span></li>`).join('')}</ul>`;
