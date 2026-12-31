// A hub's floor map: its shape and its validation. Pure (no I/O), Vitest-tested; used by ic-admin and by the app.
// Everything is in centimeters, seen from above. It says where things are, never what products they hold: a rack or a
// freezer is linked to the sorting by its code ('D-1', 'B07').

export const LAYOUT_KINDS = ['room', 'door', 'text', 'rack', 'freezer', 'x'] as const;
export type LayoutKind = (typeof LAYOUT_KINDS)[number];

export interface LayoutItem {
  id: string;
  /** room, door and text are the building; rack and freezer hold products; x is anything else (tables, pallets…). */
  k: LayoutKind;
  x: number; y: number; w: number; h: number;
  /** Name shown on it. */
  l?: string;
  /** Code in the sorting. Without it, the place exists but its code isn't known yet. */
  c?: string;
  /** Which part of a shared code: 'frio' = its carnes, in a cold room (Contry's A-5 in Lácteos). Otherwise, the rest. */
  t?: 'frio' | 'seco';
  /** Position still to confirm: dashed. */
  u?: boolean;
  /** Not in its aisle's row: shows its whole code and moves alone. */
  o?: boolean;
  /** room: 'grey' or 'thick' (outer walls). door: 'open' = a gap in the wall. */
  s?: 'grey' | 'thick' | 'open';
  /** door: which side its name goes. */
  d?: 'n' | 's' | 'e' | 'w';
  /** room: where its name goes, from the top. */
  ly?: number;
}
export interface Layout { items: LayoutItem[] }

export const MAX_ITEMS = 1000;
export const MIN_SIZE = 5;
export const MAX_SIZE = 10_000;
export const MAX_POS = 20_000;
export const MAX_LABEL = 40;
export const MAX_CODE = 20;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const intIn = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const textOf = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max;

/** What identifies a place that holds products: its code and which part of it. */
export const placeKey = (i: Pick<LayoutItem, 'c' | 't'>): string => `${i.c ?? ''}|${i.t ?? ''}`;

/** The layout with only its known fields, or an error message in Spanish. */
export function parseLayout(v: unknown): Layout | string {
  if (!isObj(v) || !Array.isArray(v.items)) return 'Mapa: inválido';
  if (v.items.length === 0) return 'El mapa está vacío.';
  if (v.items.length > MAX_ITEMS) return 'El mapa tiene demasiadas piezas.';
  const ids = new Set<string>();
  const places = new Set<string>();
  const items: LayoutItem[] = [];
  for (const i of v.items as unknown[]) {
    if (!isObj(i) || !textOf(i.id, 40) || !(LAYOUT_KINDS as readonly unknown[]).includes(i.k)) return 'Mapa: hay una pieza inválida';
    if (ids.has(i.id)) return 'Mapa: hay una pieza repetida';
    ids.add(i.id);
    if (!intIn(i.x, -MAX_POS, MAX_POS) || !intIn(i.y, -MAX_POS, MAX_POS) || !intIn(i.w, MIN_SIZE, MAX_SIZE) || !intIn(i.h, MIN_SIZE, MAX_SIZE)) return 'Mapa: hay una pieza con una medida o posición inválida';
    const k = i.k as LayoutKind;
    const out: LayoutItem = { id: i.id, k, x: i.x, y: i.y, w: i.w, h: i.h };
    if (i.l !== undefined) {
      if (!textOf(i.l, MAX_LABEL)) return `Los nombres llevan de 1 a ${MAX_LABEL} letras.`;
      out.l = i.l.trim();
    }
    const holds = k === 'rack' || k === 'freezer';
    if (holds && i.c !== undefined) {
      if (!textOf(i.c, MAX_CODE)) return `Los códigos llevan de 1 a ${MAX_CODE} letras.`;
      out.c = i.c.trim();
      if (i.t === 'frio' || i.t === 'seco') out.t = i.t;
      if (places.has(placeKey(out))) return `${out.c} está dos veces en el mapa.`;
      places.add(placeKey(out));
    }
    if (i.u === true) out.u = true;
    if (i.o === true) out.o = true;
    if (k === 'room' && (i.s === 'grey' || i.s === 'thick')) out.s = i.s;
    if (k === 'door' && i.s === 'open') out.s = 'open';
    if (k === 'door' && (i.d === 'n' || i.d === 's' || i.d === 'e' || i.d === 'w')) out.d = i.d;
    if (k === 'room' && intIn(i.ly, 0, MAX_SIZE)) out.ly = i.ly;
    items.push(out);
  }
  return { items };
}
