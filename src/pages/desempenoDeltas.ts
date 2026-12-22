// The Deltas card of Desempeño, and the pieces Comparar hubs reuses.
import { countDeltas, deltaLines, splitDeltas, topDeltas, type DeltaFixed, type DeltaHalf, type DeltaLine, type DeltaMode, type DeltaPart, type DeltaRow, type Deltas } from '../lib/desempeno/deltas';
import type { RoleRow } from '../lib/plan/inputs';
import { formatDay } from '../lib/time';
import { errorBox, esc, fmtInt } from '../ui';

export const personName = (roles: RoleRow[], role: string, name: string | null) =>
  role === 'extra' ? `${name ?? 'Sin nombre'} (coordinador)` : roles.find((x) => x.role_key === role)?.label ?? role;

export const LINE = { more: 'Positivos', less: 'Negativos', all: 'Absoluto', net: 'Neto' } as const;
const CAT = { fyv: 'Frutas y verduras', carnes: 'Carnes', abarrotes: 'Abarrotes' } as const;
const money = (n: number) => `${Math.round(n) < 0 ? '−' : ''}$${fmtInt(Math.abs(Math.round(n)))}`;
const units = (n: number, unit: string) => `${n < 0 ? '−' : ''}${Math.abs(n) < 10 && unit === 'kg' ? Math.abs(n).toFixed(1) : fmtInt(Math.abs(Math.round(n)))} ${unit}`;
export const share1 = (n: number | null) => (n === null ? '' : `${n <= -0.0005 ? '−' : ''}${(Math.abs(n) * 100).toFixed(1)}%`);
export const lineAmount = (l: DeltaLine, mode: DeltaMode) =>
  mode === 'money' ? money(l.money) : [l.pz || !l.kg ? units(l.pz, 'pz') : '', l.kg ? units(l.kg, 'kg') : ''].filter(Boolean).map((t) => `<span class="ic-block">${t}</span>`).join('');
const signed = (n: number, unit: string) => `${n > 0 ? '+' : ''}${units(n, unit)}`;
const noteText = (n: string | null) => (n ? `<span class="ic-when">Nota: ${esc(n)}</span>` : '');

/** The pieces every deltas list is made of: lines that open their top 5, and groups that open their lines. */
export function deltaParts(names: Record<string, string>, roles: RoleRow[], mode: DeltaMode) {
  const top = (part: DeltaPart, key: DeltaLine['key']) => {
    const rows = topDeltas(part, key, mode);
    const item = (r: DeltaRow) => {
      const [sku, day, role, name, , delta, kg, cash, note] = r;
      const amount = signed(delta, kg ? 'kg' : 'pz');
      return `<li><span class="ic-pick-name">${esc(names[sku] ?? sku)}<span class="ic-when">${esc(`${formatDay(day)} · ${personName(roles, role, name)}`)}</span>${noteText(note)}</span>
        <span class="c-num ic-nowrap ic-right"><b>${mode === 'money' ? money(cash ?? 0) : amount}</b><span class="ic-when">${mode === 'money' ? amount : cash === null ? 'Sin precio' : money(cash)}</span></span></li>`;
    };
    return rows.length ? `<ul class="ic-prods">${rows.map(item).join('')}</ul>` : '<p class="c-help">Sin diferencias.</p>';
  };
  const row = (part: DeltaPart, l: DeltaLine, label: string) => `
    <details class="ic-dline"><summary><span>${label}</span><span class="c-num">${share1(l.share)}</span><b class="c-num">${lineAmount(l, mode)}</b></summary>${top(part, l.key)}</details>`;
  const lines = (part: DeltaPart) => deltaLines(part, mode).map((l) => row(part, l, LINE[l.key])).join('');
  const abs = (part: DeltaPart) => deltaLines(part, mode).find((l) => l.key === 'all')!;
  // A category or a person: the absolute on its row and the four lines inside.
  const group = (part: DeltaPart, label: string, inside = '') => {
    const l = abs(part);
    return `
    <details class="ic-dline is-group">
      <summary><span>${label}<span class="ic-when">${fmtInt(countDeltas(part).n)} conf.</span></span><span class="c-num">${share1(l.share)}</span><b class="c-num">${lineAmount(l, mode)}</b></summary>
      <div class="ic-dnest">${lines(part)}${inside}</div>
    </details>`;
  };
  const cats = (part: DeltaPart) => {
    const by = splitDeltas(part, 'cat');
    return (['fyv', 'carnes', 'abarrotes', null] as const).flatMap((k) => by.filter((x) => x.cat === k))
      .map((x) => group(x.part, x.cat ? CAT[x.cat] : 'Sin categoría')).join('');
  };
  return { lines, abs, group, cats };
}

export const hasPrices = (d: DeltaPart) => d.groups.some((g) => Number(g.expected) > 0);
export const modeSwitch = (mode: DeltaMode, priced: boolean) => `<div class="c-seg" role="group" aria-label="Ver los deltas en">${([['money', 'Dinero'], ['qty', 'Piezas']] as const)
  .map(([k, t]) => `<button type="button" data-mode="${k}" class="${k === mode ? 'is-active' : ''}" aria-pressed="${k === mode}"${priced ? '' : ' disabled'}>${t}</button>`).join('')}</div>`;

/** Draws the card; the switch between $ and pieces redraws only it. */
export function showDeltas(root: HTMLElement, d: Deltas | Error | null, roles: RoleRow[], view: { mode: DeltaMode }): void {
  root.innerHTML = deltasCard(d, roles, view.mode);
  root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    view.mode = b.dataset.mode as DeltaMode;
    showDeltas(root, d, roles, view);
  }));
}

/** What was counted against what the system said, for the hub, per category and per person. Every line opens its top 5. */
function deltasCard(d: Deltas | Error | null, roles: RoleRow[], wanted: DeltaMode): string {
  if (d === null) return '';
  if (d instanceof Error) return errorBox('No se pudieron cargar los deltas', d.message);
  const card = (body: string, side = '') => `<section class="c-card ic-card"><div class="c-between"><h2 class="ic-subhead ic-mt0">Deltas</h2>${side}</div>${body}</section>`;
  const c = countDeltas(d);
  if (c.n === 0) return card('<p class="c-help">Todavía no hay archivos diarios de este hub en este periodo.</p>');
  const priced = hasPrices(d);
  const mode: DeltaMode = priced ? wanted : 'qty';

  const { lines, abs, group, cats } = deltaParts(d.names, roles, mode);
  const size = (l: DeltaLine) => (mode === 'money' ? l.money : l.pz + l.kg);
  const people = splitDeltas(d, 'person').map((x) => ({ ...x, abs: abs(x.part) })).sort((a, b) => size(b.abs) - size(a.abs))
    .map((x) => group(x.part, esc(personName(roles, x.role, x.name)), `<h4 class="ic-subhead">Por categoría</h4>${cats(x.part)}`)).join('');
  const half = (h: DeltaHalf, unit: string) => `<span class="ic-when">${esc(`${formatDay(h.day)} · ${personName(roles, h.role, h.who)} · ${signed(h.delta, unit)}`)}${h.money === null ? '' : ` · ${money(h.money)}`}</span>${noteText(h.note)}`;
  const fixed = (f: DeltaFixed) => `<li><span class="ic-pick-name">${esc(f.name)}${f.halves.map((h) => half(h, f.unit)).join('')}</span></li>`;

  return card(`
    <p class="c-help">${fmtInt(c.n)} confirmaciones de ${fmtInt(d.days)} ${d.days === 1 ? 'día' : 'días'} con archivo diario, desde el ${esc(formatDay(d.first!))}; ${fmtInt(c.diff)} con diferencia. El % es la diferencia entre lo que el sistema esperaba${mode === 'money' ? ', en dinero' : '; un kilo cuenta como una pieza'}. La merma (MNA) no cuenta. Toca una línea para ver sus 5 productos con más diferencia. Las categorías y personas muestran el absoluto; tócalas para ver el desglose.</p>
    ${priced ? '' : '<p class="c-help"><b>Faltan los precios de Masterview,</b> así que por ahora solo se puede ver en piezas.</p>'}
    ${priced && c.noPrice ? `<p class="c-help">${fmtInt(c.noPrice)} ${c.noPrice === 1 ? 'diferencia no tiene precio en Masterview y solo está' : 'diferencias no tienen precio en Masterview y solo están'} en piezas.</p>` : ''}
    <div>${lines(d)}</div>
    <h3 class="ic-subhead">Por categoría</h3>
    <div>${cats(d)}</div>
    <h3 class="ic-subhead">Por persona</h3>
    <div>${people}</div>
    ${d.fixed.length ? `<details class="ic-exc"><summary><span>Errores corregidos<span class="ic-when">No están en los totales</span></span><span class="c-num">${fmtInt(d.fixed.length)}</span></summary>
      <p class="c-help">El mismo producto con una diferencia y, en 7 días o menos, otra casi igual en sentido contrario. Las dos de $300 o más (sin precio, de 30 piezas o kilos o más).</p>
      <ul class="ic-prods">${d.fixed.map(fixed).join('')}</ul></details>` : ''}`,
  modeSwitch(mode, priced));
}
