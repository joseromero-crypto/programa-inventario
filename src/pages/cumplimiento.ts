// Cumplimiento: who did their task, in products, for the last day with data, its week and the cycle. No filters.
// Administración opens on it with every hub; the coordinador's screen has the same card for one hub.
// Underneath, one line with what those confirmations found (deltas, in money). Always the active plan, never a draft.
import { completionOf, addSums, sumOf, verdictOf, type Completion, type DayLine, type PersonLine, type Sum } from '../lib/cumplimiento/stats';
import { deltaLines, fetchDeltas, type Deltas } from '../lib/desempeno/deltas';
import { pooled } from '../lib/desempeno/compare';
import { dayInWeek } from '../lib/dayLabel';
import { lastWorkday } from '../lib/midia/pending';
import { fetchHubConfig } from '../lib/plan/inputs';
import { fetchActivePlanHead, fetchPlan } from '../lib/plan/store';
import { loadTracking } from '../lib/seguimiento/data';
import { syncServerNow } from '../lib/sources/clock';
import { addDays, daysBetween, formatDay } from '../lib/time';
import type { HubRef } from '../router';
import { errorBox, esc, fmtInt } from '../ui';
import { hasPrices, money, share1 } from './desempenoDeltas';
import { fetchPlanHubs } from './hubSwitch';

const AT_ONCE = 3; // hubs asked at the same time

interface HubData { c: Completion; deltas: Deltas | null; today: string; through: string | null; stale: boolean }
type Range = { from: string; to: string };

async function load(hub: HubRef, today: string): Promise<HubData | null> {
  const [{ roles }, head] = await Promise.all([fetchHubConfig(hub.hub_slug), fetchActivePlanHead(hub.hub_slug)]);
  if (!head) return null;
  const end = addDays(head.cycle_start, head.cycle_weeks * 7 - 1);
  const to = today < end ? today : end;
  const [t, deltas] = await Promise.all([
    fetchPlan(head).then((plan) => loadTracking(hub.hub_slug, plan, roles, today)),
    // Without them the card still says who did their task.
    head.cycle_start <= to ? fetchDeltas(hub.hub_slug, head.cycle_start, to).catch(() => null) : null,
  ]);
  return { c: completionOf(t), deltas, today, through: t.dataThrough, stale: t.dataThrough === null || t.dataThrough < lastWorkday(today, t.thresholds.workdays) };
}

const LEGEND = '<p class="c-help">El número grande es todo lo que confirmó cada persona. Abajo, cuántos ya confirmó de los que le tocaban, aunque fuera otro día de esa semana. Toca a una persona para ver sus días.</p>';
const SKELETON = '<div class="c-skeleton" style="height:320px"></div>';

/** Every hub at once. Each card shows up as soon as its hub answers. */
export async function renderCumplimiento(box: HTMLElement): Promise<void> {
  box.className = 'ic-stack';
  const open = window.matchMedia('(min-width:760px)').matches; // on a phone each hub is folded to its totals
  box.innerHTML = SKELETON;
  try {
    const [today, hubs] = await Promise.all([syncServerNow(), fetchPlanHubs()]);
    if (!box.isConnected) return;
    box.innerHTML = `${LEGEND}<div class="ic-cards">${hubs.map((h) => `<div data-hub-card="${esc(h.hub_slug)}">${SKELETON}</div>`).join('')}</div>`;
    await pooled(hubs, AT_ONCE, async (h) => {
      const html = await cardFor(h, h.display_name, today, open);
      const el = box.querySelector(`[data-hub-card="${CSS.escape(h.hub_slug)}"]`);
      if (el) el.innerHTML = html;
    });
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar el cumplimiento', (e as Error).message);
  }
}

/** One hub's card, for its coordinador. */
export async function mountHubCumplimiento(box: HTMLElement, hub: HubRef): Promise<void> {
  box.innerHTML = SKELETON;
  try {
    const html = await cardFor(hub, 'Cumplimiento', await syncServerNow(), true);
    if (box.isConnected) box.innerHTML = `${html}${LEGEND}`;
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar el cumplimiento', (e as Error).message);
  }
}

async function cardFor(hub: HubRef, title: string, today: string, open: boolean): Promise<string> {
  try {
    const d = await load(hub, today);
    return d ? card(title, d, open) : shell(title, '', '<p class="c-help">Este hub no tiene un plan activo.</p>');
  } catch (e) {
    return errorBox(title, (e as Error).message);
  }
}

// ───────────── the card ─────────────

const shell = (title: string, side: string, body: string) => `<section class="c-card ic-card ic-comp"><div class="c-between"><h2 class="c-h2">${esc(title)}</h2>${side}</div>${body}</section>`;

const cap = (s: string) => s.replace(/^./, (x) => x.toUpperCase());
const dayHead = (day: string, today: string) => (day === today ? 'Hoy' : day === addDays(today, -1) ? 'Ayer' : cap(dayInWeek(day)));
const weekNo = (c: Completion, day: string) => Math.floor(daysBetween(c.cycle.from, day) / 7) + 1;
const taskText = (s: Sum) => (s.assigned > 0 ? `${fmtInt(s.done)} de ${fmtInt(s.assigned)}` : 'sin tarea');
const cell = (s: Sum, task = true) => `<span class="c-num"><b>${fmtInt(s.confirmed)}</b>${task ? `<span class="ic-when">${taskText(s)}</span>` : ''}</span>`;
const cells = (html: string[]) => `<span class="ic-comp-cells">${html.join('')}</span>`;

function verdictTag(s: Sum, goal: number): string {
  switch (verdictOf(s, goal)) {
    case 'met': return '<span class="ic-ok">Cumplió</span>';
    case 'short': return `<span class="c-tag c-tag--ink c-num">Le faltaron ${fmtInt(s.assigned - s.done)}</span>`;
    case 'none': return '<span class="ic-muted ic-small">Sin tarea ese día</span>';
  }
}

function card(title: string, d: HubData, open: boolean): string {
  const { c } = d;
  const until = d.through === null ? 'Sin confirmaciones' : `Datos hasta ${formatDay(d.through)}`;
  if (c.day === null || c.week === null) return shell(title, '', `<p class="c-help">${esc(until)}. Todavía no hay días del plan para revisar.</p>`);
  const day: Range = { from: c.day, to: c.day };
  const spans: (Range | undefined)[] = [day, c.week, undefined];
  const last = c.people.map((p) => verdictOf(sumOf(p.days, day), c.goal)).filter((v) => v !== 'none');
  const met = last.filter((v) => v === 'met').length;
  const side = d.stale ? `<span class="c-tag c-tag--ink">${esc(until)}</span>` : `<b class="c-num ic-nowrap">${fmtInt(met)} de ${fmtInt(last.length)} ${last.length === 1 ? 'cumplió' : 'cumplieron'}</b>`;
  const hub = spans.map((r) => addSums(c.people.map((p) => sumOf(p.days, r))));
  const others = spans.map((r) => sumOf(c.others, r));
  const short = c.people.map((p) => ({ p, s: sumOf(p.days, day) })).filter((x) => verdictOf(x.s, c.goal) === 'short');
  return `
    <details class="c-card ic-card ic-comp"${open ? ' open' : ''}>
      <summary>
        <div class="c-between"><h2 class="c-h2">${esc(title)}</h2>${side}</div>
        <div class="ic-comp-head">${cells([dayHead(c.day, d.today), `Semana ${weekNo(c, c.day)}`, 'Ciclo'].map((t) => `<span>${esc(t)}</span>`))}</div>
        <div class="ic-comp-row ic-comp-sum"><b>Total del equipo</b>${cells(hub.map((s) => cell(s)))}</div>
        ${deltasRow(d.deltas, spans)}
        ${short.length ? `<div class="ic-comp-row ic-comp-short">${short.map(({ p, s }) => `<span class="c-between"><b>${esc(p.label)}</b>${verdictTag(s, c.goal)}</span>`).join('')}</div>` : ''}
      </summary>
      ${c.people.map((p) => person(p, c, spans, d.deltas)).join('')}
      ${others[2]!.confirmed ? `<div class="ic-comp-row ic-comp-sum"><span>Coordinadores y otros</span>${cells(others.map((s) => cell(s, false)))}</div>` : ''}
    </details>`;
}

/** What the confirmations found against the system, added up without signs, over the same three columns. */
function deltasRow(d: Deltas | null, spans: (Range | undefined)[]): string {
  if (!d || !hasPrices(d)) return '';
  const share = deltaLines(d, 'money').find((l) => l.key === 'all')!.share;
  const cols = spans.map((r, i) => `<span class="c-num"><b>${money(foundIn(d, r))}</b>${i === spans.length - 1 ? `<span class="ic-when">${share1(share)}</span>` : ''}</span>`);
  return `<div class="ic-comp-row ic-comp-sum"><span>Diferencias encontradas</span>${cells(cols)}</div>`;
}

const foundIn = (d: Deltas, r?: Range, role?: string) =>
  d.rows.reduce((n, x) => (r && (x[1] < r.from || x[1] > r.to)) || (role && x[2] !== role) ? n : n + Math.abs(x[7] ?? 0), 0);

function person(p: PersonLine, c: Completion, spans: (Range | undefined)[], d: Deltas | null): string {
  const sums = spans.map((r) => sumOf(p.days, r));
  return `
    <details class="ic-comp-row">
      <summary class="ic-comp-sum"><span class="ic-comp-name"><b>${esc(p.label)}</b>${verdictTag(sums[0]!, c.goal)}</span>${cells(sums.map((s) => cell(s)))}</summary>
      ${personDays(p, c)}
      <p class="c-help">En todo el ciclo le tocan ${fmtInt(p.cycleAssigned)} productos.${d && hasPrices(d) ? ` Diferencias que encontró: ${money(foundIn(d, undefined, p.role))}.` : ''}</p>
    </details>`;
}

/** Every day of the cycle with data, newest first, under its week's total. */
export function personDays(p: Pick<PersonLine, 'days'>, c: Pick<Completion, 'cycle' | 'goal'>): string {
  const weeks = new Map<number, DayLine[]>();
  for (const d of [...p.days].reverse()) {
    const w = Math.floor(daysBetween(c.cycle.from, d.day) / 7) + 1;
    (weeks.get(w) ?? weeks.set(w, []).get(w)!).push(d);
  }
  const nums = (s: Sum) => `<b class="c-num">${fmtInt(s.confirmed)}</b><span class="c-num">${taskText(s)}</span>`;
  return [...weeks].map(([w, days]) => `
    <div class="ic-comp-week">
      <div class="ic-comp-day is-week"><b>Semana ${w}</b>${nums(sumOf(days))}</div>
      ${days.map((d) => dayRow(d, nums(sumOf([d])), c.goal)).join('')}
    </div>`).join('') || '<p class="c-help">Todavía no tiene días con datos.</p>';
}

/** A day opens only when a rack was left short. */
function dayRow(d: DayLine, nums: string, goal: number): string {
  const short = d.racks.filter((r) => verdictOf(r, goal) === 'short');
  const name = `<span>${esc(cap(dayInWeek(d.day)))}</span>`;
  if (!short.length) return `<div class="ic-comp-day">${name}${nums}</div>`;
  return `
    <details class="ic-comp-open"><summary class="ic-comp-day">${name}${nums}</summary>
      <ul class="ic-prods">${short.map((r) => `<li><span><b class="ic-nowrap">${esc(r.key)}</b>${r.byOther ? '<span class="ic-when">Lo hizo otra persona</span>' : ''}</span><span class="c-num ic-nowrap">${fmtInt(Math.round(r.done))} de ${fmtInt(Math.round(r.assigned))}</span></li>`).join('')}</ul>
    </details>`;
}
