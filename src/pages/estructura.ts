// Hub › Guía de estructura (app spec, section 6, screen 1): aisles, then racks, levels and products, with
// totals at each step. Read only. Racks and products are drawn when their row is opened.
import { evaluate, priorityBase } from '../lib/priority/view';
import { buildStructure, type AisleNode, type ProductRow, type RackNode, type Structure, type Totals } from '../lib/estructura/tree';
import { loadGeneratorInput } from '../lib/plan/inputs';
import { NoSortingError } from '../lib/sources/sorting';
import { formatDateTime, formatShortDay } from '../lib/time';
import type { HubRef } from '../router';
import { errorBox, esc, fmtInt, header } from '../ui';

export async function renderEstructura(root: HTMLElement, hub: HubRef): Promise<void> {
  root.innerHTML = `
    <main class="c-page c-page--wide">
      ${header({ title: 'Guía de estructura', sub: hub.display_name, back: hub.display_name })}
      <div class="ic-stack" id="guia"><div class="c-skeleton" style="height:120px"></div><div class="c-skeleton" style="height:420px"></div></div>
    </main>`;
  const box = root.querySelector<HTMLElement>('#guia')!;
  const empty = () => { box.innerHTML = `<div class="c-empty">${esc(hub.display_name)} todavía no tiene sorting. La guía aparece cuando se suba en la app de sorting.</div>`; };
  try {
    const loaded = await loadGeneratorInput(hub.hub_slug);
    if (!box.isConnected) return;
    if (loaded.counts.sorting === 0) return empty();
    const base = priorityBase(loaded.input);
    const { rules, picks } = loaded.input.priority!;
    const s = buildStructure(base.norm, evaluate(base, rules, picks), loaded.input.stock);
    box.innerHTML = `${summary(s, loaded.sortingVersion, loaded.stockDate)}<div class="ic-tree">${s.aisles.map((a, i) => row('aisle', `${i}`, a.title, a.totals, s)).join('')}</div>`;
    box.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLButtonElement>('[data-node]');
      if (b) toggle(b, s);
    });
  } catch (e) {
    if (!box.isConnected) return;
    if (e instanceof NoSortingError) empty();
    else box.innerHTML = errorBox('No se pudo cargar la guía', (e as Error).message);
  }
}

function summary(s: Structure, version: string | null, stockDate: string | null): string {
  const t = s.totals;
  const cell = (label: string, n: number | null) => `<div class="c-cell"><span>${label}</span><b class="c-num">${n === null ? '—' : fmtInt(n)}</b></div>`;
  const at = version ? new Date(version) : null;
  return `
    <section class="c-highlight" aria-label="Totales del hub">
      <span class="c-label ic-on-teal">Total del hub</span>
      <div class="c-cells ic-guia-cells">
        ${cell('Productos', t.products)}${cell('Con stock', s.stockKnown ? t.withStock : null)}${cell('Prioridad 1', t.level1)}${cell('Prioridad 2', t.level2)}${cell('Sin estante', t.noRack)}${cell('Sin posición', t.noPosition)}
      </div>
    </section>
    <div>
      <p class="c-help">${stockDate ? `El stock es el del ${esc(formatShortDay(stockDate))}.` : s.stockKnown ? 'Con stock es una estimación con la última cantidad confirmada.' : 'Todavía no hay confirmaciones en este hub, así que no se sabe qué tiene stock.'} FyV no aparece: lo confirma Calidad.</p>
      <p class="c-help">Prioridad 1 y 2 son los niveles de la lista de prioridad, sin contar productos en cero. En estantes: ${fmtInt(s.onRacks.level1)} y ${fmtInt(s.onRacks.level2)}, los mismos de Plan; los demás se confirman con frescos, congeladores o su pasillo.</p>
      ${at && !Number.isNaN(at.getTime()) ? `<p class="c-help">Sorting actualizado: ${esc(formatDateTime(at))}.</p>` : ''}
    </div>`;
}

/** 'Nivel' alone is the shelf's; the priority list's levels read 'prioridad 1' and 'prioridad 2'. */
function totals(t: Totals, s: Structure, kind: 'aisle' | 'rack' | 'level'): string {
  const part = (n: number, one: string, many: string) => `<span><b>${fmtInt(n)}</b> ${n === 1 ? one : many}</span>`;
  return `<span class="ic-tot c-num">${part(t.products, 'producto', 'productos')}${s.stockKnown ? part(t.withStock, 'con stock', 'con stock') : ''}${t.level1 ? part(t.level1, 'prioridad 1', 'prioridad 1') : ''}${t.level2 ? part(t.level2, 'prioridad 2', 'prioridad 2') : ''}${kind === 'aisle' && t.noRack ? part(t.noRack, 'sin estante', 'sin estante') : ''}</span>`;
}

const row = (kind: 'aisle' | 'rack', path: string, title: string, t: Totals, s: Structure) => `
  <div class="ic-node ic-node--${kind}">
    <button class="c-list-row ic-node-row" data-node="${path}" aria-expanded="false"><span class="ic-node-title">${esc(title)}</span>${totals(t, s, kind)}<span class="ic-chev" aria-hidden="true">›</span></button>
  </div>`;

/** Opens or closes one row. Its content is built the first time. */
function toggle(b: HTMLButtonElement, s: Structure): void {
  const open = b.getAttribute('aria-expanded') !== 'true';
  b.setAttribute('aria-expanded', String(open));
  b.querySelector('.ic-chev')!.classList.toggle('is-open', open);
  const node = b.parentElement!;
  const body = node.querySelector<HTMLElement>(':scope > .ic-node-body');
  if (body) return void (body.hidden = !open);
  const [i, j] = b.dataset.node!.split('/').map(Number);
  const aisle = s.aisles[i!]!;
  node.insertAdjacentHTML('beforeend', `<div class="ic-node-body">${j === undefined ? racks(aisle, i!, s) : levels(aisle, aisle.racks[j]!, s)}</div>`);
}

const racks = (a: AisleNode, i: number, s: Structure) =>
  `${a.kind === 'cold_room' ? '<p class="c-help">El plan lo confirma en dos partes, sin dividirlo por estante. Aquí se ve por la posición del sorting.</p>' : ''}${a.racks.map((r, j) => row('rack', `${i}/${j}`, r.title, r.totals, s)).join('')}`;

function levels(a: AisleNode, r: RackNode, s: Structure): string {
  const note = r.noRack ? `<p class="c-help">Se confirman al visitar el pasillo: Plan los reparte entre los estantes de ${esc(a.title.toLowerCase())}.</p>` : '';
  return note + r.levels.map((l) => `
    <section class="ic-lvl">
      <div class="ic-lvl-top"><h3>${esc(a.kind === 'none' && l.key === '' ? 'Sin pasillo' : l.title)}</h3>${totals(l.totals, s, 'level')}</div>
      <ul class="ic-prods">${l.products.map(product).join('')}</ul>
    </section>`).join('');
}

export const qtyText = (qty: number | null, unit: string | null): string => (qty === null ? 'sin dato' : `${qty.toLocaleString('es-MX', { maximumFractionDigits: 1 })}${unit ? ` ${unit}` : ''}`);

const product = (p: ProductRow) => `
  <li><span class="ic-pick-name">${esc(p.name)}<span class="ic-when">${esc(p.sku ?? 'no está en Masterview')}</span></span>
    <span class="ic-prod-end">${p.level ? `<span class="c-tag c-tag--on-white">prioridad ${p.level}${p.confirmedWith ? ` · con ${p.confirmedWith}` : ''}</span>` : ''}<b class="c-num ic-nowrap${p.qty === null ? ' ic-muted' : ''}">${esc(qtyText(p.qty, p.unit))}</b></span></li>`;
