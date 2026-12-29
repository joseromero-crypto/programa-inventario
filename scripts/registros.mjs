// Daily Registro de inventario → ic-daily, without the upload screen. Used by the morning task
// (docs/registro-diario-tarea.md), which only sets Retool's filters and clicks download.
//
//   node scripts/registros.mjs pendientes [--desde YYYY-MM-DD]   what is missing, newest day first
//   node scripts/registros.mjs subir <hub_slug> <YYYY-MM-DD>     sends the CSV just downloaded
//   node scripts/registros.mjs recepcion pendientes              Registro de recepción: what is missing, at most 16
//   node scripts/registros.mjs recepcion <hub_slug> <YYYY-MM-DD> sends the «Registro de recepción» just downloaded (see below)
//   node scripts/registros.mjs historico [hub_slug] [--rehacer]  saves the days' results for Histórico
//
//   node scripts/registros.mjs ciclo [--ver]                     the next cycle of each hub (see below); --ver saves nothing
//
// `ciclo` runs last, every day: from the Friday before a hub's cycle ends it saves the next plan as a draft, and on Sunday (or
// the first day after, if the computer was off) it activates it. The rules are cycleStep in src/lib/plan/next.ts.
// `subir` also saves the hub's results (historico). If that fails the file stays loaded and the next run saves them.
// --rehacer recalculates the days already final too, with today's sorting: only when Jose asks.
// `subir` takes the newest "table-data*.csv" of Downloads, only if it is under 3 minutes old, moves it to
// ~/Downloads/registros-inventario/<day>/<hub>.csv and sends it. "<hub>.ok" next to it = loaded. If sending
// failed, running it again reuses the moved file. The server checks hub, day and columns; when it has a
// doubt (409) a person answers it in Administración › Archivos, and "<hub>.revisar" stops it being tried again.
// One exception: a day nobody confirmed (weekends) can't prove its hub or its day by logins. Then the file's stock
// has to match that hub's closest loaded file far better than any other hub's (`sameHub`), or it waits for a person.
// The CSVs stay 14 days: the originals are also in the private bucket ic-registros.
//
// `recepcion` (Jose, 2026-12-29) is for mh-recibo, not for this app: which supplier orders each hub uploaded by CSV and which it
// typed. Only the rows with an entrada go to its Edge Function rec-recepcion (table rec_recepcion), with the user name without
// @calii.com. The whole CSV stays 14 days in ~/Downloads/registros-recepcion/<day>/<hub>.csv. That file names no hub or day, so
// both are checked here first (`receptionCheck`); nothing doubtful is sent.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = join(import.meta.dirname, '..');
const DOWNLOADS = join(homedir(), 'Downloads');
const DIR = join(DOWNLOADS, 'registros-inventario');
const REC_DIR = join(DOWNLOADS, 'registros-recepcion');
const REC_START = '2026-12-22'; // first day the hubs upload by CSV
const REC_MAX = 16; // files per run: yesterday's 8, and 8 older ones while catching up
const LOOK_BACK = 21; // days
const KEEP_DAYS = 14;
const START = '2026-12-07'; // Semana 1 of the hubs' programs: nothing before it is used
const FRESH_MS = 3 * 60_000;

const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '') && !Number.isNaN(Date.parse(`${d}T12:00:00Z`));
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (d) => new Date(`${d}T12:00:00Z`).getUTCDay() || 7;

/** Every day from `from` to yesterday whose file isn't loaded, newest first. Weekends too (Jose). Pure. */
export function missing(hubs, from, today, loaded) {
  const out = [];
  for (let d = addDays(today, -1); d >= from; d = addDays(d, -1)) {
    for (const h of hubs) if (!loaded(h.hub_slug, d)) out.push({ hub: h.hub_slug, name: h.display_name, day: d });
  }
  return out;
}

/** The CSV just downloaded: the newest one, if it's recent. Pure. */
export function justDownloaded(files, now) {
  const f = files.filter((x) => /^table-data.*\.csv$/.test(x.name)).sort((a, b) => b.at - a.at)[0];
  return f && now - f.at < FRESH_MS ? f.name : null;
}

/** sku → "Final [AUTO]" of a Registro CSV. */
export function stockOf(csv) {
  const [head, ...rows] = parseCsv(csv);
  const s = head.findIndex((h) => h.replace(/^\uFEFF/, '').trim() === 'sku');
  const q = head.findIndex((h) => h.trim() === 'Final [AUTO]');
  return new Map(rows.filter((r) => r[s]).map((r) => [r[s].trim(), (r[q] ?? '').trim() || '0']));
}

/** Share of the products with stock in either file that have the same stock in both. */
export function likeness(a, b) {
  let n = 0;
  let same = 0;
  for (const [sku, q] of a) {
    const r = b.get(sku);
    if (r === undefined || (q === '0' && r === '0')) continue;
    n++;
    if (q === r) same++;
  }
  return n ? same / n : 0;
}

/** Is it `hub`'s file? refs: hub → the stock of its closest loaded file. Its own has to be 0.5+ and 0.3 above every other. Pure.
 *  Measured 2026-12-21: Cumbres Dec 17 vs Dec 18 = 0.83; vs the other six hubs' Dec 18 = 0.06–0.15. */
export function sameHub(stock, hub, refs) {
  const own = refs.get(hub);
  if (!own) return { ok: false, why: 'no hay otro archivo del hub para comparar' };
  const mine = likeness(stock, own);
  const best = Math.max(0, ...[...refs].filter(([h]) => h !== hub).map(([, r]) => likeness(stock, r)));
  return { ok: mine >= 0.5 && mine - best >= 0.3, why: `stock igual al de su archivo más cercano en ${Math.round(mine * 100)}%, al de otro hub en ${Math.round(best * 100)}% como máximo` };
}

/** Rows of a CSV as objects by header. */
function records(csv) {
  const [head, ...rows] = parseCsv(csv.replace(/^\uFEFF/, ''));
  const names = head.map((h) => (h.trim() === 'SKU' ? 'sku' : h.trim())); // Retool wrote «sku» until Dec 2026, «SKU» after
  return rows.map((r) => Object.fromEntries(names.map((n, i) => [n, (r[i] ?? '').trim()])));
}

const REC_COLUMNS = ['Producto', 'Código de barras', 'sku', 'Kg/Pz', 'Actualización recepción', 'Registrado por', 'ID órden compra', 'Recepción (kg o pz)', 'Actualización envío', 'Posición armado'];

/** A «Registro de recepción» CSV → its rows with an entrada: [producto, codigo, sku, cantidad, Kg|Pz, entrada, por, csv|mano|'', oc, envio 0|1].
 *  A CSV upload leaves the receiver's name or position, typing leaves an e-mail (kept without its domain). Pure. */
export function receptionRows(csv) {
  const all = records(csv);
  const missingCol = REC_COLUMNS.find((c) => !all[0] || !(c in all[0]));
  if (missingCol) throw new Error(`No es un Registro de recepción: falta la columna «${missingCol}».`);
  return all.filter((r) => r['Actualización recepción']).map((r) => {
    const who = r['Registrado por'];
    return [r.Producto, r['Código de barras'], r.sku, Number(r['Recepción (kg o pz)']) || 0, /^kg$/i.test(r['Kg/Pz']) ? 'Kg' : 'Pz', r['Actualización recepción'],
      who.replace(/@.*$/, ''), !who ? '' : who.includes('@') ? 'mano' : 'csv', r['ID órden compra'], r['Actualización envío'] ? 1 : 0];
  });
}

/** sku → shelf («Posición armado»): every hub has its own, so it tells whose file it is. */
export const shelvesOf = (csv) => new Map(records(csv).filter((r) => r.sku && r['Posición armado']).map((r) => [r.sku, r['Posición armado']]));

/** Every entrada of a Registro de inventario or recepción, as "sku time": both show the same time for the same entrada. */
export const entriesOf = (csv) => new Set(records(csv).filter((r) => r['Actualización recepción']).map((r) => `${r.sku} ${r['Actualización recepción'].slice(0, 19)}`));

/** Is this «Registro de recepción» of `hub` and `day`? The file doesn't say. shelves: hub → shelves of its inventory file; entries: the
 *  entradas of the hub's inventory of that day. Hub: its shelves (own 0.99, others 0.00, measured 2026-12-29). Day: nothing is entered
 *  before the day it was asked for (later is normal), and what was entered that day is in that day's inventory. → '' or why not. Pure. */
export function receptionCheck(csv, hub, day, shelves, entries) {
  const own = shelves.get(hub);
  if (!own) return 'no hay un Registro de inventario del hub para comparar';
  const mine = shelvesOf(csv);
  const same = likeness(mine, own);
  const best = Math.max(0, ...[...shelves].filter(([h]) => h !== hub).map(([, r]) => likeness(mine, r)));
  if (same < 0.5 || same - best < 0.3) return `las posiciones no son las del hub (${Math.round(same * 100)}% iguales, otro hub ${Math.round(best * 100)}%): revisa el filtro Hub`;
  if (mine.size < own.size * 0.8) return `solo trae ${mine.size} de ${own.size} productos: Categoría y Proveedor deben estar en Todos y Buscar vacío`;
  const mineIn = [...entriesOf(csv)];
  const before = mineIn.filter((e) => e.split(' ').at(-1).slice(0, 10) < day).length;
  if (before > mineIn.length * 0.05) return `${before} de ${mineIn.length} entradas son de antes del ${day}: revisa la fecha`;
  if (entries.size >= 10 && !mineIn.some((e) => entries.has(e))) return `ninguna entrada coincide con las ${entries.size} del Registro de inventario del ${day}: revisa la fecha y que Categoría esté en Todos`;
  return '';
}

/** Minimal CSV reader (quotes, commas and line breaks inside quotes). */
function parseCsv(s) {
  const rows = [[]];
  let f = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { rows.at(-1).push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      rows.at(-1).push(f); f = ''; rows.push([]);
    } else f += c;
  }
  rows.at(-1).push(f);
  return rows.filter((r) => r.length > 1 || r[0] !== '');
}

/** Each hub's loaded file closest to `day`, within a week before or after (missing days load newest first). */
function references(day, read = stockOf, near = []) {
  const refs = new Map();
  for (const n of [...near, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [-i, i])) {
    const d = addDays(day, n);
    if (!existsSync(join(DIR, d))) continue;
    for (const f of readdirSync(join(DIR, d))) {
      const hub = f.replace(/\.csv$/, '');
      if (f.endsWith('.csv') && !refs.has(hub) && existsSync(join(DIR, d, `${hub}.ok`))) refs.set(hub, read(readFileSync(join(DIR, d, f), 'utf8')));
    }
  }
  return refs;
}

/** Loaded files older than KEEP_DAYS lose their CSV; the .ok stays so they aren't asked for again. */
function prune(dir = DIR) {
  if (!existsSync(dir)) return;
  const limit = addDays(today(), -KEEP_DAYS);
  for (const d of readdirSync(dir)) {
    if (!isDay(d) || d >= limit) continue;
    for (const f of readdirSync(join(dir, d))) if (f.endsWith('.csv') && existsSync(join(dir, d, f.replace(/csv$/, 'ok')))) rmSync(join(dir, d, f));
  }
}

function env(file, key) {
  const line = readFileSync(join(ROOT, file), 'utf8').split('\n').find((l) => l.startsWith(`${key}=`));
  if (!line) throw new Error(`Falta ${key} en ${file}`);
  return line.slice(key.length + 1).trim().replace(/^["']|["']$/g, '');
}

/** Every active hub, also the ones without a plan in the app (CH Guadalupe). */
async function hubs() {
  const key = env('.env.local', 'VITE_SUPABASE_PUBLISHABLE_KEY');
  const res = await fetch(`${env('.env.local', 'VITE_SUPABASE_URL')}/rest/v1/ic_hub_config?select=hub_slug,display_name,workdays,in_plan&active=eq.true&order=sort_order`, { headers: { apikey: key }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`No se pudo leer la lista de hubs (${res.status})`);
  return res.json();
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Monterrey' }).format(new Date());

async function pendientes(from) {
  const list = missing(await hubs(), from ?? [START, addDays(today(), -LOOK_BACK)].sort()[1], today(), (h, d) => ['ok', 'revisar'].some((x) => existsSync(join(DIR, d, `${h}.${x}`))));
  console.log(list.length ? list.map((x) => `${x.day}  ${x.hub}  (${x.name})`).join('\n') : 'Nada pendiente.');
}

const headerOf = (path) => readFileSync(path, 'utf8').split('\n', 1)[0];
export const isReception = (head) => head.includes('ID órden compra') && head.includes('Actualización recepción');
export const isInventory = (head) => head.includes('Final [AUTO]');

/** Moves the CSV just downloaded to <dir>/<day>/<hub>.csv (or reuses the one already there) and returns its path. */
async function take(dir, hub, day, mine) {
  if (!isDay(day) || day >= today()) throw new Error('El día debe ser anterior a hoy, como 2026-12-18.');
  if (!(await hubs()).some((h) => h.hub_slug === hub)) throw new Error(`Hub desconocido: ${hub}`);
  const to = join(dir, day, `${hub}.csv`);
  // Jose may be downloading other Retool tables at the same moment, with the same file name: only one with the right columns is ours
  const name = justDownloaded(readdirSync(DOWNLOADS).filter((n) => /^table-data.*\.csv$/.test(n)).map((n) => ({ name: n, at: statSync(join(DOWNLOADS, n)).mtimeMs }))
    .filter((f) => Date.now() - f.at < FRESH_MS && mine(headerOf(join(DOWNLOADS, f.name)))), Date.now());
  if (name) {
    mkdirSync(join(dir, day), { recursive: true });
    renameSync(join(DOWNLOADS, name), to);
  } else if (!existsSync(to)) throw new Error('No hay un CSV recién descargado: la descarga no ocurrió.');
  return to;
}

async function recepcionPendientes() {
  const from = [REC_START, addDays(today(), 1 - KEEP_DAYS)].sort()[1];
  // Needs that day's inventory file to be checked against; a day with no entradas at all has nothing to read
  const skip = (h, d) => {
    if (existsSync(join(REC_DIR, d, `${h}.ok`))) return true;
    const inv = join(DIR, d, `${h}.csv`);
    return !existsSync(inv) || !existsSync(inv.replace(/csv$/, 'ok')) || !entriesOf(readFileSync(inv, 'utf8')).size;
  };
  const list = missing(await hubs(), from, today(), skip);
  console.log(list.length ? list.slice(0, REC_MAX).map((x) => `${x.day}  ${x.hub}  (${x.name})`).join('\n') : 'Nada pendiente.');
  if (list.length > REC_MAX) console.log(`(${list.length - REC_MAX} más, para los próximos días)`);
}

async function recepcion(hub, day) {
  const to = await take(REC_DIR, hub, day, isReception);
  const csv = readFileSync(to, 'utf8');
  const inv = join(DIR, day, `${hub}.csv`);
  if (!existsSync(inv)) throw new Error(`RECHAZADO ${hub} ${day}: falta su Registro de inventario de ese día para comprobarlo.`);
  let filas;
  try {
    filas = receptionRows(csv);
    const why = receptionCheck(csv, hub, day, references(day, shelvesOf, [0]), entriesOf(readFileSync(inv, 'utf8')));
    if (why) throw new Error(why);
  } catch (e) {
    renameSync(to, to.replace(/csv$/, `rechazado-${Date.now()}.csv`)); // kept, but not reused by the retry
    throw new Error(`RECHAZADO ${hub} ${day}: ${e.message}`);
  }
  const res = await fetch(`${env('.env.local', 'VITE_SUPABASE_URL')}/functions/v1/rec-recepcion`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-ingest-secret': env('.env.secrets.local', 'INGEST_SECRET') }, body: JSON.stringify({ hub, fecha: day, filas }), signal: AbortSignal.timeout(60_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`RECHAZADO ${hub} ${day} (${res.status}): ${data.error ?? 'sin detalle'}`);
  writeFileSync(to.replace(/csv$/, 'ok'), `${JSON.stringify(data)}\n`);
  const via = (v) => filas.filter((f) => f[7] === v && !f[9]).length;
  console.log(`CARGADO ${hub} ${day}: ${filas.length} entradas (de proveedor: ${via('csv')} por CSV, ${via('mano')} a mano)`);
  prune(REC_DIR);
}

async function subir(hub, day) {
  const to = await take(DIR, hub, day, isInventory);
  const send = async (confirm) => {
    const res = await fetch(`${env('.env.local', 'VITE_SUPABASE_URL')}/functions/v1/ic-daily?hub=${hub}&date=${day}${confirm ? `&confirm=${confirm}` : ''}`, {
      method: 'POST', headers: { 'content-type': 'text/csv', 'x-ingest-secret': env('.env.secrets.local', 'INGEST_SECRET') }, body: readFileSync(to), signal: AbortSignal.timeout(90_000),
    });
    return [res, await res.json().catch(() => ({}))];
  };
  let [res, data] = await send(null);
  let how = '';
  if (res.status === 409 && Array.isArray(data.confirm) && data.confirm.every((c) => c === 'hub' || c === 'date')) {
    const check = sameHub(stockOf(readFileSync(to, 'utf8')), hub, references(day));
    if (check.ok) {
      [res, data] = await send(data.confirm.join(','));
      how = ` (sin confirmaciones; hub reconocido por su stock: ${check.why})`;
    } else data.error = `${data.error} No se pudo comprobar por el stock: ${check.why}.`;
  }
  if (res.status === 409) {
    writeFileSync(to.replace(/csv$/, 'revisar'), `${data.error}\n`);
    throw new Error(`REVISAR A MANO ${hub} ${day}: ${data.error} Archivo: ${to}`);
  }
  if (!res.ok) throw new Error(`RECHAZADO ${hub} ${day} (${res.status}): ${data.error ?? 'sin detalle'}`);
  writeFileSync(to.replace(/csv$/, 'ok'), `${JSON.stringify(data)}\n`);
  console.log(`CARGADO ${hub} ${day}${how}: ${JSON.stringify(data)}`);
  await historico([hub], false).catch((e) => console.log(`Histórico sin guardar (se reintenta en la siguiente carga): ${e.message}`));
  prune();
}

/** The app's own code, loaded through Vite. Close it when done. */
async function appCode() {
  const { createServer } = await import('vite');
  return createServer({ root: ROOT, configFile: false, appType: 'custom', logLevel: 'error', cacheDir: join(tmpdir(), 'inventario-conf-vite'), server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } });
}

const post = async (fn, body) => {
  const res = await fetch(`${env('.env.local', 'VITE_SUPABASE_URL')}/functions/v1/${fn}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-ingest-secret': env('.env.secrets.local', 'INGEST_SECRET') }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? data.message ?? `Error ${res.status}`);
  return data;
};

/** Prepares and starts each hub's next cycle. A hub that fails doesn't stop the others. */
async function ciclo(list, look) {
  const vite = await appCode();
  try {
    const [{ buildDraft, cycleStep, lastDayOf }, { fetchPlanHeads }] = await Promise.all(['/src/lib/plan/next.ts', '/src/lib/plan/store.ts'].map((f) => vite.ssrLoadModule(f)));
    const day = today();
    const done = await Promise.allSettled(list.map(async (hub) => {
      const { active, draft } = await fetchPlanHeads(hub);
      let step = cycleStep(active, draft, day);
      if (step === 'wait' && !look) return `CICLO ${hub}: ${active ? `nada que hacer; el ciclo ${active.cycle_no} termina el ${lastDayOf(active)}` : 'sin plan activo'}`;
      const out = [];
      if (step === 'prepare' || look) {
        const { payload, problem } = await buildDraft(hub, active, day);
        if (problem) throw new Error(problem);
        const n = payload.slots.reduce((t, s) => t + s.items.length, 0);
        if (look) return `VER ${hub}: hoy toca «${step}»; el plan empezaría el ${payload.cycle_start} con ${n} visitas. No se guardó nada.`;
        const saved = await post('ic-cycle', { action: 'save', plan: payload });
        out.push(`borrador del ciclo ${saved.cycle_no} guardado (empieza el ${payload.cycle_start}, ${n} visitas)`);
        if (day >= lastDayOf(active)) step = 'activate';
      }
      if (step === 'activate') {
        await post('ic-cycle', { action: 'activate', hub_slug: hub });
        out.push('plan activado');
      }
      return `CICLO ${hub}: ${out.join('; ')}`;
    }));
    done.forEach((r, i) => console.log(r.status === 'fulfilled' ? r.value : `CICLO FALLÓ ${list[i]}: ${r.reason.message}`));
    if (done.some((r) => r.status === 'rejected')) process.exitCode = 1;
  } finally {
    await vite.close();
  }
}

/** The results are calculated by the app's own code, loaded through Vite, and saved by ic-history. */
async function historico(list, force) {
  const vite = await appCode();
  const failed = [];
  try {
    const { buildHistory } = await vite.ssrLoadModule('/src/lib/historico/save.ts');
    for (const hub of list) {
      try {
        for (const p of await buildHistory(hub, force)) {
          const data = await post('ic-history', p);
          console.log(`HISTÓRICO ${hub} ciclo ${p.cycle_no}: ${data.days} días guardados, ${data.final} definitivos`);
        }
      } catch (e) {
        failed.push(`${hub}: ${e.message}`);
      }
    }
  } finally {
    await vite.close();
  }
  if (failed.length) throw new Error(failed.join('\n'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, a, b] = process.argv.slice(2);
  try {
    if (cmd === 'pendientes' && (a === undefined || (a === '--desde' && isDay(b)))) await pendientes(b);
    else if (cmd === 'subir' && a && b) await subir(a, b);
    else if (cmd === 'recepcion' && a === 'pendientes') await recepcionPendientes();
    else if (cmd === 'recepcion' && a && b) await recepcion(a, b);
    else if (cmd === 'historico') {
      const rest = process.argv.slice(3);
      const all = (await hubs()).map((h) => h.hub_slug);
      const wanted = rest.filter((x) => x !== '--rehacer');
      if (wanted.length > 1 || wanted.some((x) => !all.includes(x))) throw new Error(`Hub desconocido: ${wanted.join(' ')}`);
      await historico(wanted.length ? wanted : all, rest.includes('--rehacer'));
    } else if (cmd === 'ciclo' && (a === undefined || a === '--ver')) await ciclo((await hubs()).filter((h) => h.in_plan).map((h) => h.hub_slug), a === '--ver');
    else throw new Error('Uso: registros.mjs pendientes [--desde YYYY-MM-DD] | subir <hub_slug> <YYYY-MM-DD> | recepcion pendientes | recepcion <hub_slug> <YYYY-MM-DD> | historico [hub_slug] [--rehacer] | ciclo [--ver]');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
