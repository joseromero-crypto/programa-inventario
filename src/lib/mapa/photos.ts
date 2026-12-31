// The 3D view's product photos: a packed copy (public/mapa-3d, scripts/fotos3d.py) plus, straight from Masterview, the
// ones that are new or whose link changed since it was packed.
import { supabase } from '../supabase';

/** Where a photo is: sheet, x, y, width, height, and the product's color for the sides of its box. */
export type Photo = [sheet: number, x: number, y: number, w: number, h: number, color: string];
export interface Photos { sheets: { size: number; load: () => Promise<HTMLImageElement | HTMLCanvasElement> }[]; photos: Map<string, Photo> }

interface Packed { size: number; sheets: number; photos: Record<string, [...Photo, mark: string]> }

const DIR = `${import.meta.env.BASE_URL}mapa-3d/`;
/** One sheet of 2048 px with places of 128 px. */
const LIVE_SIZE = 2048;
const CELL = 128;
export const MAX_LIVE = (LIVE_SIZE / CELL) ** 2;
const WAIT = 6000; // after this, the 3D opens with the photos that arrived

function loadImage(src: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((ok, no) => {
    const im = new Image();
    im.crossOrigin = 'anonymous';
    im.onload = () => ok(im);
    im.onerror = () => no(new Error(`No se pudo cargar ${src}`));
    signal?.addEventListener('abort', () => { im.src = ''; no(new Error('Tardó demasiado')); }, { once: true });
    im.src = src;
  });
}

/** The product inside a photo on white: its box, and its average color. Pure, tested. */
export function productIn(px: Uint8ClampedArray, w: number, h: number): { x: number; y: number; w: number; h: number; color: string } {
  let [x0, y0, x1, y1, n, r, g, b] = [w, h, -1, -1, 0, 0, 0, 0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = (y * w + x) * 4;
    const [R, G, B] = [px[k]!, px[k + 1]!, px[k + 2]!];
    if (R * 0.3 + G * 0.59 + B * 0.11 > 241) continue;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    n++; r += R; g += G; b += B;
  }
  const color = n ? `${[r, g, b].map((v) => Math.round(v / n).toString(16).padStart(2, '0')).join('')}` : 'cfd8d6';
  return x1 - x0 < 11 || y1 - y0 < 11 ? { x: 0, y: 0, w, h, color } : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, color };
}

/** Draws the photos on one sheet. One that fails keeps its packed photo, or stays a plain box. */
async function liveSheet(links: [string, string][], sheet: number): Promise<{ canvas: HTMLCanvasElement; photos: [string, Photo][] }> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = LIVE_SIZE;
  const out = canvas.getContext('2d')!;
  out.fillStyle = '#fff';
  out.fillRect(0, 0, LIVE_SIZE, LIVE_SIZE);
  const tmp = document.createElement('canvas');
  const g = tmp.getContext('2d', { willReadFrequently: true })!;
  const photos: [string, Photo][] = [];
  const signal = AbortSignal.timeout(WAIT);
  const queue = [...links];
  const worker = async () => {
    for (let next = queue.shift(); next && !signal.aborted; next = queue.shift()) {
      try {
        const im = await loadImage(next[1], signal);
        const z = Math.min(1, 300 / Math.max(im.width, im.height));
        tmp.width = Math.max(1, Math.round(im.width * z));
        tmp.height = Math.max(1, Math.round(im.height * z));
        g.fillStyle = '#fff';
        g.fillRect(0, 0, tmp.width, tmp.height);
        g.drawImage(im, 0, 0, tmp.width, tmp.height);
        const p = productIn(g.getImageData(0, 0, tmp.width, tmp.height).data, tmp.width, tmp.height);
        const fit = Math.min((CELL - 4) / p.w, (CELL - 4) / p.h);
        const [w, h] = [Math.max(4, Math.round(p.w * fit)), Math.max(4, Math.round(p.h * fit))];
        const [x, y] = [(photos.length % (LIVE_SIZE / CELL)) * CELL + 2, Math.floor(photos.length / (LIVE_SIZE / CELL)) * CELL + 2];
        out.drawImage(tmp, p.x, p.y, p.w, p.h, x, y, w, h);
        photos.push([next[0], [sheet, x, y, w, h, p.color]]);
      } catch (e) {
        console.error(`photo of ${next[0]}`, e);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return { canvas, photos };
}

let packed: Promise<Packed> | null = null;
const loadPacked = () => (packed ??= fetch(`${DIR}fotos.json`).then((r) => {
  if (!r.ok) throw new Error(`fotos.json: ${r.status}`);
  return r.json() as Promise<Packed>;
}).catch((e) => { packed = null; throw e; }));

/** skus: the ones on the map; no other photo is looked for in Masterview. */
export async function loadPhotos(skus: ReadonlySet<string>): Promise<Photos> {
  const base = await loadPacked();
  const out: Photos = {
    sheets: Array.from({ length: base.sheets }, (_, k) => ({ size: base.size, load: () => loadImage(`${DIR}fotos-${k + 1}.webp`) })),
    photos: new Map(Object.entries(base.photos).map(([sku, p]) => [sku, p.slice(0, 6) as Photo])),
  };
  try {
    const { data, error } = await supabase.rpc('ic_product_photos', { p_known: Object.fromEntries(Object.entries(base.photos).map(([sku, p]) => [sku, p[6]])) });
    if (error) throw new Error(error.message);
    const links = (data as [string, string][]).filter(([sku]) => skus.has(sku));
    if (links.length === 0) return out;
    if (links.length > MAX_LIVE) console.warn(`${links.length} new photos, ${MAX_LIVE} loaded: run scripts/fotos3d.py`);
    const live = await liveSheet(links.slice(0, MAX_LIVE), out.sheets.length);
    out.sheets.push({ size: LIVE_SIZE, load: async () => live.canvas });
    for (const [sku, p] of live.photos) out.photos.set(sku, p);
  } catch (e) {
    console.error('new photos', e); // the packed ones are enough to go on
  }
  return out;
}
