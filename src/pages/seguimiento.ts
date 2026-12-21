// Hub › Seguimiento (spec 7.4): the plan's locations matched to confirmations.
// Three views: by shelf (every location of the hub, grouped by aisle), by day (each person's
// locations), and pendientes (by owner, plus SKUs never confirmed this cycle).
// v1 is a list. A floor map would reuse groups() (aisle → locations, walking order) as its data.
import { syncServerNow } from '../lib/sources/clock';
import { fetchHubConfig, type RoleRow } from '../lib/plan/inputs';
import { dayInWeek, dayName, dayTimeName, momentName } from '../lib/dayLabel';
import { isSheetPlan } from '../lib/plan/model';
import { groups, fetchTrackedPlan, loadTracking, type TrackedUnit, type TrackedVisit, type Tracking } from '../lib/seguimiento/data';
import { workdaysBetween } from '../lib/time';
import type { HubRef } from '../router';
import { errorBox, esc, fmtInt, fmtPct, header } from '../ui';

type Tab = 'estante' | 'dia' | 'pendientes';

interface State {
  hub: HubRef;
  t: Tracking;
  tab: Tab;
  open: Set<string>; // aisles opened in the shelf view
  day: string;
  filter: 'all' | 'todo';
}

export async function renderSeguimiento(root: HTMLElement, hub: HubRef): Promise<void> {
  root.innerHTML = `
    <main class="c-page">
      ${header({ title: 'Seguimiento', sub: hub.display_name, back: hub.display_name })}
      <div class="ic-stack" id="seg">
        <p class="c-help" id="seg-msg">Leyendo el plan, el sorting y las confirmaciones…</p>
        <div class="c-skeleton" style="height:120px"></div><div class="c-skeleton" style="height:360px"></div>
      </div>
    </main>`;
  const box = root.querySelector<HTMLElement>('#seg')!;
  try {
    const [today, { roles }, plan] = await Promise.all([syncServerNow(), fetchHubConfig(hub.hub_slug), fetchTrackedPlan(hub.hub_slug)]);
    if (!plan) {
      if (box.isConnected) box.innerHTML = `<div class="c-empty">${esc(hub.display_name)} todavía no tiene plan. El coordinador lo genera en Plan.</div>`;
      return;
    }
    const t = await loadTracking(hub.hub_slug, plan, roles, today);
    if (!box.isConnected) return;
    const days = planDays(t);
    const day = [...days].reverse().find((d) => d <= today) ?? days[0] ?? today;
    paint(box, { hub, t, tab: 'estante', open: new Set(), day, filter: 'all' });
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar el seguimiento', (e as Error).message);
  }
}

const planDays = (t: Tracking) => [...new Set(t.plan.slots.map((s) => s.day))].sort();
const roleLabel = (roles: RoleRow[], k: string) => roles.find((r) => r.role_key === k)?.label ?? (k === 'extra' ? 'Coordinador' : k);

function whoLabel(t: Tracking, i: number): string {
  const w = t.who[i];
  if (!w) return '—';
  if (w.role === 'extra') return w.name ? `${w.name} (coordinador)` : 'Coordinador';
  return roleLabel(t.roles, w.role);
}

// ───────────── status ─────────────


function statusTag(t: Tracking, v: TrackedVisit): string {
  const r = v.result;
  const on = r.doneOn ? ` · ${esc(dayInWeek(r.doneOn))}` : '';
  switch (r.status) {
    case 'done': return `<span class="c-tag ic-st">Hecha</span>`;
    case 'late': return `<span class="c-tag c-tag--neutral ic-st">Tarde · hecha${on}</span>`;
    case 'other': {
      const top = r.people.find((p) => t.who[p.who]?.role !== v.slot.role);
      const byCoord = top && t.who[top.who]?.role === 'extra';
      return `<span class="c-tag c-tag--neutral ic-st">${byCoord ? 'Hecha por coordinador' : 'Hecha por otro rol'}</span>`;
    }
    case 'overdue': return `<span class="c-tag c-tag--ink ic-st">Tarde · sin confirmar</span>`;
    case 'pending':
      if (r.removed) return `<span class="c-tag ic-tag-line ic-st">Ya no está en el sorting</span>`;
      return `<span class="c-tag ic-tag-line ic-st">${r.awaitingData ? 'Pendiente · sin datos aún' : 'Pendiente'}</span>`;
  }
}

/** Visits that can be judged: a location without products in the sorting can never be marked as done. */
const judged = (vs: TrackedVisit[]) => vs.filter((v) => !v.result.removed);

function counts(vs: TrackedVisit[]) {
  const c = { done: 0, late: 0, other: 0, overdue: 0, pending: 0 };
  for (const v of vs) c[v.result.status]++;
  return c;
}

// ───────────── page ─────────────

function paint(box: HTMLElement, st: State): void {
  const t = st.t;
  const tabs: [Tab, string][] = [['estante', 'Por estante'], ['dia', 'Por día'], ['pendientes', 'Pendientes']];
  box.innerHTML = `
    ${freshness(t)}
    ${summary(t)}
    <div class="c-seg ic-seg-full" role="tablist">${tabs.map(([k, l]) => `<button role="tab" data-tab="${k}" class="${st.tab === k ? 'is-active' : ''}">${l}</button>`).join('')}</div>
    <div id="seg-body">${st.tab === 'estante' ? byShelf(st) : st.tab === 'dia' ? byDay(st) : pendientes(st)}</div>`;
  box.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    st.tab = b.dataset.tab as Tab;
    paint(box, st);
  }));
  box.querySelectorAll<HTMLButtonElement>('[data-aisle]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.aisle!;
    if (st.open.has(k)) st.open.delete(k);
    else st.open.add(k);
    paint(box, st);
    box.querySelector(`[data-aisle="${CSS.escape(k)}"]`)?.scrollIntoView({ block: 'nearest' });
  }));
  box.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((b) => b.addEventListener('click', () => {
    st.filter = b.dataset.filter as State['filter'];
    paint(box, st);
  }));
  box.querySelectorAll<HTMLButtonElement>('[data-week]').forEach((b) => b.addEventListener('click', () => {
    const w = Number(b.dataset.week);
    const days = planDays(t).filter((d) => weekOf(t, d) === w);
    st.day = days.find((d) => dayInWeek(d) === dayInWeek(st.day)) ?? days[0] ?? st.day;
    paint(box, st);
  }));
  box.querySelectorAll<HTMLButtonElement>('[data-day]').forEach((b) => b.addEventListener('click', () => {
    st.day = b.dataset.day!;
    paint(box, st);
  }));
}

const weekOf = (t: Tracking, d: string) => t.plan.slots.find((s) => s.day === d)?.week ?? 0;

function freshness(t: Tracking): string {
  const p = t.plan;
  const last = t.lastEventTs ? momentName(new Date(t.lastEventTs), p) : 'ninguna';
  const stale = t.dataThrough ? workdaysBetween(t.dataThrough, t.today) > 2 : true;
  const draft = p.status === 'draft';
  return `
    <section class="c-card ic-card ic-fresh">
      <div class="c-between"><span class="c-label">Confirmaciones hasta</span>${stale ? '<span class="c-tag c-tag--ink">Desactualizado</span>' : ''}</div>
      <b class="ic-fresh-when">${esc(last)}</b>
      <p class="c-help">Llegan cuando se sube el archivo de confirmaciones a Drive y el puente de las 23:00 las copia. Lo de después todavía no aparece, y por eso no se marca como tarde.</p>
      <p class="c-help">${draft ? '<b>Plan en borrador (sin activar).</b> Así se vería el seguimiento del ' : isSheetPlan(p) ? 'Programa de la hoja: ' : 'Plan activo: '}${isSheetPlan(p) ? '' : `ciclo ${p.cycleNo ?? ''}, `}Semana 1 a ${p.cycleWeeks}. Hoy es ${esc(dayName(t.today, p))}.</p>
    </section>`;
}

function summary(t: Tracking): string {
  const all = t.visits.filter((v) => !v.slot.extra && v.slot.day <= t.today);
  const due = judged(all);
  const gone = all.length - due.length;
  const c = counts(due);
  const cov = t.coverage;
  const pct = cov.inSorting ? cov.confirmedInSorting / cov.inSorting : 0;
  return `
    <section class="c-highlight" aria-label="Cobertura del ciclo">
      <span class="c-label ic-on-teal">Cobertura del ciclo hasta hoy</span>
      <b class="ic-cov c-num">${fmtPct(pct)}</b>
      <span class="ic-small c-num">${fmtInt(cov.confirmedInSorting)} de ${fmtInt(cov.inSorting)} SKUs del sorting confirmados por alguien (coordinadores incluidos). ${fmtInt(cov.records)} confirmaciones en total.</span>
      <div class="c-cells ic-sum-cells">
        <div class="c-cell"><span>Hechas</span><b class="c-num">${fmtInt(c.done)}</b></div>
        <div class="c-cell"><span>Tarde</span><b class="c-num">${fmtInt(c.late + c.overdue)}</b></div>
        <div class="c-cell"><span>Otro rol</span><b class="c-num">${fmtInt(c.other)}</b></div>
        <div class="c-cell"><span>Pendientes</span><b class="c-num">${fmtInt(c.pending)}</b></div>
      </div>
      <span class="ic-small">Ubicaciones programadas hasta hoy: ${fmtInt(due.length)}. Hecha = el rol asignado confirmó al menos ${Math.round(Number(t.thresholds.done_ratio) * 100)}% de los SKUs esperados con stock ese día (o antes en la semana); tarde = hasta ${t.thresholds.late_window_days} días hábiles después.${gone ? ` ${gone === 1 ? 'Otra visita no se cuenta: su ubicación' : `Otras ${fmtInt(gone)} visitas no se cuentan: su ubicación`} no está en el sorting.` : ''}</span>
    </section>`;
}

// ───────────── by shelf ─────────────

function byShelf(st: State): string {
  const t = st.t;
  const filters = `<div class="c-chips" aria-label="Filtro">
    <button class="c-chip${st.filter === 'all' ? ' is-active' : ''}" data-filter="all">Todos</button>
    <button class="c-chip${st.filter === 'todo' ? ' is-active' : ''}" data-filter="todo">Solo pendientes y tarde</button></div>`;
  const rows = groups(t).map((g) => {
    const vs = judged(g.units.flatMap((u) => u.visits.filter((v) => v.slot.day <= t.today)));
    const gone = g.units.every((u) => !u.inSorting);
    const c = counts(vs);
    if (st.filter === 'todo' && c.pending + c.overdue === 0) return '';
    const open = st.open.has(g.name);
    const name = /^[A-ZÑ0-9]{1,3}$/i.test(g.name) ? `Pasillo ${g.name}` : g.name;
    const meta = [
      `${fmtInt(g.units.length)} ${g.units.length === 1 ? 'ubicación' : 'ubicaciones'}`,
      gone ? 'no está en el sorting' : vs.length ? `${fmtInt(c.done + c.late + c.other)}/${fmtInt(vs.length)} hechas` : 'nada programado hasta hoy',
      c.overdue ? `${fmtInt(c.overdue)} tarde` : '',
    ].filter(Boolean).join(' · ');
    const units = open ? `<div class="ic-shelves">${g.units.filter((u) => st.filter === 'all' || judged(u.visits).some((v) => v.slot.day <= t.today && (v.result.status === 'pending' || v.result.status === 'overdue'))).map((u) => shelfCard(t, u)).join('')}</div>` : '';
    return `<div class="ic-aisle${open ? ' is-open' : ''}">
      <button class="c-list-row" data-aisle="${esc(g.name)}" aria-expanded="${open}"><span class="c-list-row-title">${esc(name)}</span><span class="c-list-row-meta c-num">${esc(meta)}</span><span class="ic-chev${open ? ' is-open' : ''}" aria-hidden="true">›</span></button>
      ${units}</div>`;
  }).join('');
  return `${filters}<div class="ic-aisles">${rows || '<div class="c-empty">Nada pendiente.</div>'}</div>`;
}

function shelfCard(t: Tracking, u: TrackedUnit): string {
  const n = u.skus.length;
  const visits = u.visits.length
    ? u.visits.map((v) => visitLine(t, v)).join('')
    : '<p class="ic-muted ic-small">No está programada en este ciclo.</p>';
  return `
    <article class="ic-shelf">
      <div class="c-between"><b class="ic-shelf-key">${esc(u.key)}</b><span class="ic-muted ic-small c-num ic-nowrap">${u.inSorting ? `${fmtInt(n)} SKUs` : 'ya no está en el sorting'}</span></div>
      ${visits}
    </article>`;
}

function visitLine(t: Tracking, v: TrackedVisit): string {
  const r = v.result;
  const when = dayName(v.slot.day, t.plan);
  const people = r.people.length
    ? r.people.map((p) => `${esc(whoLabel(t, p.who))}: ${fmtInt(p.skus)} ${p.skus === 1 ? 'SKU' : 'SKUs'}, ${esc(dayTimeName(p.lastDay, p.lastTime, t.plan))}`).join('<br>')
    : v.slot.day <= t.today ? 'Sin confirmaciones todavía.' : '';
  return `
    <div class="ic-visit">
      <div class="ic-visit-top"><span class="ic-visit-when">${esc(when)}</span>${v.slot.day <= t.today || r.status !== 'pending' ? statusTag(t, v) : '<span class="ic-muted ic-small">programada</span>'}</div>
      <span class="ic-small">${esc(roleLabel(t.roles, v.slot.role))}${v.slot.extra ? ' · bloque extra' : ''} · meta ${fmtInt(r.target)} de ${fmtInt(r.skus)} SKUs · ${fmtInt(r.byAnyone)} confirmados</span>
      ${people ? `<span class="ic-small ic-muted">${people}</span>` : ''}
    </div>`;
}

// ───────────── by day ─────────────

function byDay(st: State): string {
  const t = st.t;
  const days = planDays(t);
  const weeks = [...new Set(days.map((d) => weekOf(t, d)))].sort((a, b) => a - b);
  const w = weekOf(t, st.day);
  const picker = `
    <div class="c-chips" aria-label="Semana">${weeks.map((x) => `<button class="c-chip${x === w ? ' is-active' : ''}" data-week="${x}">Semana ${x}</button>`).join('')}</div>
    <div class="c-chips" aria-label="Día">${days.filter((d) => weekOf(t, d) === w).map((d) => `<button class="c-chip${d === st.day ? ' is-active' : ''}" data-day="${d}">${esc(dayInWeek(d))}${d === t.today ? ' · hoy' : ''}</button>`).join('')}</div>`;
  const slots = t.plan.slots.filter((s) => s.day === st.day && s.units.length);
  const byRole = new Map<string, TrackedVisit[]>();
  for (const v of t.visits) if (v.slot.day === st.day) (byRole.get(v.slot.role) ?? byRole.set(v.slot.role, []).get(v.slot.role)!).push(v);
  const future = st.day > t.today;
  const cards = t.roles.filter((r) => byRole.has(r.role_key)).map((r) => {
    const vs = byRole.get(r.role_key)!.sort((a, b) => a.unit.walkRank - b.unit.walkRank);
    const can = judged(vs);
    const c = counts(can);
    return `
      <section class="c-card ic-card">
        <div class="c-between"><h2 class="ic-subhead ic-mt0">${esc(r.label)}</h2><span class="c-num ic-nowrap ic-small"><b>${fmtInt(c.done + c.late + c.other)}</b> de ${fmtInt(can.length)} hechas</span></div>
        <ul class="ic-daylist">${vs.map((v) => `
          <li><span class="ic-daylist-key"><b class="ic-nowrap">${esc(v.unit.unitKey)}</b><span class="ic-muted ic-small c-num ic-nowrap">${fmtInt(v.result.byAnyone)} de ${fmtInt(v.result.skus)} SKUs confirmados${v.slot.extra ? ' · bloque extra' : ''}</span></span>${future && v.result.status === 'pending' ? '<span class="ic-muted ic-small">programada</span>' : statusTag(t, v)}</li>`).join('')}</ul>
      </section>`;
  }).join('');
  return `${picker}
    <p class="c-help">${esc(dayName(st.day, t.plan))}${!t.dataThrough || t.dataThrough < st.day ? ' · las confirmaciones de este día todavía no llegan.' : ''}</p>
    ${slots.length ? cards : '<div class="c-empty">Nadie tiene ubicaciones este día.</div>'}`;
}

// ───────────── pendientes ─────────────

function pendientes(st: State): string {
  const t = st.t;
  const due = judged(t.visits).filter((v) => !v.slot.extra && v.slot.day <= t.today);
  const owners = t.roles.map((r) => {
    const vs = due.filter((v) => v.slot.role === r.role_key);
    const overdue = vs.filter((v) => v.result.status === 'overdue');
    const pending = vs.filter((v) => v.result.status === 'pending');
    const upcoming = t.visits.filter((v) => !v.slot.extra && v.slot.role === r.role_key && v.slot.day > t.today).length;
    if (!vs.length && !upcoming) return '';
    const keys = (xs: TrackedVisit[]) => xs.map((v) => `<span class="ic-unit">${esc(v.unit.unitKey)}</span>`).join('');
    return `
      <section class="c-card ic-card">
        <h2 class="ic-subhead ic-mt0">${esc(r.label)}</h2>
        <div class="ic-kv"><dt>Tarde, sin confirmar</dt><dd class="c-num">${fmtInt(overdue.length)}</dd><dt>Pendientes hasta hoy</dt><dd class="c-num">${fmtInt(pending.length)}</dd><dt>Programadas más adelante</dt><dd class="c-num">${fmtInt(upcoming)}</dd></div>
        ${overdue.length ? `<span class="c-label">Tarde</span><div class="ic-units">${keys(overdue)}</div>` : ''}
        ${pending.some((v) => !v.result.awaitingData) ? `<span class="c-label">Pendientes</span><div class="ic-units">${keys(pending.filter((v) => !v.result.awaitingData))}</div>` : ''}
        ${pending.some((v) => v.result.awaitingData) ? `<span class="c-label">Esperando datos (días que todavía no llegan)</span><div class="ic-units">${keys(pending.filter((v) => v.result.awaitingData))}</div>` : ''}
      </section>`;
  }).join('');

  const nameOf = new Map(t.units.flatMap((u) => u.skus.filter((k) => k.sku).map((k) => [k.sku!, k.name] as const)));
  const never = groups(t).map((g) => {
    const locs = g.units.filter((u) => t.never.has(u.key));
    if (!locs.length) return '';
    const n = locs.reduce((s, u) => s + t.never.get(u.key)!.length, 0);
    return `
      <details class="ic-exc">
        <summary><span>${esc(/^[A-ZÑ0-9]{1,3}$/i.test(g.name) ? `Pasillo ${g.name}` : g.name)}</span><span class="c-tag c-tag--on-white c-num">${fmtInt(n)}</span></summary>
        ${locs.map((u) => {
          const left = t.never.get(u.key)!;
          return `<div class="ic-never"><div class="c-between"><b>${esc(u.key)}</b><span class="ic-small c-num ic-nowrap">${fmtInt(left.length)} de ${fmtInt(u.skus.length)}</span></div>
            <span class="ic-small ic-muted">${left.slice(0, 40).map((s) => esc(nameOf.get(s) ?? s)).join(' · ')}${left.length > 40 ? ` · y ${fmtInt(left.length - 40)} más` : ''}</span></div>`;
        }).join('')}
      </details>`;
  }).join('');
  const total = [...t.never.values()].reduce((s, x) => s + x.length, 0);
  return `
    <h2 class="ic-subhead">Ubicaciones pendientes por responsable</h2>
    ${owners || '<div class="c-empty">Nada pendiente.</div>'}
    <section class="c-card ic-card">
      <h2 class="ic-subhead ic-mt0">SKUs sin confirmar en este ciclo <span class="ic-muted">${fmtInt(total)}, por ubicación</span></h2>
      <p class="c-help">Para el coordinador: SKUs del sorting actual que nadie ha confirmado desde el inicio del ciclo.</p>
      ${never}
    </section>`;
}
