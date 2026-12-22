// ic-daily's request handling, without Deno or supabase-js (the same code runs in the tests).
// One request = one file: the CSV as the body, ?hub=…&date=YYYY-MM-DD, and &confirm=hub,date,rows for
// what a person already confirmed. Two ways in: the admin PIN (upload screen) or the ingest secret
// (automatic task). The original goes to the private bucket first, then everything else in one transaction.
import { json, secretMatches } from './auth.ts';
import { parseDaily, sheetCategory } from './daily_file.ts';
import type { HubCfg, LoginCfg } from './ic_conf.ts';

export const MAX_BYTES = 15_000_000;

export interface DailyDeps {
  adminPin: string | undefined;
  ingestSecret: string | undefined;
  today: string; // Monterrey date
  /** Every active hub takes files, also the ones without a plan in the app (CH Guadalupe). */
  config: () => Promise<{ hubs: (HubCfg & { active: boolean })[]; logins: LoginCfg[] }>;
  currentRows: (hub: string) => Promise<number>;
  /** [sku, assembly category]: only read for hubs with a login shared by category. */
  categories: () => Promise<[string, string | null][]>;
  saveOriginal: (path: string, bytes: Uint8Array) => Promise<void>;
  load: (p: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

export interface DailyRequest { params: URLSearchParams; body: Uint8Array; pin: string | null; secret: string | null }

export async function handleDaily(req: DailyRequest, deps: DailyDeps, headers: Record<string, string> = {}): Promise<Response> {
  const err = (error: string, status: number, extra: Record<string, unknown> = {}) => json({ error, ...extra }, status, headers);
  const auto = await secretMatches(req.secret, deps.ingestSecret);
  if (!auto && !(await secretMatches(req.pin, deps.adminPin))) return err('PIN incorrecto', 401);

  const date = req.params.get('date') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T12:00:00Z`)) || new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) !== date) return err('Falta la fecha de los datos.', 400);
  if (date > deps.today) return err('La fecha de los datos no puede ser futura.', 400);
  if (req.body.length === 0) return err('El archivo está vacío.', 400);
  if (req.body.length > MAX_BYTES) return err('El archivo es demasiado grande para ser un Registro de inventario.', 413);
  let csv: string;
  try {
    csv = new TextDecoder('utf-8', { fatal: true }).decode(req.body);
  } catch {
    return err('El archivo no es un CSV. Descárgalo de Retool sin abrirlo ni guardarlo en Excel.', 422);
  }

  try {
    const { hubs, logins } = await deps.config();
    const hub = hubs.find((h) => h.hub_slug === req.params.get('hub') && h.active);
    if (!hub) return err('Hub desconocido.', 400);
    const byCategory = logins.some((l) => l.hub_slug === hub.hub_slug && l.assign === 'by_category');
    const [currentRows, cats] = await Promise.all([deps.currentRows(hub.hub_slug), byCategory ? deps.categories() : []]);
    const categories = new Map(cats.flatMap(([sku, c]): [string, string][] => {
      const v = sheetCategory(c);
      return v ? [[sku, v]] : [];
    }));
    const f = parseDaily({ csv, hub, date, hubs, logins, categories, currentRows });
    if ('error' in f) return err(f.error, 422);
    const confirmed = new Set((req.params.get('confirm') ?? '').split(','));
    const doubts = f.doubts.filter((d) => !confirmed.has(d.code));
    if (doubts.length) return err(doubts.map((d) => d.text).join(' '), 409, { confirm: doubts.map((d) => d.code) });

    const file_path = `${hub.hub_slug}/${date}.csv.gz`;
    await deps.saveOriginal(file_path, req.body);
    return json(await deps.load({ hub_slug: hub.hub_slug, local_date: date, route: auto ? 'auto' : 'upload', rows_in: f.rows, file_path, events: f.events, stock: f.stock }), 200, headers);
  } catch (e) {
    console.error('ic-daily', (e as Error).message);
    return err('No se pudo guardar el archivo. No se cambió nada en la base; intenta de nuevo.', 500);
  }
}
