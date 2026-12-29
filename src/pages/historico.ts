// Administración › Histórico: how each hub changed, cycle over cycle or week over week. One line per hub with its latest period
// and the change from the one before; tapped, the earlier periods. It reads the days saved every morning (ic_history), so past
// numbers don't move when the sorting changes. A period that isn't over is compared with the same days of the one before.
import { fetchThresholds } from '../lib/seguimiento/data';
import { percentOf, periodsOf, type By, type HistoryPeriod, type HistoryRow, type Totals } from '../lib/historico/stats';
import { syncServerNow } from '../lib/sources/clock';
import { supabase } from '../lib/supabase';
import { formatShortDay } from '../lib/time';
import { errorBox, esc, fmtInt } from '../ui';
import { money } from './desempenoDeltas';
import { fetchPlanHubs } from './hubSwitch';

async function fetchHistory(): Promise<HistoryRow[]> {
  const { data, error } = await supabase.rpc('ic_history_days');
  if (error) throw new Error(error.message);
  return data as HistoryRow[];
}

export async function renderHistorico(box: HTMLElement): Promise<void> {
  box.className = 'ic-stack ic-col';
  box.innerHTML = '<div class="c-skeleton" style="height:420px"></div>';
  try {
    const [today, hubs, rows] = await Promise.all([syncServerNow(), fetchPlanHubs(), fetchHistory()]);
    const goals = new Map(await Promise.all(hubs.map(async (h) => [h.hub_slug, Number((await fetchThresholds(h.hub_slug)).done_ratio)] as const)));
    if (!box.isConnected) return;
    if (!rows.length) {
      box.innerHTML = '<div class="c-empty">Todavía no hay días guardados.</div>';
      return;
    }
    let by: By = 'ciclo';
    const draw = () => {
      const open = new Set([...box.querySelectorAll<HTMLElement>('details[open]')].map((x) => x.dataset.k));
      const list = hubs.map((h) => ({ h, periods: periodsOf(rows.filter((r) => r[0] === h.hub_slug), by, today) }));
      // Every hub runs the same cycle: the period goes once, on top. A hub on another one says so on its line.
      const top = list.flatMap((x) => (x.periods[0] ? [nowOf(x.periods[0])] : []))[0] ?? '';
      const compared = list.some((x) => x.periods.some((p) => p.before));
      box.innerHTML = `
        <div class="c-seg ic-seg-full" role="group" aria-label="Comparar">${([['ciclo', 'Por ciclo'], ['semana', 'Por semana']] as const).map(([k, t]) => `<button type="button" data-by="${k}" class="${k === by ? 'is-active' : ''}" aria-pressed="${k === by}">${t}</button>`).join('')}</div>
        <section class="c-card ic-comp ic-hist">
          <div class="ic-comp-line ic-comp-head"><span>${esc(top)}</span><span>Asignado</span><span>Confirmados</span><span>Deltas</span></div>
          ${list.map(({ h, periods }) => hubRow(h.hub_slug, h.display_name, periods, goals.get(h.hub_slug)!, top)).join('')}
        </section>
        <p class="c-help">${compared
          ? `Abajo de cada número, el cambio contra ${by === 'ciclo' ? 'el ciclo' : 'la semana'} anterior. Si ${by === 'ciclo' ? 'el ciclo' : 'la semana'} no ha terminado, contra los mismos días. Toca un hub para ver ${by === 'ciclo' ? 'los ciclos anteriores' : 'las semanas anteriores'}.`
          : by === 'ciclo' ? 'Es el primer ciclo guardado: el cambio aparece cuando empiece el siguiente.' : 'Es la primera semana guardada: el cambio aparece cuando empiece la siguiente.'}</p>`;
      box.querySelectorAll<HTMLDetailsElement>('details').forEach((x) => { x.open = open.has(x.dataset.k); });
      box.querySelectorAll<HTMLElement>('[data-by]').forEach((b) => b.addEventListener('click', () => {
        by = b.dataset.by as By;
        draw();
        box.querySelector<HTMLElement>(`[data-by="${by}"]`)?.focus({ preventScroll: true });
      }));
    };
    draw();
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar el histórico', (e as Error).message);
  }
}

const nameOf = (p: HistoryPeriod) => (p.week === null ? `Ciclo ${p.cycleNo}` : `Semana ${p.week}`);
const nowOf = (p: HistoryPeriod) => `${nameOf(p)}${p.open ? ', en curso' : ''}`;
const small = (t: string) => (t ? `<span class="ic-when">${esc(t)}</span>` : '');
const signed = (n: number, text: (n: number) => string) => (n === 0 ? 'Igual' : `${n > 0 ? '+' : '−'}${text(Math.abs(n))}`);

function cells({ now, before }: HistoryPeriod, goal: number): string {
  const pct = (t: Totals | null) => (t ? percentOf(t) : null);
  const [a, b] = [pct(now), pct(before)];
  const met = now.assigned > 0 && now.done >= goal * now.assigned - 1e-9;
  return [
    a === null ? '—' : `<b class="${met ? 'is-met' : ''}">${a}%</b>${small(b === null ? '' : signed(a - b, (n) => `${n} pts`))}`,
    `<b>${fmtInt(now.confirmed)}</b>${small(before ? signed(now.confirmed - before.confirmed, fmtInt) : '')}`,
    now.delta === null ? '—' : `<b>${money(now.delta)}</b>${small(before && before.delta !== null ? signed(Math.round(now.delta) - Math.round(before.delta), money) : '')}`,
  ].map((x) => `<span class="c-num">${x}</span>`).join('');
}

function hubRow(slug: string, name: string, periods: HistoryPeriod[], goal: number, top: string): string {
  const [last, ...rest] = periods;
  if (!last) return `<div class="ic-comp-row"><div class="ic-comp-line"><span><b>${esc(name)}</b>${small('Sin días guardados')}</span></div></div>`;
  const line = (title: string, sub: string, p: HistoryPeriod, tag: string) => `<${tag} class="ic-comp-line"><span>${title}${small(sub)}</span>${cells(p, goal)}</${tag}>`;
  const main = (tag: string) => line(`<b>${esc(name)}</b>`, nowOf(last) === top ? '' : nowOf(last), last, tag);
  if (!rest.length) return `<div class="ic-comp-row">${main('div')}</div>`;
  // Weeks of an earlier cycle say which one.
  const title = (p: HistoryPeriod) => (p.week !== null && p.cycleNo !== last.cycleNo ? `${nameOf(p)}, ciclo ${p.cycleNo}` : nameOf(p));
  return `<details class="ic-comp-row" data-k="${esc(slug)}">${main('summary')}<div class="ic-comp-in">${rest.map((p) =>
    `<div class="ic-comp-row">${line(esc(title(p)), `${formatShortDay(p.from)} – ${formatShortDay(p.to)}`, p, 'div')}</div>`).join('')}</div></details>`;
}
