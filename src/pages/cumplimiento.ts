// Cumplimiento: who did their task, in products, for the last day with data, its week and the cycle. No filters.
// Administración opens on it: one table, a line per hub with three percentages (Jose, 2026-12-22: the cards were too much).
// A hub opens into its people with their counts and one line of deltas; a person, into their days. The coordinador's screen
// starts at the people of its hub. Always the active plan, never a draft.
import { completionOf, addSums, sumOf, verdictOf, type Completion, type DayLine, type PersonLine, type Sum } from '../lib/cumplimiento/stats';
import { fetchDeltas, type Deltas } from '../lib/desempeno/deltas';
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
import { hasPrices, money } from './desempenoDeltas';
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

type Data = HubData | Error | null;
const SPAN_HEAD = ['Ayer', 'Semana', 'Ciclo'];
const table = (help: string, rows: string) => `
  <section class="c-card ic-comp">
    <div class="ic-comp-line ic-comp-head"><span></span>${SPAN_HEAD.map((t) => `<span>${t}</span>`).join('')}</div>
    ${rows}
  </section>
  <p class="c-help">${help}</p>`;

/** Every hub in one table. Each line fills in as soon as its hub answers. */
export async function renderCumplimiento(box: HTMLElement): Promise<void> {
  box.className = 'ic-stack ic-comp-page';
  box.innerHTML = '<div class="c-skeleton" style="height:420px"></div>';
  try {
    const [today, hubs] = await Promise.all([syncServerNow(), fetchPlanHubs()]);
    if (!box.isConnected) return;
    box.innerHTML = table('De los productos que le tocaban a cada equipo, cuántos confirmó. Toca un hub para ver a su gente.', hubs.map((h) =>
      `<div class="ic-comp-row" data-hub-row="${esc(h.hub_slug)}">${line(`<b>${esc(h.display_name)}</b><span class="ic-when">Leyendo…</span>`, ['', '', ''])}</div>`).join(''));
    await pooled(hubs, AT_ONCE, async (h) => {
      const d = await load(h, today).catch((e: Error) => e);
      const el = box.querySelector(`[data-hub-row="${CSS.escape(h.hub_slug)}"]`);
      if (el) el.innerHTML = hubRow(h.display_name, d);
    });
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar el cumplimiento', (e as Error).message);
  }
}

/** One hub's people, for its coordinador. */
export async function mountHubCumplimiento(box: HTMLElement, hub: HubRef): Promise<void> {
  box.innerHTML = '<div class="c-skeleton" style="height:240px"></div>';
  try {
    const d = await load(hub, await syncServerNow());
    if (!box.isConnected) return;
    const c = d?.c;
    box.innerHTML = !d ? '<div class="c-empty">Este hub no tiene un plan activo.</div>'
      : !c?.day ? `<div class="c-empty">${esc(until(d))}. Todavía no hay días del plan para revisar.</div>`
      : table('Productos que confirmó cada quien, de los que le tocaban. Toca a una persona para ver sus días.', `<div class="ic-comp-row">${line(`<b>Equipo</b><span class="ic-when">${esc(status(d))}</span>`, totals(d))}</div>${people(d)}`);
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar el cumplimiento', (e as Error).message);
  }
}

// ───────────── lines ─────────────

const cap = (s: string) => s.replace(/^./, (x) => x.toUpperCase());
const line = (name: string, cells: string[], tag = 'div') => `<${tag} class="ic-comp-line"><span>${name}</span>${cells.map((x) => `<span class="c-num">${x}</span>`).join('')}</${tag}>`;
const until = (d: HubData) => (d.through === null ? 'Sin confirmaciones' : `Datos hasta ${formatDay(d.through)}`);

/** The three columns: the last day with data that had racks, its week and the whole cycle. */
const spansOf = (c: Completion): (Range | undefined)[] => [{ from: c.day!, to: c.day! }, c.week!, undefined];

/** Who met their task that day. The day is named only when it isn't yesterday, as the column says. */
function status({ c, today, ...d }: HubData): string {
  const met = c.people.map((p) => verdictOf(sumOf(p.days, { from: c.day!, to: c.day! }), c.goal)).filter((v) => v !== 'none');
  const n = met.filter((v) => v === 'met').length;
  if (d.stale) return until({ c, today, ...d });
  const count = `${fmtInt(n)} de ${fmtInt(met.length)}`;
  if (c.day === addDays(today, -1)) return `${count} ${met.length === 1 ? 'cumplió' : 'cumplieron'}`;
  return `${c.day === today ? 'Hoy' : cap(dayInWeek(c.day!))}: ${count}`;
}

const mark = (s: Sum, goal: number, text: string) => `<b class="${verdictOf(s, goal) === 'met' ? 'is-met' : ''}">${text}</b>`;
const totals = ({ c }: HubData) => spansOf(c).map((r) => {
  const s = addSums(c.people.map((p) => sumOf(p.days, r)));
  return s.assigned > 0 ? mark(s, c.goal, `${Math.round((s.done / s.assigned) * 100)}%`) : '—';
});

function hubRow(name: string, d: Data): string {
  const say = (text: string) => line(`<b>${esc(name)}</b><span class="ic-when">${esc(text)}</span>`, ['', '', '']);
  if (d === null) return say('Sin plan activo');
  if (d instanceof Error) return say(`No se pudo leer: ${d.message}`);
  if (d.c.day === null) return say(until(d));
  return `<details>${line(`<b>${esc(name)}</b><span class="ic-when">${esc(status(d))}</span>`, totals(d), 'summary')}<div class="ic-comp-in">${people(d)}</div></details>`;
}

/** One line per person: what they confirmed of their task. Whoever has no racks shows everything they confirmed. */
function people({ c, deltas }: HubData): string {
  const spans = spansOf(c);
  const rows = c.people.map((p) => {
    const cells = spans.map((r) => {
      const s = sumOf(p.days, r);
      if (p.cycleAssigned === 0) return fmtInt(s.confirmed);
      return s.assigned > 0 ? `${mark(s, c.goal, fmtInt(s.done))}<span class="ic-when">de ${fmtInt(s.assigned)}</span>` : '—';
    });
    return `<details class="ic-comp-row">${line(`${esc(p.label)}${p.cycleAssigned === 0 ? '<span class="ic-when">Sin estantes</span>' : ''}`, cells, 'summary')}${personDays(p, c)}</details>`;
  }).join('');
  const found = (r?: Range) => deltas!.rows.reduce((n, x) => (r && (x[1] < r.from || x[1] > r.to) ? n : n + Math.abs(x[7] ?? 0)), 0);
  return rows + (deltas && hasPrices(deltas) ? `<div class="ic-comp-row ic-muted">${line('Diferencias', spans.map((r) => money(found(r))))}</div>` : '');
}

/** The days with data, newest first: the latest week open, the earlier ones in one line each. */
function personDays(p: PersonLine, c: Completion): string {
  const weeks = new Map<number, DayLine[]>();
  for (const d of [...p.days].reverse()) {
    const w = Math.floor(daysBetween(c.cycle.from, d.day) / 7) + 1;
    (weeks.get(w) ?? weeks.set(w, []).get(w)!).push(d);
  }
  if (!weeks.size) return '<p class="c-help">Todavía no tiene días con datos.</p>';
  const nums = (s: Sum) => `<span class="c-num">${s.assigned > 0 ? `${fmtInt(s.done)} de ${fmtInt(s.assigned)}` : '—'}</span><span class="c-num">${fmtInt(s.confirmed)}</span>`;
  return `<div class="ic-comp-days">
    <div class="ic-comp-day ic-comp-head"><span></span><span>Su tarea</span><span>Todo</span></div>
    ${[...weeks].map(([w, days], i) => `
    <details${i === 0 ? ' open' : ''}><summary class="ic-comp-day"><b>Semana ${w}</b>${nums(sumOf(days))}</summary>
      ${days.map((d) => dayRow(d, nums(sumOf([d])), c.goal)).join('')}
    </details>`).join('')}
  </div>`;
}

/** A day opens only when a rack was left short. */
function dayRow(d: DayLine, nums: string, goal: number): string {
  const short = d.racks.filter((r) => verdictOf(r, goal) === 'short');
  const name = esc(cap(dayInWeek(d.day)));
  if (!short.length) return `<div class="ic-comp-day"><span>${name}</span>${nums}</div>`;
  return `
    <details><summary class="ic-comp-day"><span class="ic-comp-link">${name}</span>${nums}</summary>
      <ul class="ic-prods">${short.map((r) => `<li><span><b class="ic-nowrap">${esc(r.key)}</b>${r.byOther ? '<span class="ic-when">Lo hizo otra persona</span>' : ''}</span><span class="c-num ic-nowrap">${fmtInt(Math.round(r.done))} de ${fmtInt(Math.round(r.assigned))}</span></li>`).join('')}</ul>
    </details>`;
}
