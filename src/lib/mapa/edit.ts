// The floor map editor's operations. Pure, tested: each returns a new list of items.
import { MAX_SIZE, MIN_SIZE, placeKey, type LayoutItem, type LayoutKind } from '../../../supabase/functions/_shared/layout';

export type Mode = 'aisle' | 'piece' | 'building';
export interface Box { x: number; y: number; X: number; Y: number }

export const isBuilding = (i: Pick<LayoutItem, 'k'>): boolean => i.k === 'room' || i.k === 'door' || i.k === 'text';
/** 'D' of 'D-1'; null when it isn't in an aisle's row. */
export const rowOf = (i: LayoutItem): string | null => (i.k === 'rack' && !i.o && i.c !== undefined && i.c.includes('-') ? i.c.slice(0, i.c.lastIndexOf('-')) : null);
export const numberOf = (i: LayoutItem): string => (i.c ?? '').slice((i.c ?? '').lastIndexOf('-') + 1);

export const boxOf = (l: readonly LayoutItem[]): Box => ({
  x: Math.min(...l.map((i) => i.x)), y: Math.min(...l.map((i) => i.y)), X: Math.max(...l.map((i) => i.x + i.w)), Y: Math.max(...l.map((i) => i.y + i.h)),
});

/** What a tap selects: in aisle mode, the whole row. */
export function selectionOf(items: readonly LayoutItem[], id: string, mode: Mode): string[] {
  const i = items.find((x) => x.id === id);
  if (!i || isBuilding(i) !== (mode === 'building')) return [];
  const row = mode === 'aisle' ? rowOf(i) : null;
  return row === null ? [id] : items.filter((x) => rowOf(x) === row).map((x) => x.id);
}

const change = (items: readonly LayoutItem[], ids: ReadonlySet<string>, f: (i: LayoutItem) => LayoutItem) => items.map((i) => (ids.has(i.id) ? f(i) : i));
const clean = (i: LayoutItem): LayoutItem => Object.fromEntries(Object.entries(i).filter(([, v]) => v !== undefined && v !== false)) as unknown as LayoutItem;

export const patch = (items: readonly LayoutItem[], ids: ReadonlySet<string>, p: Partial<LayoutItem>): LayoutItem[] => change(items, ids, (i) => clean({ ...i, ...p }));

/** The step that keeps the selection inside the hub. */
export function clampStep(sel: Box, area: Box, dx: number, dy: number): [number, number] {
  return [Math.max(area.x - sel.x, Math.min(area.X - sel.X, dx)), Math.max(area.y - sel.y, Math.min(area.Y - sel.Y, dy))];
}
export const move = (items: readonly LayoutItem[], ids: ReadonlySet<string>, dx: number, dy: number): LayoutItem[] => change(items, ids, (i) => ({ ...i, x: i.x + dx, y: i.y + dy }));

/** A quarter turn, the row as one piece. */
export function rotate(items: readonly LayoutItem[], ids: ReadonlySet<string>): LayoutItem[] {
  const sel = items.filter((i) => ids.has(i.id));
  if (!sel.length) return [...items];
  const b = boxOf(sel);
  const [cx, cy] = [(b.x + b.X) / 2, (b.y + b.Y) / 2];
  return change(items, ids, (i) => ({ ...i, w: i.h, h: i.w, x: Math.round(cx - (i.y + i.h / 2 - cy) - i.h / 2), y: Math.round(cy + (i.x + i.w / 2 - cx) - i.w / 2) }));
}

/** Rack 1 goes where the last one was, and so on: the places stay, the codes swap. */
export function flip(items: readonly LayoutItem[], ids: ReadonlySet<string>): LayoutItem[] {
  const sel = items.filter((i) => ids.has(i.id)).sort((a, b) => numberOf(a).localeCompare(numberOf(b), 'es', { numeric: true }));
  const to = new Map(sel.map((i, n) => [i.id, sel[sel.length - 1 - n]!]));
  return change(items, ids, (i) => { const p = to.get(i.id)!; return { ...i, x: p.x, y: p.y, w: p.w, h: p.h }; });
}

/** Every selected piece takes this size; the ones in a row stay together instead of overlapping. */
export function resize(items: readonly LayoutItem[], ids: ReadonlySet<string>, long: number, deep: number): LayoutItem[] {
  const sel = items.filter((i) => ids.has(i.id));
  return change(items, ids, (i) => {
    const up = i.h >= i.w;
    const [w, h] = up ? [deep, long] : [long, deep];
    const before = sel.filter((j) => (up ? j.x === i.x && j.y < i.y : j.y === i.y && j.x < i.x));
    const grown = before.reduce((s, j) => s + long - Math.max(j.w, j.h), 0);
    return { ...i, w, h, x: i.x + (up ? 0 : grown), y: i.y + (up ? grown : 0) };
  });
}
export const validSize = (n: number): boolean => Number.isInteger(n) && n >= MIN_SIZE && n <= MAX_SIZE;

/** Rooms are measured by their width and height, not by their long side. */
export const setSize = (items: readonly LayoutItem[], ids: ReadonlySet<string>, w: number, h: number): LayoutItem[] =>
  change(items, ids, (i) => ({ ...i, w, h, ...(i.ly !== undefined ? { ly: Math.min(i.ly, Math.max(0, h - 20)) } : {}) }));

export const remove = (items: readonly LayoutItem[], ids: ReadonlySet<string>): LayoutItem[] => items.filter((i) => !ids.has(i.id));

/** Gives a place its code. Returns why not, when it's taken. */
export function setCode(items: readonly LayoutItem[], id: string, code: string, t: LayoutItem['t']): LayoutItem[] | string {
  const c = code.trim();
  if (c !== '' && items.some((i) => i.id !== id && i.c !== undefined && (placeKey(i) === placeKey({ c, t }) || (i.c === c && (!i.t || !t))))) return `${c} ya está en el mapa.`;
  // Its old name only stood for the code it didn't have.
  return patch(items, new Set([id]), c === '' ? { c: undefined, t: undefined } : { c, t, l: undefined });
}

const SIZES: Record<LayoutKind, [number, number]> = { rack: [45, 90], freezer: [160, 70], x: [100, 60], room: [300, 300], door: [90, 14], text: [300, 40] };

/** Adds a piece centered on a point. Returns its id too. */
export function add(items: readonly LayoutItem[], k: LayoutKind, cx: number, cy: number, extra: Partial<LayoutItem> = {}): { items: LayoutItem[]; id: string } {
  const last = Math.max(0, ...items.map((i) => Number(/^n(\d+)$/.exec(i.id)?.[1] ?? 0)));
  const [w, h] = SIZES[k];
  const id = `n${last + 1}`;
  const names: Partial<Record<LayoutKind, string>> = { x: 'Mueble', room: 'Cuarto', text: 'Texto' };
  const i = clean({ id, k, x: Math.round(cx - w / 2), y: Math.round(cy - h / 2), w, h, ...(names[k] ? { l: names[k] } : {}), ...(k === 'rack' ? { o: true } : {}), ...extra });
  return { items: [...items, i], id };
}
