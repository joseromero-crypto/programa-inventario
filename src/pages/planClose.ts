// Plan › Cierre semanal (spec 5.2). "Preparar cierre" reads the current sorting and tiers here,
// ic-admin computes the close on the server (nothing is written) and the summary is shown.
// "Aplicar cierre" asks for the PIN again; ic-admin recomputes and only writes when the result is
// identical to what was shown (fingerprint). Past and current weeks are never changed.
import { dayInWeek, dayName, momentName } from '../lib/dayLabel';
import { loadGeneratorInput, type RoleRow } from '../lib/plan/inputs';
import type { ViewPlan } from '../lib/plan/model';
import { closeApply, closePreview, fetchCloses, type ClosePreview, type CloseRequestBody, type WeekCloseRow } from '../lib/plan/store';
import { closeInputs } from '../lib/seguimiento/data';
import { esc, errorBox, fmtInt, pinDialog, toast } from '../ui';

const ORIGIN_LABEL: Record<string, string> = {
  rescheduled: 'Reprogramada',
  revisit: 'Revisita',
  auto_new_unit: 'Nueva',
  rebalance: 'Tiers semanales',
};

export async function mountClose(el: HTMLElement, plan: ViewPlan, roles: RoleRow[], today: string, onApplied: () => Promise<void>): Promise<void> {
  if (plan.id === null) return;
  const planId = plan.id;
  let closes: WeekCloseRow[] = [];
  try {
    closes = await fetchCloses(planId);
  } catch (e) {
    el.innerHTML = errorBox('No se pudieron leer los cierres', (e as Error).message);
    return;
  }
  const weeks = [...new Set(plan.slots.map((s) => s.week))].sort((a, b) => a - b);
  const closed = new Set(closes.map((c) => c.week));
  const next = weeks.find((w) => !closed.has(w)) ?? null;
  const lastDay = (w: number) => plan.slots.filter((s) => s.week === w).reduce((m, s) => (s.day > m ? s.day : m), '');
  const roleLabel = (k: string) => roles.find((r) => r.role_key === k)?.label ?? k;
  let req: CloseRequestBody | null = null;
  let preview: ClosePreview | null = null;

  const history = closes.length
    ? closes.map((c) => `<details class="ic-exc"><summary><span>Semana ${c.week} cerrada</span><span class="ic-muted ic-small">${esc(momentName(new Date(c.closed_at), plan))}</span></summary><ul class="ic-close-list">${(c.summary.lines ?? []).map((l) => `<li>${esc(l)}</li>`).join('')}</ul></details>`).join('')
    : '<p class="c-help">Todavía no se ha cerrado ninguna semana.</p>';

  const paint = (body = '') => {
    const notOver = next !== null && lastDay(next) > today;
    el.innerHTML = `
      <section class="c-card ic-card">
        <h2 class="ic-subhead ic-mt0">Cierre semanal</h2>
        <p class="c-help">Reprograma lo que quedó pendiente, agrega revisitas y ubicaciones nuevas, quita las que ya no están y recalcula los tiers semanales de la semana siguiente. Las semanas pasadas y la actual no se tocan. Primero ves el resumen; nada se guarda hasta “Aplicar cierre”.</p>
        ${next === null ? '<p class="c-help">Todas las semanas del ciclo están cerradas.</p>' : `
          <div class="c-row ic-actions">
            <button class="c-btn c-btn--outline" data-close="preview">Preparar cierre de la Semana ${next}</button>
          </div>
          ${notOver ? `<p class="c-help">La Semana ${next} termina el ${esc(dayInWeek(lastDay(next)))}: puedes ver la vista previa, pero se aplica a partir de ese día.</p>` : ''}
          ${plan.status !== 'active' ? '<p class="c-help">Este plan es un borrador: el cierre se puede ver, pero solo se aplica al plan activo.</p>' : ''}`}
        <div id="close-body">${body}</div>
        ${history}
      </section>`;
    el.querySelector('[data-close="preview"]')?.addEventListener('click', () => void onPreview());
    el.querySelector('[data-close="apply"]')?.addEventListener('click', () => void onApply());
  };

  const showPreview = (p: ClosePreview) => {
    const changes = [...p.add.map((a) => ({ k: a.unitKey, d: a.day, r: a.role, what: ORIGIN_LABEL[a.origin] ?? a.origin, note: a.note })),
      ...p.remove.map((x) => ({ k: x.unitKey, d: x.day, r: x.role, what: x.reason === 'removed' ? 'Se quita' : 'Sale de tiers semanales', note: x.reason === 'removed' ? 'ya no está en el sorting' : 'se recalcula con los tiers actuales' }))]
      .sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0) || (a.k < b.k ? -1 : 1));
    return `
      <div class="ic-stack ic-close-prev">
        ${p.blockers.map((b) => `<div class="c-highlight c-highlight--ink"><b>${esc(b)}</b></div>`).join('')}
        ${p.warnings.map((w) => `<p class="c-help"><b>Ojo:</b> ${esc(w)}</p>`).join('')}
        ${p.overSlots.length ? `<div class="ic-units">${p.overSlots.map((o) => `<span class="ic-unit">${esc(dayName(o.day, plan))} · ${esc(roleLabel(o.role))} · +${fmtInt(o.over)}</span>`).join('')}</div>` : ''}
        <ul class="ic-close-list">${p.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
        ${changes.length ? `<div class="c-table-wrap ic-close-changes"><table class="c-table"><thead><tr><th>Ubicación</th><th>Cambio</th><th>Cuándo</th><th>Rol</th></tr></thead><tbody>${changes.map((c) => `
          <tr><td class="ic-nowrap"><b>${esc(c.k)}</b></td><td>${esc(c.what)}<span class="ic-when">${esc(c.note)}</span></td><td class="ic-nowrap">${esc(dayName(c.d, plan))}</td><td>${esc(roleLabel(c.r))}</td></tr>`).join('')}</tbody></table></div>` : '<p class="c-help">El cierre no cambia ninguna semana que viene.</p>'}
        <p class="c-help c-num">${fmtInt(p.unitStates.length)} ubicaciones de la semana quedan registradas (SKUs confirmados y pendientes).</p>
        ${p.canApply ? '<div class="c-row"><button class="c-btn c-btn--ink" data-close="apply">Aplicar cierre</button></div>' : ''}
      </div>`;
  };

  const onPreview = async () => {
    if (next === null) return;
    const body = el.querySelector<HTMLElement>('#close-body')!;
    body.innerHTML = '<p class="c-help">Leyendo sorting, Masterview y tiers actuales…</p>';
    try {
      const loaded = await loadGeneratorInput(plan.hubSlug);
      const ci = closeInputs(loaded);
      req = { plan_id: planId, week: next, sorting_version: ci.sortingVersion, units: ci.units, weekly: ci.weekly };
      body.innerHTML = '';
    } catch (e) {
      body.innerHTML = errorBox('No se pudieron leer los datos', (e as Error).message);
      return;
    }
    const r: CloseRequestBody = req;
    const ok = await pinDialog({
      title: `Preparar cierre de la Semana ${next}`,
      text: 'Calcula el cierre con las confirmaciones y el sorting de ahora. No se guarda nada.',
      confirm: 'Preparar',
      run: async (pin) => {
        preview = await closePreview(pin, r);
      },
    });
    if (ok && preview) paint(showPreview(preview));
  };

  const onApply = async () => {
    if (!req || !preview) return;
    const r = req;
    const p = preview;
    const ok = await pinDialog({
      title: `Aplicar cierre de la Semana ${r.week}`,
      text: `Se escriben ${p.add.length} altas y ${p.remove.length} bajas en las semanas que vienen y la Semana ${r.week} queda cerrada. Si algo cambió desde la vista previa, no se guarda nada.`,
      confirm: 'Aplicar cierre',
      run: async (pin) => {
        await closeApply(pin, r, p.fingerprint);
      },
    });
    if (!ok) return;
    toast(`Semana ${r.week} cerrada`);
    await onApplied();
  };

  paint();
}
