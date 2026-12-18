// Hub › Lista de prioridad (app spec section 3): the admin picks tiers, days, suppliers, SKUs and racks;
// the weekly list forms live as SKUs and racks. Anyone can look; saving asks for the admin PIN.
// The left side (selection) is redrawn only when its structure changes, so typing keeps its focus.
import type { PriorityList, PriorityPick, PriorityRule } from '../generator';
import { normalizeName } from '../generator/match';
import { loadGeneratorInput } from '../lib/plan/inputs';
import { copyPriorities, savePriorities } from '../lib/plan/store';
import { daysText, evaluate, priorityBase, ruleText, search, signature, whenText, type PriorityBase } from '../lib/priority/view';
import { weekdayOf } from '../lib/dayLabel';
import { supabase } from '../lib/supabase';
import type { HubRef } from '../router';
import { errorBox, esc, fmtInt, header, loadBar, pinDialog, toast } from '../ui';
import { ADMIN_TITLE, mountHubSwitch } from './hubSwitch';
import { priorityAlert } from './priorityParts';

const PAGE = 200;

interface State {
  hub: HubRef;
  base: PriorityBase;
  rules: PriorityRule[];
  picks: PriorityPick[];
  saved: string;
  list: PriorityList;
  open: number | null; // rule being edited
  tab: 'skus' | 'racks';
  shown: number;
  supplierFilter: string;
}

const plural = (n: number, one: string, many: string) => `${fmtInt(n)} ${n === 1 ? one : many}`;

export async function renderPrioridades(root: HTMLElement, hub: HubRef, admin = false): Promise<void> {
  root.innerHTML = `
    <main class="c-page c-page--wide">
      ${header({ title: 'Lista de prioridad', sub: admin ? undefined : hub.display_name, back: admin ? ADMIN_TITLE : hub.display_name })}
      ${admin ? '<div data-switch></div>' : ''}
      <div id="prio"><div class="c-skeleton" style="height:420px"></div></div>
    </main>`;
  const box = root.querySelector<HTMLElement>('#prio')!;
  let unsaved = () => false;
  if (admin) mountHubSwitch(root.querySelector<HTMLElement>('[data-switch]')!, 'prioridades', hub, () => unsaved());
  try {
    const loaded = await loadGeneratorInput(hub.hub_slug);
    if (!box.isConnected) return;
    const base = priorityBase(loaded.input);
    const { rules, picks } = loaded.input.priority!;
    const st: State = { hub, base, rules: structuredClone(rules), picks: structuredClone(picks), saved: signature(rules, picks), list: evaluate(base, rules, picks), open: null, tab: 'skus', shown: PAGE, supplierFilter: '' };
    box.innerHTML = `
      <div class="ic-prio">
        <section class="ic-prio-side" id="prio-sel" aria-label="Selección"></section>
        <section class="ic-prio-main" id="prio-out" aria-label="Lista" aria-live="polite"></section>
      </div>`;
    unsaved = () => dirty(st);
    wire(box, st);
    paintSelection(box, st);
    paintResult(box, st);
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar la lista', (e as Error).message);
  }
}

/** Recalculates and redraws the list. Nothing is read again. */
function update(box: HTMLElement, st: State): void {
  st.list = evaluate(st.base, st.rules, st.picks);
  paintResult(box, st);
  paintCounts(box, st);
}

const dirty = (st: State) => signature(st.rules, st.picks) !== st.saved;

// ───────────── selection ─────────────

function paintSelection(box: HTMLElement, st: State): void {
  box.querySelector<HTMLElement>('#prio-sel')!.innerHTML = `
    <div>
      <h2 class="c-h2">Qué se confirma cada semana</h2>
      <p class="c-help">Un producto entra si cumple todos los filtros de alguna regla.</p>
    </div>
    <div class="ic-rules">${st.rules.map((r, i) => ruleCard(st, r, i)).join('') || '<p class="c-help">Sin reglas todavía.</p>'}</div>
    <button class="c-btn c-btn--outline c-btn--block" data-act="add-rule">Agregar regla</button>
    <div class="c-card ic-card ic-hand">
      <h3 class="ic-subhead ic-mt0">Elegidos a mano</h3>
      <label class="c-field"><span class="c-label">Buscar producto, SKU o estante</span>
        <input class="c-input c-input--sm" type="search" data-search autocomplete="off" placeholder="Por ejemplo: tortilla o G-10"></label>
      <div data-hits></div>
      ${pickGroup(st, 'include', 'Siempre entran')}
      ${pickGroup(st, 'exclude', 'Excluidos')}
    </div>
    <div class="ic-prio-save" id="prio-save"></div>`;
  paintCounts(box, st);
}

/** The parts of the selection that follow the numbers: how many SKUs each rule brings, and the buttons. */
function paintCounts(box: HTMLElement, st: State): void {
  const n = new Map<number, Set<string>>();
  for (const s of st.list.skus) for (const i of s.rules) (n.get(i) ?? n.set(i, new Set()).get(i)!).add(s.sku);
  box.querySelectorAll<HTMLElement>('[data-count]').forEach((el) => {
    el.textContent = plural(n.get(Number(el.dataset.count))?.size ?? 0, 'SKU', 'SKUs');
  });
  box.querySelectorAll<HTMLElement>('[data-rule-text]').forEach((el) => {
    el.textContent = ruleText(st.rules[Number(el.dataset.ruleText)]!);
  });
  const d = dirty(st);
  box.querySelector<HTMLElement>('#prio-save')!.innerHTML = `
    <button class="c-btn c-btn--teal c-btn--block" data-act="save" ${d ? '' : 'disabled'}>Guardar lista</button>
    <button class="c-btn c-btn--outline c-btn--block" data-act="copy" ${d ? 'disabled' : ''}>Copiar a otros hubs</button>
    <p class="c-help">${d ? 'Hay cambios sin guardar.' : 'Guardada.'} Se usa en el siguiente borrador; el plan activo no cambia.</p>`;
}

function ruleCard(st: State, r: PriorityRule, i: number): string {
  const open = st.open === i;
  return `
    <article class="c-card ic-rule${open ? ' is-open' : ''}">
      <div class="ic-rule-top">
        <div class="ic-rule-text"><b data-rule-text="${i}">${esc(ruleText(r))}</b><span class="ic-muted ic-small c-num" data-count="${i}"></span></div>
        <button class="c-btn c-btn--ghost c-btn--sm" data-act="${open ? 'close-rule' : 'open-rule'}" data-i="${i}" aria-expanded="${open}">${open ? 'Listo' : 'Editar'}</button>
      </div>
      ${open ? ruleEditor(st, r, i) : `<span class="c-tag c-tag--neutral ic-self">Nivel ${r.level} · ${r.level === 1 ? 'siempre' : 'si cabe'}</span>`}
    </article>`;
}

function ruleEditor(st: State, r: PriorityRule, i: number): string {
  return `
    <div class="c-field"><span class="c-label">Nivel</span>
      <div class="c-seg ic-seg-full" role="group" aria-label="Nivel">
        ${([1, 2] as const).map((l) => `<button data-act="level" data-i="${i}" data-level="${l}" class="${r.level === l ? 'is-active' : ''}" aria-pressed="${r.level === l}">${l === 1 ? '1 · siempre' : '2 · si cabe'}</button>`).join('')}
      </div></div>
    <div class="c-field"><span class="c-label">Tiers</span>
      <div class="ic-chipset">${st.base.tiers.map((t) => chip(t, r.tiers.includes(t), `data-act="tier" data-i="${i}" data-v="${esc(t)}"`)).join('')}</div></div>
    <label class="c-field"><span class="c-label">Vida mínima para el cliente, hasta (días)</span>
      <input class="c-input c-input--sm" type="number" min="0" max="3650" inputmode="numeric" data-days="${i}" value="${r.maxDays ?? ''}" placeholder="Cualquiera"></label>
    <div class="c-field"><span class="c-label">Proveedores</span>
      <input class="c-input c-input--sm" type="search" data-supplier-filter="${i}" autocomplete="off" aria-label="Buscar proveedor" placeholder="Buscar proveedor" value="${esc(st.supplierFilter)}">
      <div class="ic-chipset ic-suppliers" data-suppliers="${i}">${supplierChips(st, r, i)}</div></div>
    <button class="c-btn c-btn--outline c-btn--sm ic-self" data-act="del-rule" data-i="${i}">Quitar regla</button>`;
}

const chip = (label: string, on: boolean, attrs: string, meta = '') =>
  `<button class="c-chip ic-chip${on ? ' is-active' : ''}" aria-pressed="${on}" ${attrs}>${esc(label)}${meta}</button>`;

function supplierChips(st: State, r: PriorityRule, i: number): string {
  const chosen = new Set(r.suppliers.map(normalizeName));
  const q = normalizeName(st.supplierFilter);
  const known = new Set(st.base.suppliers.map((s) => normalizeName(s.name)));
  // Suppliers of the rule that this hub has no products from stay visible, so they can be removed.
  const absent = r.suppliers.filter((s) => !known.has(normalizeName(s))).map((name) => ({ name, skus: 0 }));
  const rows = [...st.base.suppliers.filter((s) => chosen.has(normalizeName(s.name))), ...absent,
    ...(q ? st.base.suppliers.filter((s) => !chosen.has(normalizeName(s.name)) && normalizeName(s.name).includes(q)).slice(0, 20) : [])];
  const help = q ? '' : `<span class="c-help">Escribe para agregar (${fmtInt(st.base.suppliers.length)} proveedores).</span>`;
  return rows.map((s) => chip(s.name, chosen.has(normalizeName(s.name)), `data-act="supplier" data-i="${i}" data-v="${esc(s.name)}"`, ` <span class="ic-small c-num">${fmtInt(s.skus)}</span>`)).join('') + help;
}

function pickGroup(st: State, mode: PriorityPick['mode'], label: string): string {
  const list = st.picks.filter((p) => p.mode === mode);
  if (!list.length) return '';
  const names = new Map(st.base.products.map((p) => [p.sku, p.name]));
  return `
    <div class="c-field"><span class="c-label">${esc(label)}</span>
      <ul class="ic-picks">${list.map((p) => `
        <li><span class="ic-pick-name">${p.kind === 'rack' ? `Estante ${esc(p.key)}` : esc(names.get(p.key) ?? p.key)}${p.kind === 'sku' ? `<span class="ic-when">${esc(p.key)}</span>` : !st.base.racks.includes(p.key) ? '<span class="ic-when">ya no está en el sorting</span>' : ''}</span>
          <button class="c-btn c-btn--ghost c-btn--sm" data-act="unpick" data-kind="${p.kind}" data-key="${esc(p.key)}">Quitar</button></li>`).join('')}</ul></div>`;
}

function hitsHtml(st: State, text: string): string {
  const hits = search(st.base, text);
  if (normalizeName(text).length < 2) return '';
  if (!hits.length) return '<p class="c-help">Sin resultados en este hub. FyV no entra en la lista.</p>';
  return `<ul class="ic-picks">${hits.map((h) => {
    const now = st.picks.find((p) => p.kind === h.kind && p.key === h.key);
    const btn = (mode: PriorityPick['mode'], label: string) => `<button class="c-btn c-btn--${now?.mode === mode ? 'soft' : 'outline'} c-btn--sm" data-act="pick" data-kind="${h.kind}" data-key="${esc(h.key)}" data-mode="${mode}" aria-pressed="${now?.mode === mode}">${label}</button>`;
    return `<li><span class="ic-pick-name">${esc(h.label)}${h.kind === 'sku' ? `<span class="ic-when">${esc(h.key)}</span>` : ''}</span><span class="c-row">${btn('include', 'Agregar')}${btn('exclude', 'Excluir')}</span></li>`;
  }).join('')}</ul>`;
}

// ───────────── the list ─────────────

function paintResult(box: HTMLElement, st: State): void {
  const { list } = st;
  const distinct = (xs: { sku: string }[]) => new Set(xs.map((s) => s.sku)).size;
  const racksIn = list.racks.filter((r) => r.status === 'in');
  box.querySelector<HTMLElement>('#prio-out')!.innerHTML = `
    <div class="c-card ic-card">
      <div class="ic-prio-days">${list.days.map((d) => `
        <div class="ic-role"><div class="c-between"><b>${esc(weekdayOf(d.dow))}</b><span class="c-num ic-nowrap">${fmtInt(Math.round(d.used))} / ${fmtInt(d.capacity)} lugares</span></div>${loadBar(d.used, d.capacity * 1.05)}</div>`).join('')
        || '<p class="c-help">El auxiliar de inventarios no tiene capacidad en los días de prioridad. Cámbialo en Configuración.</p>'}</div>
      <div class="ic-prio-levels c-num">${list.levels.map((l) => `<span><b>${fmtInt(l.covered)} de ${fmtInt(l.total)}</b> SKUs de nivel ${l.level}</span>`).join('')}<span><b>${fmtInt(racksIn.length)}</b> estantes completos</span></div>
      <p class="c-help">Cuentan los SKUs con stock en estantes a temperatura ambiente. Lo que no entra cada semana se confirma una vez por ciclo.</p>
    </div>
    ${priorityAlert(list.alert)}
    <div class="c-seg ic-seg-full" role="tablist">
      <button role="tab" data-act="tab" data-tab="skus" aria-selected="${st.tab === 'skus'}" class="${st.tab === 'skus' ? 'is-active' : ''}">SKUs (${fmtInt(distinct(list.skus))})</button>
      <button role="tab" data-act="tab" data-tab="racks" aria-selected="${st.tab === 'racks'}" class="${st.tab === 'racks' ? 'is-active' : ''}">Estantes (${fmtInt(list.racks.length)})</button>
    </div>
    ${st.tab === 'skus' ? skusTable(st) : racksTable(st)}`;
}

const more = (st: State, total: number) => (total > st.shown ? `<button class="c-btn c-btn--outline" data-act="more">Ver más (${fmtInt(st.shown)} de ${fmtInt(total)})</button>` : '');

function skusTable(st: State): string {
  const rows = st.list.skus;
  if (!rows.length) return '<div class="c-empty">Ningún producto entra con esta selección.</div>';
  const when = whenText(st.base, st.list);
  const stock = st.base.input.stock;
  const totals = [['rack', 'en estantes'], ['cold_room', 'con frescos'], ['freezer', 'en congeladores'], ['none', 'sin estante']] as const;
  return `
    <p class="c-help c-num">${totals.map(([p, l]) => [new Set(rows.filter((s) => s.place === p).map((s) => s.sku)).size, l] as const).filter(([n]) => n > 0).map(([n, l]) => `${fmtInt(n)} ${l}`).join(' · ')}</p>
    <div class="c-table-wrap"><table class="c-table ic-prio-table">
      <thead><tr><th>Producto</th><th>Cuándo</th><th class="c-num">Nivel</th><th>Tier</th><th class="c-num">Días mín.</th><th>Estante</th><th class="c-num">Stock</th><th></th></tr></thead>
      <tbody>${rows.slice(0, st.shown).map((s) => {
        const q = stock[s.sku];
        const by = [...(s.byHand ? ['a mano'] : []), ...s.rules.map((i) => ruleText(st.rules[i]!))];
        return `<tr>
          <td class="ic-prod">${esc(s.name)}<span class="ic-when">${esc(s.sku)}${s.supplier ? ` · ${esc(s.supplier)}` : ''}</span><span class="ic-when">Entró por: ${esc(by.join(' / '))}</span></td>
          <td class="ic-when-col">${esc(when(s))}</td><td class="c-num">${s.level}</td><td class="ic-nowrap">${esc(s.tiers.join(', ') || '—')}</td><td class="c-num">${s.minDays ?? '—'}</td>
          <td class="ic-nowrap">${esc(s.unitKey ?? '—')}</td><td class="c-num ic-nowrap">${q === undefined ? '<span class="ic-muted">sin dato</span>' : q.toLocaleString('es-MX', { maximumFractionDigits: 1 })}</td>
          <td><button class="c-btn c-btn--ghost c-btn--sm" data-act="pick" data-kind="sku" data-key="${esc(s.sku)}" data-mode="exclude" aria-label="${esc(`Excluir ${s.name}`)}">Excluir</button></td></tr>`;
      }).join('')}</tbody>
    </table></div>${more(st, rows.length)}`;
}

function racksTable(st: State): string {
  const rows = st.list.racks;
  if (!rows.length) return '<div class="c-empty">Ningún estante tiene productos de la lista.</div>';
  return `
    <p class="c-help">En orden de peso: productos con prioridad al cuadrado entre productos con stock. Cada estante se confirma completo.</p>
    <div class="c-table-wrap"><table class="c-table ic-prio-table">
      <thead><tr><th>Estante</th><th>Día</th><th class="c-num">Con prioridad</th><th class="c-num">Con stock</th><th class="c-num">Peso</th><th></th></tr></thead>
      <tbody>${rows.slice(0, st.shown).map((r) => `
        <tr><td class="ic-nowrap"><b>${esc(r.key)}</b>${r.byHand ? ' <span class="c-tag c-tag--on-white">a mano</span>' : ''}</td>
          <td class="ic-nowrap">${r.status === 'in' ? esc(daysText(r.days.map((d) => d.dow))) : `<span class="ic-muted">${r.status === 'excluded' ? 'excluido' : 'una vez por ciclo'}</span>`}</td>
          <td class="c-num ic-nowrap">${fmtInt(r.level1 + r.level2)}<span class="ic-when">${r.level1} de nivel 1</span></td><td class="c-num">${fmtInt(Math.round(r.load))}</td><td class="c-num">${r.weight.toFixed(1)}</td>
          <td><button class="c-btn c-btn--ghost c-btn--sm" data-act="${r.status === 'excluded' ? 'unpick' : 'pick'}" data-kind="rack" data-key="${esc(r.key)}" data-mode="exclude" aria-label="${esc(`${r.status === 'excluded' ? 'Volver a incluir' : 'Excluir'} el estante ${r.key}`)}">${r.status === 'excluded' ? 'Incluir' : 'Excluir'}</button></td></tr>`).join('')}</tbody>
    </table></div>${more(st, rows.length)}`;
}

// ───────────── actions ─────────────

function wire(box: HTMLElement, st: State): void {
  const toggle = (xs: string[], v: string, same: (a: string) => boolean) => (xs.some(same) ? xs.filter((x) => !same(x)) : [...xs, v]);
  const structure = () => {
    const at = { ...(document.activeElement as HTMLElement | null)?.dataset };
    paintSelection(box, st);
    if (at.act) [...box.querySelectorAll<HTMLElement>(`#prio-sel [data-act="${at.act}"]`)].find((x) => x.dataset.i === at.i && x.dataset.v === at.v && x.dataset.level === at.level && x.dataset.key === at.key)?.focus({ preventScroll: true });
    update(box, st);
  };

  box.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('[data-act]');
    if (!b) return;
    const i = Number(b.dataset.i);
    const r = st.rules[i];
    switch (b.dataset.act) {
      case 'add-rule':
        st.rules.push({ level: 1, tiers: [], maxDays: null, suppliers: [] });
        st.open = st.rules.length - 1;
        st.supplierFilter = '';
        return structure();
      case 'del-rule':
        st.rules.splice(i, 1);
        st.open = null;
        return structure();
      case 'open-rule':
      case 'close-rule':
        st.open = b.dataset.act === 'open-rule' ? i : null;
        st.supplierFilter = '';
        return paintSelection(box, st);
      case 'level':
        r!.level = Number(b.dataset.level) as 1 | 2;
        return structure();
      case 'tier':
        r!.tiers = toggle(r!.tiers, b.dataset.v!, (x) => x === b.dataset.v);
        return structure();
      case 'supplier':
        r!.suppliers = toggle(r!.suppliers, b.dataset.v!, (x) => normalizeName(x) === normalizeName(b.dataset.v));
        box.querySelector<HTMLElement>(`[data-suppliers="${i}"]`)!.innerHTML = supplierChips(st, r!, i);
        return update(box, st);
      case 'pick':
      case 'unpick': {
        const { kind, key, mode } = b.dataset as { kind: PriorityPick['kind']; key: string; mode: PriorityPick['mode'] };
        const was = st.picks.find((p) => p.kind === kind && p.key === key);
        st.picks = st.picks.filter((p) => p !== was);
        if (b.dataset.act === 'pick' && was?.mode !== mode) st.picks.push({ kind, key, mode });
        const text = box.querySelector<HTMLInputElement>('[data-search]')!.value;
        structure();
        const input = box.querySelector<HTMLInputElement>('[data-search]')!;
        input.value = text;
        box.querySelector('[data-hits]')!.innerHTML = hitsHtml(st, text);
        return;
      }
      case 'tab':
        st.tab = b.dataset.tab as State['tab'];
        st.shown = PAGE;
        return paintResult(box, st);
      case 'more':
        st.shown += PAGE;
        return paintResult(box, st);
      case 'save': return void onSave(box, st);
      case 'copy': return void onCopy(st);
    }
  });

  box.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if ('search' in t.dataset) box.querySelector('[data-hits]')!.innerHTML = hitsHtml(st, t.value);
    if (t.dataset.days !== undefined) {
      const n = Number(t.value);
      st.rules[Number(t.dataset.days)]!.maxDays = t.value.trim() === '' || !Number.isInteger(n) || n < 0 || n > 3650 ? null : n;
      update(box, st);
    }
    if (t.dataset.supplierFilter !== undefined) {
      const i = Number(t.dataset.supplierFilter);
      st.supplierFilter = t.value;
      box.querySelector<HTMLElement>(`[data-suppliers="${i}"]`)!.innerHTML = supplierChips(st, st.rules[i]!, i);
    }
  });
}

async function onSave(box: HTMLElement, st: State): Promise<void> {
  const done = await pinDialog({
    title: 'Guardar lista de prioridad',
    text: `Se usa en el siguiente borrador de ${st.hub.display_name}. Los planes guardados no cambian.`,
    confirm: 'Guardar',
    run: async (pin) => {
      await savePriorities(pin, st.hub.hub_slug, st.rules, st.picks);
    },
  });
  if (!done) return;
  st.saved = signature(st.rules, st.picks);
  paintCounts(box, st);
  toast('Lista guardada');
}

async function onCopy(st: State): Promise<void> {
  const { data, error } = await supabase.from('ic_hub_config').select('hub_slug, display_name').eq('in_plan', true).eq('active', true).order('sort_order');
  if (error) return toast('No se pudieron leer los hubs');
  const hubs = (data as HubRef[]).filter((h) => h.hub_slug !== st.hub.hub_slug);
  const done = await pinDialog({
    title: 'Copiar a otros hubs',
    text: 'Reemplaza las reglas y los SKUs elegidos a mano de los hubs que marques. Los estantes no se copian: cada hub conserva los suyos.',
    confirm: 'Copiar',
    fieldsHtml: `<fieldset class="ic-checks"><legend class="c-label">Hubs</legend>${hubs.map((h) => `<label><input type="checkbox" name="to" value="${esc(h.hub_slug)}"> ${esc(h.display_name)}</label>`).join('')}</fieldset>`,
    run: async (pin, modal) => {
      const to = [...modal.querySelectorAll<HTMLInputElement>('input[name="to"]:checked')].map((x) => x.value);
      if (!to.length) throw new Error('Elige al menos un hub.');
      await copyPriorities(pin, st.hub.hub_slug, to);
    },
  });
  if (done) toast('Reglas copiadas');
}
