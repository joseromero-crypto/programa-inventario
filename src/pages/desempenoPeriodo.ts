// The period filter of Cumplimiento and Desempeño: "Por ciclo" (all of it, or one week) or "Por fecha" (today, yesterday, or a
// day in the calendar). One tap, one period. It changes `period` in place and calls onChange when it changed.
import { monthGrid, weekRange, type Cycle, type Period } from '../lib/desempeno/period';
import { addDays, formatDay, formatShortDay } from '../lib/time';
import { esc } from '../ui';

const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const DAYS = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];

export function mountPeriod(root: HTMLElement, period: Period, cycle: Cycle | null, today: string, onChange: () => void): void {
  const cycleEnd = cycle ? weekRange(cycle, cycle.weeks).to : today;
  const lastDay = cycleEnd > today ? cycleEnd : today; // of the calendar
  let open = false; // the calendar
  let month = today;

  const opt = (act: string, on: boolean, text: string, sub: string) =>
    `<button type="button" class="ic-opt${on ? ' is-active' : ''}" data-act="${act}" aria-pressed="${on}"><b>${esc(text)}</b><span>${esc(sub)}</span></button>`;

  const weeks = (c: Cycle) => `
    <div class="ic-opts" role="group" aria-label="Semanas del ciclo">
      ${opt('all', period.week === null, 'Todo el ciclo', `${formatShortDay(c.start)} – ${formatShortDay(cycleEnd)}`)}
      ${Array.from({ length: c.weeks }, (_, i) => i + 1).map((w) => {
        const r = weekRange(c, w);
        return opt(`w${w}`, period.week === w, `Semana ${w}`, `${formatShortDay(r.from)} – ${formatShortDay(r.to)}`);
      }).join('')}
    </div>`;

  const calendar = () => {
    const day = (d: string) => {
      if (d.slice(0, 7) !== month.slice(0, 7)) return '<span></span>';
      const on = d === period.cal;
      return `<button type="button" class="ic-cal-day c-num${on ? ' is-edge' : ''}" data-act="d${d}" aria-label="${esc(formatDay(d))}"${on ? ' aria-pressed="true"' : ''}${d > lastDay ? ' disabled' : ''}>${Number(d.slice(8))}</button>`;
    };
    return `
      <div class="ic-cal">
        <div class="c-between">
          <button type="button" class="ic-cal-nav" data-act="prev" aria-label="Mes anterior">‹</button>
          <b>${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}</b>
          <button type="button" class="ic-cal-nav" data-act="next" aria-label="Mes siguiente"${month.slice(0, 7) >= lastDay.slice(0, 7) ? ' disabled' : ''}>›</button>
        </div>
        <div class="ic-cal-grid">${DAYS.map((d) => `<span class="ic-cal-head">${d}</span>`).join('')}${monthGrid(month).map(day).join('')}</div>
      </div>`;
  };

  const dates = () => `
      <div class="ic-opts is-dates" role="group" aria-label="Fechas">
        ${opt('hoy', period.dates === 'hoy' && !open, 'Hoy', formatDay(today))}
        ${opt('ayer', period.dates === 'ayer' && !open, 'Ayer', formatDay(addDays(today, -1)))}
        ${opt('cal', period.dates === 'cal' || open, 'Calendario', period.cal ? formatDay(period.cal) : 'Elegir día')}
      </div>
      ${open ? calendar() : ''}`;

  const draw = () => {
    root.innerHTML = `
      ${cycle ? `<div class="c-seg ic-seg-full" role="group" aria-label="Elegir periodo">
        ${([['ciclo', 'Por ciclo'], ['fecha', 'Por fecha']] as const).map(([k, t]) => `<button type="button" data-act="${k}" class="${k === period.by ? 'is-active' : ''}" aria-pressed="${k === period.by}">${t}</button>`).join('')}
      </div>` : ''}
      ${period.by === 'ciclo' && cycle ? weeks(cycle) : dates()}`;
  };

  const act = (a: string): void => {
    if (a === 'prev') month = addDays(`${month.slice(0, 7)}-01`, -1);
    else if (a === 'next') month = addDays(`${month.slice(0, 7)}-28`, 5);
    else if (a === 'cal') {
      open = !open;
      month = period.cal ?? today;
      if (!open && period.cal) period.dates = 'cal';
    } else {
      open = false;
      if (a === 'ciclo' || a === 'fecha') period.by = a;
      else if (a === 'all') period.week = null;
      else if (a === 'hoy' || a === 'ayer') period.dates = a;
      else if (a[0] === 'w') period.week = Number(a.slice(1));
      else {
        period.cal = a.slice(1);
        period.dates = 'cal';
      }
    }
  };

  root.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act]')?.dataset.act;
    if (!a) return;
    const before = JSON.stringify(period);
    act(a);
    draw();
    root.querySelector<HTMLElement>(`[data-act="${a}"]`)?.focus({ preventScroll: true });
    if (JSON.stringify(period) !== before) onChange();
  });
  draw();
}
