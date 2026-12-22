// One hub's Registro de inventario (Retool, the whole catalogue as CSV) → what ic_daily_load stores.
// Pure, Deno-safe, Vitest-tested. The file names neither its hub nor its day: whoever loads it says both,
// and here they are checked: the hub against the logins in "Registrado por", the day against the shelf life
// of every product (`fileDay`) or, without it, the dates in "Actualización confirmación". Anything wrong
// rejects the whole file; what can't be checked is asked back.
import { attribute, localDate, normalize, num, parseTs, text, type HubCfg, type LoginCfg, type RoleKey } from './ic_conf.ts';

/** RFC 4180: quotes, commas and line breaks inside quotes, CRLF, BOM. Blank lines are skipped. */
export function parseCsv(s: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    cell = '';
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
  };
  for (let i = s.charCodeAt(0) === 0xfeff ? 1 : 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (s[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n') endRow();
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) endRow();
  return rows;
}

export const COLUMNS = {
  sku: 'sku',
  barcode: 'Código de barras',
  login: 'Registrado por',
  event_ts: 'Actualización confirmación',
  qty_manual: 'Nro. de unidades [MANUAL]',
  qty_conf: 'Confirmación [MANUAL]',
  qty_auto: 'Final [AUTO]',
  qty_app: 'Inv. disponible app',
  delta: 'Delta (MANUAL - AUTO)',
  tiers: 'Tiers',
  kg_pz: 'Kg / Pz',
  notas: 'Notas',
  posicion: 'Posición armado',
  recepcion: 'Recepción',
  merma: 'Merma',
  pedidos: 'Pedidos (total)',
} as const;
type Field = keyof typeof COLUMNS;

/** The day the file is from, by its own rows: "Vida anaquel (min. fecha)" is that day + "(min. días)".
 *  Null when the columns aren't there or the rows don't agree. */
export function fileDay(header: string[], rows: string[][]): string | null {
  const names = header.map(normalize);
  const days = names.indexOf(normalize('Vida anaquel usuarios (min. días)'));
  const until = names.indexOf(normalize('Vida anaquel usuarios (min. fecha)'));
  if (days < 0 || until < 0) return null;
  const votes = new Map<string, number>();
  let n = 0;
  for (const r of rows) {
    const life = num(r[days]);
    const t = Date.parse(`${(r[until] ?? '').slice(0, 10)}T12:00:00Z`);
    if (life === null || Number.isNaN(t)) continue;
    const day = new Date(t - Math.round(life) * 86_400_000).toISOString().slice(0, 10);
    votes.set(day, (votes.get(day) ?? 0) + 1);
    n++;
  }
  const best = [...votes].sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= n * 0.95 ? best[0] : null;
}

export interface DailyEvent {
  sku: string; barcode: string | null; login: string; role_key: RoleKey; event_ts: string;
  qty_manual: number | null; qty_conf: number | null; qty_auto: number | null; qty_app: number | null; delta: number | null;
  categoria: string | null; tiers: string | null; kg_pz: string | null; notas: string | null; src_key: string;
}
/** Waste (Merma) explains part of the difference, so it isn't an inventory error. */
const withMerma = (delta: number | null, merma: number | null) => (delta === null ? null : r3(delta + (merma ?? 0)));

/** [sku, Final, Posición armado, Recepción, Merma, Pedidos] */
export type StockRow = [string, number | null, string | null, number | null, number | null, number | null];

/** What the file can't prove, for a person to confirm: whose it is, its day, or that it is complete. */
export type Doubt = 'hub' | 'date' | 'rows';

export interface DailyFile {
  rows: number;
  events: DailyEvent[];
  stock: StockRow[];
  doubts: { code: Doubt; text: string }[];
}

export interface DailyInput {
  csv: string;
  hub: HubCfg;
  date: string; // 'YYYY-MM-DD'
  hubs: HubCfg[];
  logins: LoginCfg[];
  /** SKU → category as the Sheet writes it ('3. Graneles y abarrotes'…), for logins shared by category. */
  categories: Map<string, string>;
  /** Products in the hub's current stock; 0 = first file. */
  currentRows: number;
}

/** Masterview's assembly category, in the Sheet's words: what ic_logins.category_map uses. */
export function sheetCategory(assembly: string | null | undefined): string | null {
  const v = normalize(String(assembly ?? ''));
  return v === 'frutas y verduras' ? '1. FyV' : v === 'carnes' ? '2. Carnes' : v === 'abarrotes' ? '3. Graneles y abarrotes' : null;
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export const dayText = (ymd: string): string => `${Number(ymd.slice(8, 10))} ${MONTHS[Number(ymd.slice(5, 7)) - 1]}`;
const r3 = (n: number | null) => (n === null ? null : Math.round(n * 1000) / 1000);

export function parseDaily(a: DailyInput): DailyFile | { error: string } {
  const [header, ...rows] = parseCsv(a.csv);
  if (!header || header.length < 2) return { error: 'El archivo no es un CSV de Registro de inventario.' };
  const pos = new Map<string, number>();
  header.forEach((h, i) => {
    const k = normalize(h);
    if (k && !pos.has(k)) pos.set(k, i);
  });
  const missing = Object.values(COLUMNS).filter((c) => !pos.has(normalize(c)));
  if (missing.length) return { error: `Al archivo le faltan columnas: ${missing.join(', ')}.` };
  if (rows.length === 0) return { error: 'El archivo no tiene productos.' };
  const broken = rows.findIndex((r) => r.length !== header.length);
  if (broken >= 0) return { error: `El archivo está incompleto o dañado: la fila ${broken + 2} no tiene todas sus columnas. Descárgalo de nuevo.` };
  const at = Object.fromEntries((Object.keys(COLUMNS) as Field[]).map((f) => [f, pos.get(normalize(COLUMNS[f]))!])) as Record<Field, number>;

  // ── whose file it is ──
  const hubOf = new Map(a.logins.map((l) => [l.login.toLowerCase(), l.hub_slug]));
  const perHub = new Map<string, number>();
  for (const r of rows) {
    const login = text(r[at.login])?.toLowerCase();
    const h = login && (hubOf.get(login) ?? hubOf.get(login.split('@')[0]!));
    if (h) perHub.set(h, (perHub.get(h) ?? 0) + 1);
  }
  const owner = [...perHub].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;
  if (owner !== null && owner !== a.hub.hub_slug) {
    const name = a.hubs.find((h) => h.hub_slug === owner)?.display_name ?? owner;
    return { error: `Este archivo es de ${name}, no de ${a.hub.display_name}.` };
  }

  // ── products and confirmations ──
  const own = a.logins.filter((l) => l.hub_slug === a.hub.hub_slug);
  const events = new Map<string, DailyEvent>();
  const stock = new Map<string, StockRow>();
  const days = new Set<string>();
  for (const [i, r] of rows.entries()) {
    const get = (f: Field) => text(r[at[f]]);
    const sku = get('sku');
    if (!sku) return { error: `La fila ${i + 2} no tiene SKU.` };
    const qty = r3(num(r[at.qty_auto]));
    stock.set(sku, [sku, qty, get('posicion'), r3(num(r[at.recepcion])), r3(num(r[at.merma])), r3(num(r[at.pedidos]))]);
    const login = get('login')?.toLowerCase();
    if (!login) continue;
    const ts = parseTs(get('event_ts'));
    if (!ts) return { error: `La confirmación de ${sku} (fila ${i + 2}) no tiene una fecha válida.` };
    days.add(localDate(ts));
    const event_ts = ts.toISOString();
    const categoria = a.categories.get(sku) ?? null;
    const src_key = `${a.hub.hub_slug}|${sku}|${event_ts}`;
    events.set(src_key, {
      sku, barcode: get('barcode'), login, event_ts, categoria, src_key,
      role_key: attribute(login, null, categoria, ts, own, a.hub.turno_split),
      qty_manual: r3(num(r[at.qty_manual])), qty_conf: r3(num(r[at.qty_conf])), qty_auto: qty, qty_app: r3(num(r[at.qty_app])), delta: withMerma(num(r[at.delta]), num(r[at.merma])),
      tiers: get('tiers'), kg_pz: get('kg_pz'), notas: get('notas'),
    });
  }
  const own_day = fileDay(header, rows);
  if (own_day && own_day !== a.date) return { error: `Los datos del archivo son del ${dayText(own_day)}, no del ${dayText(a.date)}. Descárgalo de nuevo cuando la tabla termine de cargar.` };
  // Retool lets people save a day's inventory later (the next morning, or days after): still that day's.
  // Only a file that proves its own day can have them, and never from before that day.
  const other = [...days].filter((d) => (own_day ? d < a.date : d !== a.date)).sort();
  if (other.length) {
    const list = other.map(dayText).join(', ');
    return { error: days.has(a.date) ? `El archivo también trae confirmaciones del ${list}. Descárgalo solo con los datos del ${dayText(a.date)}.` : `Las confirmaciones del archivo son del ${list}, no del ${dayText(a.date)}. Cambia la fecha de los datos o elige otro archivo.` };
  }

  const doubts: DailyFile['doubts'] = [];
  if (owner === null) doubts.push({ code: 'hub', text: `Ninguna confirmación del archivo es de una cuenta conocida. ¿Es de ${a.hub.display_name}?` });
  if (days.size === 0 && !own_day) doubts.push({ code: 'date', text: `El archivo no tiene confirmaciones. ¿Los datos son del ${dayText(a.date)}?` });
  if (stock.size < a.currentRows / 2) doubts.push({ code: 'rows', text: `El archivo trae ${stock.size} productos y el hub tiene ${a.currentRows}. ¿Está completo, sin filtros?` });
  return { rows: rows.length, events: [...events.values()], stock: [...stock.values()], doubts };
}
