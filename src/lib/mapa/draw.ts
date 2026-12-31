// Draws the floor map as SVG markup. Pure: colors come from classes in app.css.
import type { LayoutItem } from '../../../supabase/functions/_shared/layout';
import { esc } from '../../ui';
import { boxOf, isBuilding, numberOf, rowOf, type Box, type Mode } from './edit';

const MARGIN = 30;
/** Drawn area: everything, plus room for names. */
export function areaOf(items: readonly LayoutItem[]): Box {
  if (items.length === 0) return { x: 0, y: 0, X: 1000, Y: 1000 };
  const b = boxOf(items);
  return { x: b.x - MARGIN, y: b.y - MARGIN, X: b.X + MARGIN, Y: b.Y + MARGIN };
}

const text = (x: number, y: number, s: string, size: number, cls: string, turned = false) =>
  `<text x="${x}" y="${y}" font-size="${size}" class="${cls}"${turned ? ` transform="rotate(-90 ${x} ${y})"` : ''}>${esc(s)}</text>`;

/** 0.58 of the size is about the width of a letter in Plus Jakarta Sans. */
const room = (s: string, size: number) => s.length * size * 0.58;

function label(i: LayoutItem): string {
  const cx = i.x + i.w / 2;
  const cy = i.y + i.h / 2;
  if (i.k === 'door') {
    if (!i.l) return '';
    const off = { n: [0, -21], s: [0, 28], e: [44, 0], w: [-44, 0] }[i.d ?? 's']!;
    return text(cx + off[0]!, cy + off[1]!, i.l, 20, 'ic-map-soft');
  }
  const s = nameOf(i);
  if (s === '') return '';
  const [base, cls] = i.k === 'room' ? [i.w >= 460 ? 32 : 24, 'ic-map-soft'] : i.k === 'text' ? [26, 'ic-map-soft'] : [i.k === 'x' ? 20 : 23, 'ic-map-name'];
  const y = i.k === 'room' && i.ly !== undefined ? i.y + i.ly : cy;
  const turned = i.k !== 'text' && i.h > i.w && room(s, base) > i.w - 4;
  const size = i.k === 'text' ? base : Math.max(12, Math.min(base, base * ((turned ? i.h : i.w) - 4) / room(s, base)));
  return text(cx, y, s, Math.round(size), cls, turned);
}

/** Names saved before the app said estante. */
const said = (l: string | undefined) => l?.replace(/\brack(s?)\b/gi, 'Estante$1');

/** The text on a piece: an estante in a row says only its number, its aisle's letter goes on top. */
export function nameOf(i: LayoutItem): string {
  if (i.k === 'rack' || i.k === 'freezer') return i.c === undefined ? (i.l ?? '?') : rowOf(i) === null ? i.c : numberOf(i);
  return said(i.l) ?? '';
}

/** How a screen reader and the panel call it. */
export function titleOf(i: LayoutItem): string {
  const kind = i.k === 'rack' ? 'Estante' : i.k === 'freezer' ? 'Congelador' : i.k === 'door' ? 'Puerta' : i.k === 'room' ? 'Cuarto' : i.k === 'text' ? 'Texto' : '';
  if (i.k === 'rack' || i.k === 'freezer') return `${kind} ${i.c ?? (i.l && i.l !== '?' ? i.l : 'sin código')}${i.t === 'frio' ? ' (refrigerado)' : ''}`;
  const l = said(i.l);
  return l && l !== kind ? (kind ? `${kind}: ${l}` : l) : kind || 'Mueble';
}

export interface DrawOpts {
  selected: ReadonlySet<string>;
  /** null = looking, not editing. */
  mode: Mode | null;
  /** Class with the color of a place, and what to add to its spoken name. */
  tone?: (i: LayoutItem) => { cls: string; says: string };
}

export function drawMap(items: readonly LayoutItem[], o: DrawOpts): string {
  const piece = (i: LayoutItem) => {
    const active = o.mode === null ? i.k === 'rack' || i.k === 'freezer' : isBuilding(i) === (o.mode === 'building');
    const on = o.selected.has(i.id);
    const tone = i.k === 'rack' || i.k === 'freezer' ? o.tone?.(i) : undefined;
    const cls = ['ic-map-i', `ic-map-${i.k}`, i.s ? `is-${i.s}` : '', i.u ? 'is-unsure' : '', on ? 'is-on' : '', active ? 'is-active' : '', tone?.cls ?? ''].filter(Boolean).join(' ');
    const attrs = active ? ` data-id="${esc(i.id)}" tabindex="0" role="button" aria-pressed="${on}" aria-label="${esc(`${titleOf(i)}${tone?.says ? `, ${tone.says}` : ''}`)}"` : '';
    return `<g class="${cls}"${attrs}><rect x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}" rx="${isBuilding(i) ? 0 : 3}"/>${label(i)}</g>`;
  };
  const rows = new Map<string, LayoutItem[]>();
  for (const i of items) {
    const r = rowOf(i);
    if (r !== null) (rows.get(r) ?? rows.set(r, []).get(r)!).push(i);
  }
  const heads = [...rows].map(([r, l]) => {
    const top = l.reduce((a, b) => (b.y < a.y || (b.y === a.y && b.x < a.x) ? b : a));
    return text(top.x + top.w / 2, top.y - 20, r, 34, 'ic-map-head');
  });
  return [...items.filter(isBuilding), ...items.filter((i) => !isBuilding(i))].map(piece).join('') + heads.join('');
}
