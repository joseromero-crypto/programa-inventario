// Hub › Seguimiento (spec 7.4): the plan's locations matched to confirmations.
// Done or not, that's all it says (Jose, 2026-12-21): whoever did it counts, and doing it after its day
// only adds an asterisk. Late and other-role are Desempeño's. One view, by shelf: every location of the hub grouped by
// aisle, or one person's with their totals. Who did their task, by day, is Cumplimiento's (2026-12-22).
// v1 is a list. A floor map would reuse groups() (aisle → locations, walking order) as its data.
import { syncServerNow } from '../lib/sources/clock';
import { fetchHubConfig, type RoleRow } from '../lib/plan/inputs';
import { dayName, dayShort, dayTimeName, momentName } from '../lib/dayLabel';
import { isSheetPlan } from '../lib/plan/model';
import { doneAfter, groups, fetchTrackedPlan, loadTracking, outcomeOf, roleLoad, type TrackedUnit, type TrackedVisit, type Tracking } from '../lib/seguimiento/data';
import { workdaysBetween } from '../lib/time';
import type { HubRef } from '../router';
import { errorBox, esc, fmtInt, fmtPct, header } from '../ui';

interface State {
  hub: HubRef;
  t: Tracking;
  open: Set<string>; // aisles opened in the shelf view
  filter: 'all' | 'missed';
  role: string | null; // the person chosen in the shelf view; null = everyone
}

export async function renderSeguimiento(root: HTMLElement, hub: HubRef): Promise<void> {
  root.innerHTML = `
    <main class="c-page">
      ${header({ title: 'Seguimiento', sub: hub.display_name, back: 'Coordinador' })}
      <div class="ic-stack" id="seg">
        <p class="c-help" id="seg-msg">Leyendo el plan, el sorting y las confirmaciones…</p>
        <div class="c-skeleton" style="height:120px"></div><div class="c-skeleton" style="height:360px"></div>
      </div>
    </main>`;
  const box = root.querySelector<HTMLElement>('#seg')!;
  try {
    const [today, { roles }, plan] = await Promise.all([syncServerNow(), fetchHubConfig(hub.hub_slug), fetchTrackedPlan(hub.hub_slug)]);
    if (!plan) {
      if (box.isConnected) box.innerHTML = `<div class="c-empty">${esc(hub.display_name)} no tiene un plan activo. Se genera y se activa en Plan.</div>`;
      return;
    }
    const t = await loadTracking(hub.hub_slug, plan, roles, today);
    if (!box.isConnected) return;
    paint(box, { hub, t, open: new Set(), filter: 'all', role: null });
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar el seguimiento', (e as Error).message);
  }
}

const roleLabel = (roles: RoleRow[], k: string) => roles.find((r) => r.role_key === k)?.label ?? (k === 'extra' ? 'Coordinador' : k);

function whoLabel(t: Tracking, i: number): string {
  const w = t.who[i];
  if (!w) return '—';
  if (w.role === 'extra') return w.name ? `${w.name} (coordinador)` : 'Coordinador';
  return roleLabel(t.roles, w.role);
}

// ───────────── status ─────────────

function statusTag(t: Tracking, v: TrackedVisit): string {
  switch (outcomeOf(v, t)) {
    case 'done': return `<span class="c-tag ic-st">Hecho${doneAfter(v) ? '*' : ''}</span>`;
    case 'missed': return '<span class="c-tag c-tag--ink ic-st">No hecho</span>';
    case 'gone': return '<span class="c-tag ic-tag-line ic-st">No está en el sorting</span>';
    case 'todo': return `<span class="c-tag ic-tag-line ic-st">${v.slot.day > t.today ? 'Programado' : v.slot.day === t.today ? 'Hoy' : 'Sin datos aún'}</span>`;
  }
}

/** Light green, light red, or nothing while it's still to come. */
const tint = (t: Tracking, v: TrackedVisit) => ({ done: ' is-done', missed: ' is-missed', todo: '', gone: '' })[outcomeOf(v, t)];

function counts(t: Tracking, vs: TrackedVisit[]) {
  const c = { done: 0, missed: 0, todo: 0, gone: 0 };
  for (const v of vs) c[outcomeOf(v, t)]++;
  return c;
}

/** What the asterisk means, only when there is one on screen. */
const lateNote = (vs: TrackedVisit[]) => (vs.some(doneAfter) ? '<p class="c-help">* Se hizo después de su día.</p>' : '');

const aisleName = (g: string) => (/^[A-ZÑ0-9]{1,3}$/i.test(g) ? `Pasillo ${g}` : g);
const shelves = (n: number) => `${fmtInt(n)} ${n === 1 ? 'estante' : 'estantes'}`;

// ───────────── page ─────────────

function paint(box: HTMLElement, st: State): void {
  const t = st.t;
  box.innerHTML = `
    ${freshness(t)}
    ${summary(t)}
    <div class="ic-seg-body">${byShelf(st)}</div>`;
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
  box.querySelectorAll<HTMLButtonElement>('[data-role]').forEach((b) => b.addEventListener('click', () => {
    st.role = b.dataset.role || null;
    paint(box, st);
    box.querySelector<HTMLElement>(`[data-role="${CSS.escape(b.dataset.role!)}"]`)?.focus({ preventScroll: true });
  }));
}

function freshness(t: Tracking): string {
  const last = t.lastEventTs ? momentName(new Date(t.lastEventTs), t.plan) : 'ninguna';
  const stale = t.dataThrough ? workdaysBetween(t.dataThrough, t.today) > 2 : true;
  return `<div class="c-between"><span class="c-help">${t.plan.status === 'draft' ? '<b>Plan en borrador, sin activar.</b> ' : ''}Última confirmación: ${esc(last)}</span>${stale ? '<span class="c-tag c-tag--ink">Desactualizado</span>' : ''}</div>`;
}

function summary(t: Tracking): string {
  const c = counts(t, t.visits.filter((v) => !v.slot.extra));
  const cov = t.coverage;
  const pct = cov.inSorting ? cov.confirmedInSorting / cov.inSorting : 0;
  return `
    <section class="c-highlight" aria-label="Avance del ciclo">
      <span class="c-label ic-on-teal">Productos confirmados en el ciclo</span>
      <b class="ic-cov c-num">${fmtPct(pct)}</b>
      <span class="ic-small c-num">${fmtInt(cov.confirmedInSorting)} de ${fmtInt(cov.inSorting)} productos del hub, por quien sea.</span>
      <span class="c-label ic-on-teal">Estantes programados</span>
      <div class="c-cells ic-sum-cells">
        <div class="c-cell"><span>Hechos</span><b class="c-num">${fmtInt(c.done)}</b></div>
        <div class="c-cell"><span>No hechos</span><b class="c-num">${fmtInt(c.missed)}</b></div>
        <div class="c-cell"><span>Por venir</span><b class="c-num">${fmtInt(c.todo)}</b></div>
      </div>
      <span class="ic-small">Hecho = al menos ${Math.round(Number(t.thresholds.done_ratio) * 100)}% de sus productos con stock. Confirmar en 0 no cuenta.${c.gone ? ` ${c.gone === 1 ? '1 no se cuenta porque no está' : `${fmtInt(c.gone)} no se cuentan porque no están`} en el sorting.` : ''}</span>
    </section>`;
}

// ───────────── by shelf ─────────────

const products = (n: number) => `${fmtInt(n)} ${n === 1 ? 'producto' : 'productos'}`;

/** Everyone, or one person. Each option carries what that person has in the cycle. */
function rolePicker(st: State): string {
  const t = st.t;
  const opt = (key: string, label: string, sub: string[]) => {
    const on = (st.role ?? '') === key;
    return `<button class="ic-opt${on ? ' is-active' : ''}" data-role="${esc(key)}" aria-pressed="${on}">${esc(label)}${sub.map((x) => `<span class="c-num">${esc(x)}</span>`).join('')}</button>`;
  };
  const people = t.roles.filter((r) => t.visits.some((v) => v.slot.role === r.role_key)).map((r) => {
    const l = roleLoad(t, r.role_key);
    return opt(r.role_key, r.label, [shelves(l.units), products(l.products)]);
  });
  return `<div class="c-field"><span class="c-label">Asignado a</span>
    <div class="ic-opts ic-people" role="group" aria-label="Asignado a">${opt('', 'Todos', [])}${people.join('')}</div></div>`;
}

/** One person's racks: their totals, then a card per aisle with a line per visit. */
function byPerson(st: State, role: string): string {
  const t = st.t;
  const load = roleLoad(t, role);
  const c = counts(t, load.visits);
  const cell = (label: string, n: number) => `<div class="c-cell c-cell--white"><span>${label}</span><b class="c-num">${fmtInt(n)}</b></div>`;
  const cards = groups(t).map((g) => {
    const mine = g.units.flatMap((u) => u.visits.filter((v) => v.slot.role === role));
    const vs = st.filter === 'all' ? mine : mine.filter((v) => outcomeOf(v, t) === 'missed');
    if (!vs.length) return '';
    const n = counts(t, mine);
    return `
      <section class="c-card ic-card">
        <div class="c-between"><h2 class="ic-subhead ic-mt0">${esc(aisleName(g.name))}</h2><span class="c-num ic-nowrap ic-small"><b>${fmtInt(n.done)}</b> de ${fmtInt(mine.length - n.gone)} hechos</span></div>
        <ul class="ic-daylist">${vs.map((v) => `
          <li><span class="ic-daylist-key"><b class="ic-nowrap">${esc(v.unit.unitKey)}</b><span class="ic-muted ic-small c-num">${esc(dayShort(v.slot.day, t.plan))} · ${fmtInt(Math.round(v.final.byAnyone))} de ${fmtInt(v.final.skus)} confirmados${v.slot.extra ? ' · bloque extra' : ''}</span></span>${statusTag(t, v)}</li>`).join('')}</ul>
      </section>`;
  }).join('');
  return `
    <section class="c-card ic-card" aria-label="Total asignado">
      <h2 class="ic-subhead ic-mt0">${esc(roleLabel(t.roles, role))}: ${shelves(load.units)}, ${products(load.products)}</h2>
      <div class="c-cells ic-sum-cells">${cell('Hechos', c.done)}${cell('No hechos', c.missed)}${cell('Por venir', c.todo)}</div>
      ${load.visits.length > load.units ? `<p class="c-help">Son ${fmtInt(load.visits.length)} visitas en el ciclo, porque algunos estantes le tocan más de una vez.</p>` : ''}
    </section>
    ${lateNote(load.visits)}${cards || '<div class="c-empty">No le falta ningún estante.</div>'}`;
}

function byShelf(st: State): string {
  const t = st.t;
  const filters = `<div class="ic-chipset" role="group" aria-label="Filtro">
    <button class="c-chip${st.filter === 'all' ? ' is-active' : ''}" data-filter="all" aria-pressed="${st.filter === 'all'}">Todos</button>
    <button class="c-chip${st.filter === 'missed' ? ' is-active' : ''}" data-filter="missed" aria-pressed="${st.filter === 'missed'}">Solo no hechos</button></div>`;
  if (st.role) return `${rolePicker(st)}${filters}${byPerson(st, st.role)}`;
  const missed = (u: TrackedUnit) => u.visits.some((v) => outcomeOf(v, t) === 'missed');
  const rows = groups(t).map((g) => {
    const units = st.filter === 'all' ? g.units : g.units.filter(missed);
    if (!units.length) return '';
    const c = counts(t, g.units.flatMap((u) => u.visits));
    const open = st.open.has(g.name);
    const meta = [
      shelves(g.units.length),
      g.units.every((u) => !u.inSorting) ? 'no está en el sorting' : c.done + c.missed ? `${fmtInt(c.done)} de ${fmtInt(c.done + c.missed)} hechos` : 'nada hasta hoy',
    ].join(' · ');
    return `<div class="ic-aisle${open ? ' is-open' : ''}">
      <button class="c-list-row" data-aisle="${esc(g.name)}" aria-expanded="${open}"><span class="c-list-row-title">${esc(aisleName(g.name))}</span><span class="c-list-row-meta c-num">${esc(meta)}</span><span class="ic-chev${open ? ' is-open' : ''}" aria-hidden="true">›</span></button>
      ${open ? `<div class="ic-shelves">${units.map((u) => shelfCard(t, u)).join('')}</div>` : ''}</div>`;
  }).join('');
  return `${rolePicker(st)}${filters}${lateNote(t.visits)}<div class="ic-aisles">${rows || '<div class="c-empty">No falta ningún estante.</div>'}</div>`;
}

/** One visit colors the whole card. With several, each visit has its own color. */
function shelfCard(t: Tracking, u: TrackedUnit): string {
  const n = u.skus.length;
  const one = u.visits.length === 1;
  const visits = u.visits.length
    ? u.visits.map((v) => visitLine(t, v, one ? '' : tint(t, v))).join('')
    : `<p class="ic-muted ic-small">${isSheetPlan(t.plan) ? 'No está en la hoja del hub: nadie lo tiene asignado en este ciclo.' : 'Nadie lo tiene asignado en este ciclo.'}</p>`;
  return `
    <article class="ic-shelf${one ? tint(t, u.visits[0]!) : ''}${u.visits.length > 1 ? ' is-multi' : ''}">
      <div class="c-between"><b class="ic-shelf-key">${esc(u.key)}</b><span class="ic-muted ic-small c-num ic-nowrap">${u.inSorting ? `${fmtInt(n)} ${n === 1 ? 'producto' : 'productos'}` : 'no está en el sorting'}</span></div>
      ${visits}
    </article>`;
}

function visitLine(t: Tracking, v: TrackedVisit, cls: string): string {
  const r = v.final;
  const people = r.people
    .map((p) => `${esc(whoLabel(t, p.who))}: ${fmtInt(p.skus)}, ${esc(dayTimeName(p.lastDay, p.lastTime, t.plan))}`).join('<br>');
  return `
    <div class="ic-visit${cls}">
      <div class="ic-visit-top"><span class="ic-visit-when">${esc(dayName(v.slot.day, t.plan))}</span>${statusTag(t, v)}</div>
      <span class="ic-small">${esc(roleLabel(t.roles, v.slot.role))}${v.slot.extra ? ' · bloque extra' : ''} · ${fmtInt(Math.round(r.byAnyone))} de ${fmtInt(r.skus)} confirmados, meta ${fmtInt(r.target)}${r.zeros ? ` · ${fmtInt(r.zeros)} en 0, no ${r.zeros === 1 ? 'cuenta' : 'cuentan'}` : ''}</span>
      ${people ? `<span class="ic-small ic-muted">${people}</span>` : ''}
    </div>`;
}
