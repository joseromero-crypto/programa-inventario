// Pieces shared by the priority list screen and Plan.
import type { PriorityReport } from '../generator/types';
import { esc, fmtInt } from '../ui';

/** "SKUs con prioridad muy separados": the reasons, and the moves behind a tap. */
export function priorityAlert(alert: PriorityReport['alert']): string {
  if (!alert) return '';
  const moves = alert.moves.length ? `
    <details class="ic-moves">
      <summary>Ver ${alert.moves.length === 1 ? 'el movimiento sugerido' : `${fmtInt(alert.moves.length)} movimientos sugeridos`}</summary>
      <ol>${alert.moves.map((m) => `<li><b>${esc(m.name)}</b>: de ${esc(m.from)} a <b class="ic-nowrap">${esc(m.to)}</b><span class="ic-when">A cambio, ${esc(m.swapName)} va a ${esc(m.from)}</span></li>`).join('')}</ol>
      <p class="c-help">Solo es una sugerencia: la app no conoce los tamaños. El coordinador decide y lo cambia en la app de sorting.</p>
    </details>` : '';
  return `<section class="c-card c-card--outline ic-card ic-alert"><h2 class="ic-subhead ic-mt0">SKUs con prioridad muy separados</h2><ul class="ic-msgs">${alert.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>${moves}</section>`;
}
