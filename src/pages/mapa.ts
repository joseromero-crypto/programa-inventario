// Hub › Mapa: the hub's floor from above, or in 3D. A tap on an estante shows its front with what has stock, and who has it
// this cycle.
// The map only knows places and codes; products always come from the latest sorting. Editing happens on this tab until
// it is saved with a PIN, and each save is a new version.
import { parseLayout, type LayoutItem, type LayoutKind } from '../../supabase/functions/_shared/layout';
import { assignments, type Assignments } from '../lib/estructura/assigned';
import { buildStructure } from '../lib/estructura/tree';
import { contentOf, contentsOf, pendingPlaces, steps, weekState, type Contents, type WeekState } from '../lib/mapa/contents';
import { areaOf, drawMap, titleOf } from '../lib/mapa/draw';
import * as edit from '../lib/mapa/edit';
import { frontOf, stockOf, type FrontRow } from '../lib/mapa/front';
import type { Scene, View } from '../lib/mapa/scene';
import { fetchLayout, fetchLayoutVersions, type SavedLayout } from '../lib/mapa/store';
import { normalizeName } from '../generator';
import { loadGeneratorInput } from '../lib/plan/inputs';
import { saveLayout } from '../lib/plan/store';
import { evaluate, priorityBase } from '../lib/priority/view';
import { trackLoaded, type Tracking } from '../lib/seguimiento/data';
import { NoSortingError } from '../lib/sources/sorting';
import { formatDateTime, formatShortDay, localDate, now } from '../lib/time';
import type { HubRef } from '../router';
import { confirmDialog, errorBox, esc, fmtInt, header, pinDialog, toast } from '../ui';
import { planDetail, planLine, product, qtyText } from './estructura';

/** Who confirms a place: a code's carnes go with the cold room, not with its aisle. */
const planOf = (i: Pick<LayoutItem, 'c' | 't'>, a: Assignments) => (i.t === 'frio' ? a.coldRoom() : a.rack(i.c!));

type Paint = 'products' | 'priority' | 'week';
const PAINTS: [Paint, string][] = [['products', 'Productos'], ['priority', 'Prioridad'], ['week', 'Esta semana']];
const MODES: [edit.Mode, string][] = [['aisle', 'Pasillo'], ['piece', 'Una pieza'], ['building', 'Paredes y cuartos']];
const WEEK: Record<WeekState, string> = { done: 'Hecho', todo: 'Por hacer', missed: 'No hecho', none: 'Sin visita' };
const ADD: Record<'things' | 'building', [LayoutKind, string][]> = {
  things: [['rack', 'Estante'], ['freezer', 'Congelador'], ['x', 'Mueble']],
  building: [['room', 'Cuarto'], ['door', 'Puerta'], ['text', 'Texto']],
};

/** Unsaved changes, by hub. In memory: they survive going to another screen, not a reload. */
interface Draft { base: number; items: LayoutItem[]; past: LayoutItem[][] }
const drafts = new Map<string, Draft>();
window.addEventListener('beforeunload', (e) => {
  if ([...drafts.values()].some((d) => d.past.length > 0)) e.preventDefault();
});

const VIEWS: [View, string][] = [['all', 'Todo'], ['top', 'Desde arriba'], ['walk', 'Caminar']];
const STOCK = { in: 'Con stock', out: 'Sin stock', unknown: 'Sin dato' } as const;

interface Data { all: Contents; stockDate: string | null; a: Assignments | null; t: Tracking | null }

export async function renderMapa(root: HTMLElement, hub: HubRef): Promise<void> {
  root.innerHTML = `
    <main class="c-page c-page--wide">
      ${header({ title: 'Mapa', sub: hub.display_name, back: 'Coordinador' })}
      <div class="ic-stack" id="mapa"><div class="c-skeleton" style="height:480px"></div></div>
    </main>`;
  const box = root.querySelector<HTMLElement>('#mapa')!;
  try {
    const saved = await fetchLayout(hub.hub_slug);
    if (!box.isConnected) return;
    if (!saved) return void (box.innerHTML = `<div class="c-empty">${esc(hub.display_name)} todavía no tiene mapa.</div>`);
    mount(box, hub, saved);
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar el mapa', (e as Error).message);
  }
}

async function loadData(hub: HubRef): Promise<Data> {
  const loaded = await loadGeneratorInput(hub.hub_slug);
  const tracked = await trackLoaded(hub.hub_slug, loaded, localDate(now())).catch((e: Error) => {
    console.error('plan for the map failed', e);
    return null;
  });
  const base = priorityBase(loaded.input);
  const { rules, picks } = loaded.input.priority!;
  return {
    all: contentsOf(buildStructure(base.norm, evaluate(base, rules, picks), loaded.input.stock)),
    stockDate: loaded.stockDate,
    t: tracked?.t ?? null,
    a: tracked ? assignments(tracked.t, tracked.rows) : null,
  };
}

function mount(box: HTMLElement, hub: HubRef, first: SavedLayout): void {
  let saved = first;
  let data: Data | null = null;
  let note = 'Cargando los productos…';
  let paint: Paint = 'products';
  let mode: edit.Mode = 'aisle';
  let selected = new Set<string>();
  let zoom = 1;
  let editing = drafts.has(hub.hub_slug);
  /** Product marked on the open estante: 'level title|product id'. */
  let marked: string | null = null;
  let space = false;
  let scene: Scene | null = null;
  let sceneNo = 0;
  let failed = false;

  const draft = () => drafts.get(hub.hub_slug)!;
  const items = () => (editing ? draft().items : saved.layout.items);
  const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s)!;

  // ───────────── frame ─────────────
  const seg = (attr: string, label: string, list: readonly (readonly [string, string])[], on: string) =>
    `<div class="c-seg ic-map-seg" role="group" aria-label="${label}">${list.map(([id, name]) => `<button data-${attr}="${id}" class="${id === on ? 'is-active' : ''}" aria-pressed="${id === on}">${name}</button>`).join('')}</div>`;

  function frame(): void {
    sceneNo++;
    scene?.dispose();
    scene = null;
    if (editing) space = false;
    box.innerHTML = `
      <div class="ic-map-bar">
        ${editing ? seg('mode', 'Qué se mueve', MODES, mode) : space ? seg('view', 'Vista en 3D', VIEWS, '') : seg('paint', 'Color del mapa', PAINTS, paint)}
        <div class="c-row ic-actions">
          ${editing ? '<button class="c-btn c-btn--outline" data-undo>Deshacer</button><button class="c-btn c-btn--outline" data-cancel>Salir</button><button class="c-btn c-btn--ink" data-save>Guardar</button>' : `<button class="c-btn c-btn--outline" data-space>${space ? 'Ver en 2D' : 'Ver en 3D'}</button>${space ? '' : '<button class="c-btn c-btn--outline" data-edit>Editar mapa</button>'}`}
        </div>
      </div>
      ${editing ? '' : '<div class="ic-map-find"><input class="c-input" type="search" data-find autocomplete="off" aria-label="Buscar un producto o estante" placeholder="Buscar un producto o estante"><div class="ic-map-hits" data-hits hidden></div></div>'}
      <div data-legend></div>
      <div class="ic-map-cols">
        ${space ? `<div class="ic-map-3d" data-stage><p class="c-help" data-wait>Cargando el mapa en 3D…</p><div class="ic-map-pad" data-pad hidden aria-hidden="true"><i></i></div></div>` : `<div class="ic-map-frame">
          <div class="ic-map-wrap" data-wrap><svg class="ic-map${editing ? ' is-edit' : ''}" role="group" aria-label="Plano de ${esc(hub.display_name)} visto desde arriba"></svg></div>
          <div class="ic-map-zoom"><button class="c-btn c-btn--outline" data-zoom="0.77" aria-label="Alejar">−</button><button class="c-btn c-btn--outline" data-zoom="1.3" aria-label="Acercar">+</button><button class="c-btn c-btn--outline" data-zoom="0">Ver todo</button></div>
        </div>`}
        <aside class="ic-stack ic-map-side"><section data-panel aria-live="polite"></section><section data-extra></section></aside>
      </div>`;
    draw();
    side();
    extra();
    if (space) void open3d();
  }

  /** Loads the 3D code and photos the first time. It waits for the products. */
  async function open3d(): Promise<void> {
    const stage = $('[data-stage]');
    const wait = $('[data-wait]');
    const no = sceneNo;
    if (!data && !failed) return; // called again when they arrive
    try {
      const { createScene } = await import('../lib/mapa/scene');
      const made = await createScene(stage, {
        items: saved.layout.items,
        all: data?.all ?? new Map(),
        onPick: (id, product) => { selected = new Set([id]); marked = product; side(); },
        onWalk: (walking) => {
          const b = box.querySelector('[data-view=walk]');
          b?.classList.toggle('is-active', walking);
          b?.setAttribute('aria-pressed', String(walking));
          stage.querySelector<HTMLElement>('[data-pad]')!.hidden = !walking;
          $('[data-legend]').innerHTML = help3d(walking);
        },
        onError: toast,
      });
      if (no !== sceneNo || !stage.isConnected) return made.dispose();
      scene = made;
      wait.remove();
      const id = [...selected][0];
      if (id) scene.select(id, marked, true);
    } catch (e) {
      console.error(e);
      if (wait.isConnected) wait.textContent = 'No se pudo abrir el mapa en 3D. Revisa la conexión, o si este equipo permite gráficos 3D.';
    }
  }
  const help3d = (walking: boolean) => `<p class="c-help">${!walking ? 'Arrastra para girar y toca un estante. Las fotos se repiten para llenar el lugar: no son la cantidad.' : matchMedia('(pointer:coarse)').matches ? 'Camina con el control redondo y arrastra para mirar.' : 'Camina con las flechas o W A S D (Mayús para ir más rápido) y arrastra para mirar.'}</p>`;

  /** A phone starts closer, so the numbers can be read. */
  function draw(): void {
    if (space) return void ($('[data-legend]').innerHTML = help3d(false));
    const svg = $<SVGSVGElement>('svg');
    const a = areaOf(items());
    const wide = Math.max($('[data-wrap]').clientWidth, 720) * zoom;
    svg.setAttribute('viewBox', `${a.x} ${a.y} ${a.X - a.x} ${a.Y - a.y}`);
    svg.setAttribute('width', String(Math.round(wide)));
    svg.setAttribute('height', String(Math.round((wide * (a.Y - a.y)) / (a.X - a.x))));
    paintMap();
  }

  function paintMap(): void {
    if (space) return;
    const svg = $<SVGSVGElement>('svg');
    const focused = (document.activeElement as Element | null)?.closest?.('[data-id]')?.getAttribute('data-id');
    const p = editing ? null : painter();
    svg.innerHTML = drawMap(items(), { selected, mode: editing ? mode : null, ...(p ? { tone: p.tone } : {}) });
    $('[data-legend]').innerHTML = p?.legend ?? (editing ? `<p class="c-help">${mode === 'building' ? 'Toca una pared, puerta o texto y arrástralo.' : mode === 'aisle' ? 'Toca un pasillo y arrástralo completo.' : 'Toca un estante, congelador o mueble y arrástralo.'} Con las flechas del teclado se mueve de 5 en 5 cm.</p>` : `<p class="c-help">${esc(note)}</p>`);
    if (focused) svg.querySelector<SVGElement>(`[data-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    if (editing) {
      $<HTMLButtonElement>('[data-undo]').disabled = draft().past.length === 0;
      $<HTMLButtonElement>('[data-save]').disabled = draft().past.length === 0;
    }
  }

  // ───────────── colors ─────────────
  function painter(): { tone: (i: LayoutItem) => { cls: string; says: string }; legend: string } | null {
    if (!data) return null;
    const d = data;
    const swatch = (cls: string, name: string) => `<span><i class="ic-map-sw ${cls}"></i>${name}</span>`;
    const legend = (parts: string) => `<div class="ic-map-legend c-num">${parts}</div>`;
    if (paint === 'week') {
      if (!d.a || !d.t) return { tone: () => ({ cls: '', says: '' }), legend: '<p class="c-help">No se pudo leer un plan activo, así que no se sabe qué toca esta semana.</p>' };
      const { a, t } = d;
      return {
        tone: (i) => {
          if (i.c === undefined) return { cls: 'is-none', says: '' };
          const s = weekState(planOf(i, a), t);
          return { cls: `is-${s}`, says: WEEK[s].toLowerCase() };
        },
        legend: legend((Object.keys(WEEK) as WeekState[]).map((s) => swatch(`is-${s}`, s === 'none' ? 'Sin visita o sin código' : WEEK[s])).join('')),
      };
    }
    const value = (i: LayoutItem) => {
      const c = contentOf(i, d.all);
      return c ? (paint === 'products' ? c.products : c.level1 + c.level2) : null;
    };
    const tops = steps(items().flatMap((i) => value(i) ?? []));
    // With fewer steps, the darkest ones are used.
    const tone = (n: number) => `is-s${4 - tops.length + 1 + tops.findIndex((t) => n <= t)}`;
    const range = (from: number, to: number) => (from === to ? fmtInt(to) : `${fmtInt(from)} a ${fmtInt(to)}`);
    const what = paint === 'products' ? 'productos' : 'de prioridad 1 y 2';
    return {
      tone: (i) => {
        const n = value(i);
        return n === null ? { cls: 'is-none', says: 'sin productos en el sorting' } : { cls: n === 0 ? '' : tone(n), says: `${fmtInt(n)} ${what}` };
      },
      legend: legend(`${tops.map((t, k) => swatch(tone(t), range(k === 0 ? 1 : tops[k - 1]! + 1, t))).join('')}${swatch('is-none', 'Sin productos o sin código')}<span class="ic-muted">${paint === 'products' ? 'Productos por estante' : 'Productos de prioridad 1 y 2 por estante'}</span>`),
    };
  }

  // ───────────── what is selected ─────────────
  function side(): void {
    const sel = items().filter((i) => selected.has(i.id));
    $('[data-panel]').innerHTML = editing ? tools(sel) : detail(sel[0]);
    if (!editing) mark();
  }

  function detail(i: LayoutItem | undefined): string {
    if (!i) return `<h2 class="c-h2">Toca un estante</h2><p class="c-help">Aquí aparece su frente, nivel por nivel, con lo que tiene stock, y a quién le toca. ${saved.layout.items.some((x) => x.u) ? 'Línea punteada: posición o código por confirmar.' : ''}</p>`;
    const head = `<h2 class="c-h2">${esc(titleOf(i))}</h2>${i.u ? '<p class="c-help">Posición o código por confirmar.</p>' : ''}`;
    if (i.c === undefined) return `${head}<p class="c-help">Todavía no se sabe su código. Se escribe en Editar mapa.</p>`;
    if (!data) return `${head}<p class="c-help">${esc(note)}</p>`;
    const c = contentOf(i, data.all);
    const list = data.a ? planOf(i, data.a) : [];
    const plan = data.t && list.length ? `<div>${planLine(list, data.t)}${planDetail(list, data.t)}${i.t === 'frio' ? '<p class="c-help">Se confirma con el cuarto frío, que el plan toma en dos partes.</p>' : ''}</div>` : '';
    if (!c || c.products === 0) return `${head}${plan}<p class="c-help">El sorting no tiene productos aquí.</p>`;
    const n = (x: number, one: string, many: string) => `<span><b>${fmtInt(x)}</b> ${x === 1 ? one : many}</span>`;
    return `${head}
      <p class="ic-tot c-num">${n(c.products, 'producto', 'productos')}${c.level1 ? n(c.level1, 'prioridad 1', 'prioridad 1') : ''}${c.level2 ? n(c.level2, 'prioridad 2', 'prioridad 2') : ''}</p>
      ${front(frontOf(c, i.k === 'freezer'))}
      ${plan}
      <div class="ic-map-prods">${c.levels.map((l) => `<section class="ic-lvl"><div class="ic-lvl-top"><h3>${esc(l.title)}</h3><span class="ic-tot c-num">${n(l.products.length, 'producto', 'productos')}</span></div><ul class="ic-prods">${l.products.map(product).join('')}</ul></section>`).join('')}</div>`;
  }

  /** One box per product. The sorting has no left-to-right order, so it isn't said. */
  function front(rows: FrontRow[]): string {
    const all = rows.flatMap((r) => r.products);
    const seen = (Object.keys(STOCK) as (keyof typeof STOCK)[]).filter((k) => all.some((p) => stockOf(p) === k));
    const of = (r: FrontRow) => `${fmtInt(r.inStock)} de ${fmtInt(r.products.length)}`;
    return `<section class="ic-front" aria-label="Frente">
      <div class="ic-map-legend">${seen.map((k) => `<span><i class="ic-map-sw is-${k}"></i>${STOCK[k]}</span>`).join('')}</div>
      <div class="ic-front-box">${rows.map((r) => `<div class="ic-front-row"><span class="c-num" title="${esc(r.title)}">${esc(r.label || 'Sin nivel')}</span><div>${r.products.map((p) => `<button class="is-${stockOf(p)}" data-prod="${esc(`${r.title}|${p.id}`)}" title="${esc(p.name)}" aria-label="${esc(`${p.name}, ${r.title.toLowerCase()}, ${STOCK[stockOf(p)].toLowerCase()}`)}"></button>`).join('')}</div><b class="c-num" aria-label="${of(r)} con stock">${of(r)}</b></div>`).join('')}</div>
      <p class="c-help" data-one></p>
    </section>`;
  }

  /** Shows which product is marked, without drawing the panel again. */
  function mark(): void {
    const one = box.querySelector<HTMLElement>('[data-one]');
    if (!one) return;
    box.querySelectorAll<HTMLElement>('[data-prod]').forEach((b) => {
      const on = b.dataset.prod === marked;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const i = items().find((x) => selected.has(x.id));
    const c = i && data ? contentOf(i, data.all) : null;
    const hit = c?.levels.flatMap((l) => l.products.map((p) => ({ l, p }))).find(({ l, p }) => `${l.title}|${p.id}` === marked);
    const day = data?.stockDate ? ` Stock del ${esc(formatShortDay(data.stockDate))}, de todo el hub.` : ' Stock de todo el hub.';
    one.innerHTML = hit ? `<b>${esc(hit.p.name)}</b><br>${esc(hit.l.title)}, ${hit.p.qty !== null && hit.p.qty <= 0 ? 'sin stock' : `<span class="ic-nowrap">${esc(qtyText(hit.p.qty, hit.p.unit))}</span>${hit.p.qty === null ? '' : ' en stock'}`}` : `Cada cuadro es un producto: toca uno para ver cuál es.${day}`;
  }

  function tools(sel: LayoutItem[]): string {
    const i = sel[0];
    if (!i) return '<h2 class="c-h2">Nada seleccionado</h2><p class="c-help">Los cambios se ven solo aquí hasta que los guardes con el PIN.</p>';
    const row = sel.length > 1;
    const holds = i.k === 'rack' || i.k === 'freezer';
    const building = edit.isBuilding(i);
    const [a, b] = building ? [i.w, i.h] : [Math.max(i.w, i.h), Math.min(i.w, i.h)];
    const num = (name: string, label: string, v: number) => `<label class="c-field"><span class="c-label">${label}</span><input class="c-input c-input--sm" type="number" inputmode="numeric" name="${name}" value="${v}" min="5" max="10000"></label>`;
    const check = (name: string, label: string, on: boolean) => `<label class="ic-map-check"><input type="checkbox" name="${name}"${on ? ' checked' : ''}> ${label}</label>`;
    const btn = (act: string, label: string) => `<button class="c-btn c-btn--outline" data-act="${act}">${label}</button>`;
    return `
      <h2 class="c-h2">${esc(row ? `Pasillo ${edit.rowOf(i)}, ${sel.length} estantes` : titleOf(i))}</h2>
      <div class="c-stack" data-form>
        ${!row && holds ? `<label class="c-field"><span class="c-label">Código en el sorting</span><input class="c-input c-input--sm" name="code" maxlength="20" autocomplete="off" value="${esc(i.c ?? '')}" placeholder="Sin código"></label>` : ''}
        ${!row && i.k === 'rack' && i.c !== undefined ? `<label class="c-field"><span class="c-label">Qué productos de ese código</span><select class="c-select c-select--sm" name="part">${[['', 'Abarrotes'], ['frio', 'Carnes, lácteos y Calii Fresh']].map(([v, l]) => `<option value="${v}"${(i.t === 'frio' ? 'frio' : '') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}
        ${!row && !holds ? `<label class="c-field"><span class="c-label">Nombre</span><input class="c-input c-input--sm" name="label" maxlength="40" autocomplete="off" value="${esc(i.l ?? '')}"></label>` : ''}
        <div class="ic-map-sizes">${num('a', building ? 'Ancho (cm)' : 'Largo (cm)', a)}${num('b', building ? 'Alto (cm)' : 'Fondo (cm)', b)}</div>
        ${building ? '' : check('unsure', 'Posición por confirmar', sel.some((x) => x.u))}
        ${!row && i.k === 'rack' && i.c?.includes('-') ? check('inrow', 'Va en la fila de su pasillo', !i.o) : ''}
        <p class="c-help is-error" data-error hidden></p>
        <div class="c-row ic-actions">${row ? btn('flip', 'Invertir numeración') : ''}${btn('rotate', 'Girar')}${btn('remove', 'Quitar')}</div>
      </div>`;
  }

  // ───────────── below the panel: what is missing, adding, versions ─────────────
  function extra(): void {
    const el = $('[data-extra]');
    const missing = data ? pendingPlaces(items(), data.all) : [];
    const part = (t?: 'frio') => (t ? ' refrigerado' : '');
    const tray = !data ? '' : `
      <h2 class="c-h2">Por ubicar</h2>
      <p class="c-help">${missing.length === 0 ? 'Todos los códigos del sorting están en el mapa.' : `Tienen productos en el sorting, pero no están en el mapa.${editing ? ' Toca uno para ponerlo.' : ''}`}</p>
      ${missing.length ? `<div class="ic-chipset">${missing.map((m, n) => (editing ? `<button class="c-chip" data-put="${n}">${esc(m.c)}${part(m.t)}</button>` : `<span class="c-tag c-tag--neutral ic-map-tag">${esc(m.c)}${part(m.t)}</span>`)).join('')}</div>` : ''}`;
    const adding = `<h2 class="c-h2">Agregar</h2><div class="ic-chipset">${ADD[mode === 'building' ? 'building' : 'things'].map(([k, l]) => `<button class="c-chip" data-add="${k}">${l}</button>`).join('')}</div>`;
    const at = new Date(saved.created_at);
    el.innerHTML = `<div class="c-stack">${editing ? adding : ''}${tray}${editing ? '' : `<p class="c-help">Versión ${saved.version}, ${esc(formatDateTime(at))}. Las medidas son estimadas.</p><details class="ic-asg-more" data-versions><summary>Versiones anteriores</summary><div data-list><p class="c-help">Cargando…</p></div></details>`}</div>`;
    el.querySelectorAll<HTMLElement>('[data-put]').forEach((b) => b.addEventListener('click', () => {
      const m = missing[Number(b.dataset.put)]!;
      put(m.freezer ? 'freezer' : 'rack', { c: m.c, ...(m.t ? { t: m.t } : {}), u: true });
    }));
    el.querySelectorAll<HTMLElement>('[data-add]').forEach((b) => b.addEventListener('click', () => put(b.dataset.add as LayoutKind)));
    el.querySelector('[data-versions]')?.addEventListener('toggle', () => void versions(), { once: true });
  }

  async function versions(): Promise<void> {
    const list = $('[data-list]');
    try {
      const rows = (await fetchLayoutVersions(hub.hub_slug)).filter((v) => v.version !== saved.version);
      if (!list.isConnected) return;
      list.innerHTML = rows.length === 0 ? '<p class="c-help">Todavía no hay otra versión.</p>' : `<ul class="ic-prods">${rows.map((v) => `<li><span>Versión ${v.version}<span class="ic-when">${esc(formatDateTime(new Date(v.created_at)))}, ${esc(v.actor)}</span></span><button class="c-btn c-btn--outline c-btn--sm" data-old="${v.version}">Recuperar</button></li>`).join('')}</ul>`;
      list.querySelectorAll<HTMLButtonElement>('[data-old]').forEach((b) => b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          const old = await fetchLayout(hub.hub_slug, Number(b.dataset.old));
          if (!list.isConnected || !old) return;
          startEdit();
          commit(old.layout.items);
          selected.clear();
          frame();
          toast(`Es la versión ${old.version}. Guárdala para recuperarla.`);
        } catch (e) {
          b.disabled = false;
          toast((e as Error).message);
        }
      }));
    } catch (e) {
      if (list.isConnected) list.innerHTML = `<p class="c-help is-error">${esc((e as Error).message)}</p>`;
    }
  }

  // ───────────── changes ─────────────
  function startEdit(): void {
    editing = true;
    selected = new Set();
    if (!drafts.has(hub.hub_slug)) drafts.set(hub.hub_slug, { base: saved.version, items: saved.layout.items, past: [] });
  }
  /** before: for a drag, the map as it was when it began. */
  function commit(next: LayoutItem[], before: LayoutItem[] = draft().items): void {
    const d = draft();
    d.past.push(before);
    if (d.past.length > 200) d.past.shift();
    d.items = next;
  }
  const show = () => { draw(); side(); extra(); };
  const change = (next: LayoutItem[]) => { commit(next); show(); };

  /** New pieces appear in the middle of what is on screen. */
  function put(k: LayoutKind, more: Partial<LayoutItem> = {}): void {
    const w = $('[data-wrap]').getBoundingClientRect();
    const c = point(w.left + w.width / 2, w.top + w.height / 2);
    const r = edit.add(items(), k, c.x, c.y, more);
    if (mode === 'aisle') mode = 'piece';
    commit(r.items);
    selected = new Set([r.id]);
    frame();
  }

  function point(x: number, y: number): DOMPoint {
    return new DOMPoint(x, y).matrixTransform($<SVGSVGElement>('svg').getScreenCTM()!.inverse());
  }

  async function save(): Promise<void> {
    const d = draft();
    const layout = parseLayout({ items: d.items });
    if (typeof layout === 'string') return toast(layout);
    let version = 0;
    const ok = await pinDialog({
      title: 'Guardar el mapa', text: `Lo verán todos los que abran ${hub.display_name}. La versión de ahora se conserva.`, confirm: 'Guardar', pinLabel: 'PIN del hub o de administración',
      run: async (pin) => { version = (await saveLayout(pin, hub.hub_slug, d.base, layout)).version; },
    });
    if (!ok) return;
    drafts.delete(hub.hub_slug);
    if (!box.isConnected) return;
    saved = { version, actor: '', created_at: now().toISOString(), layout };
    editing = false;
    selected = new Set();
    frame();
    toast('Mapa guardado');
  }

  async function leave(): Promise<void> {
    if (draft().past.length > 0 && !(await confirmDialog({ title: 'Salir sin guardar', text: 'Se pierden los cambios que hiciste en el mapa.', confirm: 'Salir sin guardar', cancel: 'Seguir editando' }))) return;
    drafts.delete(hub.hub_slug);
    editing = false;
    selected = new Set();
    frame();
  }

  // ───────────── events (on the box, which outlives each frame) ─────────────
  box.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('button');
    if (!b) return;
    const d = b.dataset;
    if (d.paint) { paint = d.paint as Paint; frame(); }
    else if ('space' in d) { space = !space; frame(); }
    else if (d.view) scene?.view(d.view as View === 'walk' && b.classList.contains('is-active') ? 'all' : (d.view as View));
    else if (d.prod) { marked = marked === d.prod ? null : d.prod; mark(); scene?.select([...selected][0] ?? null, marked, false); }
    else if (d.hit) pick(hits[Number(d.hit)]!);
    else if (d.mode) { mode = d.mode as edit.Mode; selected = new Set(); frame(); }
    else if (d.zoom) {
      const wrap = $('[data-wrap]');
      const was = { x: (wrap.scrollLeft + wrap.clientWidth / 2) / wrap.scrollWidth, y: (wrap.scrollTop + wrap.clientHeight / 2) / wrap.scrollHeight };
      const a = areaOf(items());
      const whole = Math.min(wrap.clientWidth, (innerHeight * 0.68 - 4) * ((a.X - a.x) / (a.Y - a.y)));
      zoom = d.zoom === '0' ? whole / Math.max(wrap.clientWidth, 720) : Math.max(0.3, Math.min(6, zoom * Number(d.zoom)));
      draw();
      wrap.scrollTo(was.x * wrap.scrollWidth - wrap.clientWidth / 2, was.y * wrap.scrollHeight - wrap.clientHeight / 2);
    }
    else if ('edit' in d) { startEdit(); frame(); }
    else if ('undo' in d) {
      const last = draft().past.pop();
      if (last) { draft().items = last; selected = new Set(); show(); }
    }
    else if ('cancel' in d) void leave();
    else if ('save' in d) void save();
    else if (d.act === 'flip') change(edit.flip(items(), selected));
    else if (d.act === 'rotate') change(edit.rotate(items(), selected));
    else if (d.act === 'remove') { const next = edit.remove(items(), selected); selected = new Set(); change(next); }
  });

  box.addEventListener('change', (e) => {
    const f = e.target as HTMLInputElement;
    const form = f.closest('[data-form]');
    if (!form || !editing || selected.size === 0) return;
    const err = form.querySelector<HTMLElement>('[data-error]')!;
    const bad = (msg: string) => { err.hidden = false; err.textContent = msg; };
    const id = [...selected][0]!;
    const i = items().find((x) => x.id === id)!;
    if (f.name === 'code' || f.name === 'part') {
      const code = form.querySelector<HTMLInputElement>('[name=code]')!.value;
      const part = form.querySelector<HTMLSelectElement>('[name=part]')?.value ?? '';
      const next = edit.setCode(items(), id, code, part === 'frio' ? part : undefined);
      return typeof next === 'string' ? bad(next) : change(next);
    }
    if (f.name === 'label') {
      const l = f.value.trim();
      return l === '' && (i.k === 'text' || i.k === 'x') ? bad('Escribe un nombre.') : change(edit.patch(items(), selected, { l: l || undefined }));
    }
    if (f.name === 'unsure') return change(edit.patch(items(), selected, { u: f.checked }));
    if (f.name === 'inrow') return change(edit.patch(items(), selected, { o: !f.checked }));
    const [a, b] = ['a', 'b'].map((n) => Number(form.querySelector<HTMLInputElement>(`[name=${n}]`)!.value)) as [number, number];
    if (!edit.validSize(a) || !edit.validSize(b)) return bad('Las medidas van de 5 a 10,000 cm.');
    change(edit.isBuilding(i) ? edit.setSize(items(), selected, a, b) : edit.resize(items(), selected, Math.max(a, b), Math.min(a, b)));
  });

  const idAt = (e: Event) => (e.target as Element).closest<SVGElement>('svg.ic-map [data-id]')?.dataset.id;

  // ───────────── search ─────────────
  interface Hit { id: string; product: string | null; name: string; where: string }
  let hits: Hit[] = [];
  function find(text: string): void {
    const el = $('[data-hits]');
    const q = normalizeName(text);
    if (q.length < 2) { el.hidden = true; return; }
    const words = q.split(' ');
    const holders = items().filter((i) => i.c !== undefined && (i.k === 'rack' || i.k === 'freezer'));
    hits = holders.filter((i) => normalizeName(i.c) === q).map((i) => ({ id: i.id, product: null, name: titleOf(i), where: '' }));
    for (const i of data ? holders : []) for (const l of contentOf(i, data!.all)?.levels ?? []) for (const p of l.products) {
      const name = normalizeName(p.name);
      if (hits.length < 30 && words.every((w) => name.includes(w))) hits.push({ id: i.id, product: `${l.title}|${p.id}`, name: p.name, where: `${i.c}, ${l.title.toLowerCase()}` });
    }
    el.hidden = false;
    el.innerHTML = hits.map((h, n) => `<button data-hit="${n}"><span>${esc(h.name)}</span><b>${esc(h.where)}</b></button>`).join('') || `<p class="c-help">${data || failed ? 'No está en un lugar del mapa.' : 'Cargando los productos…'}</p>`;
  }
  function pick(h: Hit): void {
    $('[data-hits]').hidden = true;
    look(h.id, h.product);
    if (scene) return scene.select(h.id, h.product, true);
    const at = box.querySelector(`svg.ic-map [data-id="${CSS.escape(h.id)}"]`)?.getBoundingClientRect();
    const wrap = box.querySelector<HTMLElement>('[data-wrap]');
    if (!at || !wrap) return;
    const w = wrap.getBoundingClientRect();
    wrap.scrollBy(at.left + at.width / 2 - w.left - w.width / 2, at.top + at.height / 2 - w.top - w.height / 2);
  }
  box.addEventListener('input', (e) => {
    if ((e.target as Element).matches('[data-find]')) find((e.target as HTMLInputElement).value);
  });
  box.addEventListener('focusout', (e) => {
    const to = e.relatedTarget as Element | null;
    if ((e.target as Element).closest('.ic-map-find') && !to?.closest('.ic-map-find')) setTimeout(() => { const el = box.querySelector<HTMLElement>('[data-hits]'); if (el) el.hidden = true; }, 200);
  });

  function look(id: string | undefined, product: string | null = null): void {
    selected = new Set(id ? [id] : []);
    marked = product;
    paintMap();
    side();
    if (id && matchMedia('(max-width:859px)').matches) $('[data-panel]').scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  box.addEventListener('click', (e) => {
    if (!editing && (e.target as Element).closest('svg.ic-map')) look(idAt(e));
  });

  /** Walls move freely; everything else stays inside them. */
  const areaFor = () => {
    const rooms = items().filter((i) => i.k === 'room');
    return mode === 'building' || rooms.length === 0 ? { x: -5000, y: -5000, X: 15000, Y: 15000 } : edit.boxOf(rooms);
  };
  let drag: { x: number; y: number; from: LayoutItem[]; area: edit.Box; sel: edit.Box; moved: boolean } | null = null;
  box.addEventListener('pointerdown', (e) => {
    const svg = (e.target as Element).closest<SVGSVGElement>('svg.ic-map');
    if (!editing || !svg || e.button !== 0) return;
    const id = idAt(e);
    if (!id) {
      if (selected.size) { selected = new Set(); paintMap(); side(); }
      return;
    }
    e.preventDefault();
    if (!selected.has(id)) selected = new Set(edit.selectionOf(items(), id, mode));
    const p = point(e.clientX, e.clientY);
    drag = { x: p.x, y: p.y, from: items(), area: areaFor(), sel: edit.boxOf(items().filter((i) => selected.has(i.id))), moved: false };
    svg.setPointerCapture(e.pointerId); // the pieces are redrawn while they move
    paintMap();
    side();
    svg.querySelector<SVGElement>(`[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  });
  box.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = point(e.clientX, e.clientY);
    const snap = (v: number) => Math.round(v / 5) * 5;
    const [dx, dy] = edit.clampStep(drag.sel, drag.area, snap(p.x - drag.x), snap(p.y - drag.y));
    if (!dx && !dy && !drag.moved) return;
    drag.moved = true;
    draft().items = edit.move(drag.from, selected, dx, dy);
    paintMap();
  });
  const drop = () => {
    if (!drag) return;
    const { from, moved } = drag;
    drag = null;
    if (!moved) return;
    commit(items(), from);
    draw();
  };
  box.addEventListener('pointerup', drop);
  box.addEventListener('pointercancel', drop);

  const STEP: Record<string, [number, number]> = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, -5], ArrowDown: [0, 5] };
  box.addEventListener('keydown', (e) => {
    if ((e.target as Element).matches('[data-find]')) {
      if (e.key === 'Enter' && !$('[data-hits]').hidden && hits[0]) { e.preventDefault(); pick(hits[0]); }
      if (e.key === 'Escape') $('[data-hits]').hidden = true;
      return;
    }
    const id = idAt(e);
    if (!id) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!editing) return look(id);
      selected = new Set(edit.selectionOf(items(), id, mode));
      paintMap();
      return side();
    }
    const step = STEP[e.key];
    if (!step || !editing || !selected.has(id)) return;
    e.preventDefault();
    const [dx, dy] = edit.clampStep(edit.boxOf(items().filter((i) => selected.has(i.id))), areaFor(), ...step);
    if (dx || dy) { commit(edit.move(items(), selected, dx, dy)); draw(); }
  });

  frame();
  loadData(hub).then((d) => {
    data = d;
  }, (e: Error) => {
    failed = true;
    note = e instanceof NoSortingError ? 'Este hub todavía no tiene sorting, así que el mapa no muestra productos.' : `No se pudieron cargar los productos: ${e.message}`;
  }).then(() => {
    if (!box.isConnected) return;
    paintMap();
    if (!editing) side();
    extra();
    if (space && !scene) void open3d();
  });
}
