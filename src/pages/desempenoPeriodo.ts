// Desempeño's dates: "Por ciclo" (all of it, or one or more weeks) or "Por fecha" (yesterday, 7 days, or a calendar).
// Cumplimiento has the same one with `single`: one week or one day per tap, with today and the days to come of the cycle.
// It changes `period` in place and calls onChange when there is something new to load.
import { monthGrid, tappedRange, toggleWeek, weekRange, weekStarted, type Cycle, type Period } from '../lib/desempeno/period';
import { addDays, formatDay, formatShortDay } from '../lib/time';
import { esc } from '../ui';

const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const DAYS = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];

export function mountPeriod(root: HTMLElement, period: Period, cycle: Cycle | null, today: string, onChange: () => void, single = false): void {
  const yesterday = addDays(today, -1);
  const started = cycle ? Array.from({ length: cycle.weeks }, (_, i) => i + 1).filter((w) => weekStarted(cycle, w, today)) : [];
  const lastDay = !single ? yesterday : cycle && weekRange(cycle, cycle.weeks).to > today ? weekRange(cycle, cycle.weeks).to : today; // of the calendar
  let open = false; // the calendar
  let first: string | null = null; // the first of its two taps
  let month = single ? today : yesterday;
  let error = '';

  const opt = (act: string, on: boolean, text: string, sub = '', off = false) =>
    `<button type="button" class="ic-opt${on ? ' is-active' : ''}" data-act="${act}" aria-pressed="${on}"${off ? ' disabled' : ''}><b>${esc(text)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</button>`;

  const weeks = (c: Cycle) => `
    <div class="ic-opts" role="group" aria-label="Semanas del ciclo">
      ${opt('all', period.weeks.length === 0, 'Todo el ciclo', `${formatShortDay(c.start)} – ${formatShortDay(weekRange(c, c.weeks).to)}`)}
      ${Array.from({ length: c.weeks }, (_, i) => i + 1).map((w) => {
        const r = weekRange(c, w);
        return opt(`w${w}`, period.weeks.includes(w), `Semana ${w}`, `${formatShortDay(r.from)} – ${formatShortDay(r.to)}`, !single && !started.includes(w));
      }).join('')}
    </div>`;

  const calendar = () => {
    const chosen = first ? { from: first, to: first } : period.cal;
    const day = (d: string) => {
      if (d.slice(0, 7) !== month.slice(0, 7)) return '<span></span>';
      const edge = chosen && (d === chosen.from || d === chosen.to);
      const cls = `${edge ? ' is-edge' : chosen && d > chosen.from && d < chosen.to ? ' is-in' : ''}`;
      return `<button type="button" class="ic-cal-day c-num${cls}" data-act="d${d}" aria-label="${esc(formatDay(d))}"${edge ? ' aria-pressed="true"' : ''}${d > lastDay ? ' disabled' : ''}>${Number(d.slice(8))}</button>`;
    };
    return `
      <div class="ic-cal">
        <div class="c-between">
          <button type="button" class="ic-cal-nav" data-act="prev" aria-label="Mes anterior">‹</button>
          <b>${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}</b>
          <button type="button" class="ic-cal-nav" data-act="next" aria-label="Mes siguiente"${month.slice(0, 7) >= lastDay.slice(0, 7) ? ' disabled' : ''}>›</button>
        </div>
        <div class="ic-cal-grid">${DAYS.map((d) => `<span class="ic-cal-head">${d}</span>`).join('')}${monthGrid(month).map(day).join('')}</div>
        <p class="c-help" role="status">${esc(single ? 'Toca un día.' : error || (first ? 'Toca el último día, o el mismo para ver solo ese.' : 'Toca el primer día.'))}</p>
      </div>`;
  };

  const dates = () => {
    const c = period.cal;
    return `
      <div class="ic-opts is-dates" role="group" aria-label="Fechas">
        ${single ? opt('hoy', period.dates === 'hoy' && !open, 'Hoy', formatDay(today)) : ''}
        ${opt('ayer', period.dates === 'ayer' && !open, 'Ayer', formatDay(yesterday))}
        ${single ? '' : opt('7d', period.dates === '7d' && !open, '7 días', `${formatShortDay(addDays(today, -7))} – ${formatShortDay(yesterday)}`)}
        ${opt('cal', period.dates === 'cal' || open, 'Calendario', c ? (c.from === c.to ? formatDay(c.from) : `${formatShortDay(c.from)} – ${formatShortDay(c.to)}`) : single ? 'Elegir día' : 'Elegir días')}
      </div>
      ${open ? calendar() : ''}`;
  };

  const draw = () => {
    root.innerHTML = `
      ${cycle && (single || started.length) ? `<div class="c-seg ic-seg-full" role="group" aria-label="Elegir periodo">
        ${([['ciclo', 'Por ciclo'], ['fecha', 'Por fecha']] as const).map(([k, t]) => `<button type="button" data-act="${k}" class="${k === period.by ? 'is-active' : ''}" aria-pressed="${k === period.by}">${t}</button>`).join('')}
      </div>` : ''}
      ${period.by === 'ciclo' && cycle ? weeks(cycle) : dates()}`;
  };

  const act = (a: string): boolean => {
    if (a === 'ciclo' || a === 'fecha') {
      if (period.by === a) return false;
      period.by = a;
      open = false;
      return true;
    }
    if (a === 'all') period.weeks = [];
    else if (/^w\d+$/.test(a)) period.weeks = single ? [Number(a.slice(1))] : toggleWeek(period.weeks, Number(a.slice(1)), started.length);
    else if (a === 'hoy' || a === 'ayer' || a === '7d') {
      period.dates = a;
      open = false;
    } else if (a === 'cal') {
      open = !open;
      first = null;
      error = '';
      month = period.cal?.to ?? (single ? today : yesterday);
      if (open || !period.cal || period.dates === 'cal') return false;
      period.dates = 'cal';
    } else if (a === 'prev' || a === 'next') {
      month = a === 'prev' ? addDays(`${month.slice(0, 7)}-01`, -1) : addDays(`${month.slice(0, 7)}-28`, 5);
      return false;
    } else if (first === null && !single) {
      first = a.slice(1);
      error = '';
      return false;
    } else {
      const r = tappedRange(first ?? a.slice(1), a.slice(1));
      first = null;
      if (!r) {
        error = 'Son más de 10 semanas. Elige menos días.';
        return false;
      }
      period.cal = r;
      period.dates = 'cal';
      open = false;
    }
    return true;
  };

  root.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act]')?.dataset.act;
    if (!a) return;
    const changed = act(a);
    draw();
    root.querySelector<HTMLElement>(`[data-act="${a}"]`)?.focus({ preventScroll: true });
    if (changed) onChange();
  });
  draw();
}
