// Daily Registro de inventario → ic-daily, without the upload screen. Used by the morning task
// (docs/registro-diario-tarea.md), which only sets Retool's filters and clicks download.
//
//   node scripts/registros.mjs pendientes [--desde YYYY-MM-DD]   what is missing, newest day first
//   node scripts/registros.mjs subir <hub_slug> <YYYY-MM-DD>     sends the CSV just downloaded
//
// `subir` takes the newest "table-data*.csv" of Downloads, only if it is under 3 minutes old, moves it to
// ~/Downloads/registros-inventario/<day>/<hub>.csv and sends it. "<hub>.ok" next to it = loaded. If sending
// failed, running it again reuses the moved file. The server checks hub, day and columns; when it has a
// doubt (409) a person has to answer it in Administración › Archivos: this never confirms on its own, and
// leaves "<hub>.revisar" so it isn't tried again.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = join(import.meta.dirname, '..');
const DOWNLOADS = join(homedir(), 'Downloads');
const DIR = join(DOWNLOADS, 'registros-inventario');
const LOOK_BACK = 21; // days
const START = '2026-12-07'; // Semana 1 of the hubs' programs: nothing before it is used
const FRESH_MS = 3 * 60_000;

const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '') && !Number.isNaN(Date.parse(`${d}T12:00:00Z`));
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (d) => new Date(`${d}T12:00:00Z`).getUTCDay() || 7;

/** Every workday from `from` to yesterday whose file isn't loaded. Pure. */
export function missing(hubs, from, today, loaded) {
  const out = [];
  for (let d = addDays(today, -1); d >= from; d = addDays(d, -1)) {
    for (const h of hubs) if (h.workdays.includes(weekday(d)) && !loaded(h.hub_slug, d)) out.push({ hub: h.hub_slug, name: h.display_name, day: d });
  }
  return out;
}

/** The CSV just downloaded: the newest one, if it's recent. Pure. */
export function justDownloaded(files, now) {
  const f = files.filter((x) => /^table-data.*\.csv$/.test(x.name)).sort((a, b) => b.at - a.at)[0];
  return f && now - f.at < FRESH_MS ? f.name : null;
}

function env(file, key) {
  const line = readFileSync(join(ROOT, file), 'utf8').split('\n').find((l) => l.startsWith(`${key}=`));
  if (!line) throw new Error(`Falta ${key} en ${file}`);
  return line.slice(key.length + 1).trim().replace(/^["']|["']$/g, '');
}

async function hubs() {
  const key = env('.env.local', 'VITE_SUPABASE_PUBLISHABLE_KEY');
  const res = await fetch(`${env('.env.local', 'VITE_SUPABASE_URL')}/rest/v1/ic_hub_config?select=hub_slug,display_name,workdays&in_plan=eq.true&order=sort_order`, { headers: { apikey: key }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`No se pudo leer la lista de hubs (${res.status})`);
  return res.json();
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Monterrey' }).format(new Date());

async function pendientes(from) {
  const list = missing(await hubs(), from ?? [START, addDays(today(), -LOOK_BACK)].sort()[1], today(), (h, d) => ['ok', 'revisar'].some((x) => existsSync(join(DIR, d, `${h}.${x}`))));
  console.log(list.length ? list.map((x) => `${x.day}  ${x.hub}  (${x.name})`).join('\n') : 'Nada pendiente.');
}

async function subir(hub, day) {
  if (!isDay(day) || day >= today()) throw new Error('El día debe ser anterior a hoy, como 2026-12-18.');
  if (!(await hubs()).some((h) => h.hub_slug === hub)) throw new Error(`Hub desconocido: ${hub}`);
  const to = join(DIR, day, `${hub}.csv`);
  const name = justDownloaded(readdirSync(DOWNLOADS).map((n) => ({ name: n, at: statSync(join(DOWNLOADS, n)).mtimeMs })), Date.now());
  if (name) {
    mkdirSync(join(DIR, day), { recursive: true });
    renameSync(join(DOWNLOADS, name), to);
  } else if (!existsSync(to)) throw new Error('No hay un CSV recién descargado: la descarga no ocurrió.');
  const res = await fetch(`${env('.env.local', 'VITE_SUPABASE_URL')}/functions/v1/ic-daily?hub=${hub}&date=${day}`, {
    method: 'POST', headers: { 'content-type': 'text/csv', 'x-ingest-secret': env('.env.secrets.local', 'INGEST_SECRET') }, body: readFileSync(to), signal: AbortSignal.timeout(90_000),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 409) {
    writeFileSync(to.replace(/csv$/, 'revisar'), `${data.error}\n`);
    throw new Error(`REVISAR A MANO ${hub} ${day}: ${data.error} Archivo: ${to}`);
  }
  if (!res.ok) throw new Error(`RECHAZADO ${hub} ${day} (${res.status}): ${data.error ?? 'sin detalle'}`);
  writeFileSync(to.replace(/csv$/, 'ok'), `${JSON.stringify(data)}\n`);
  console.log(`CARGADO ${hub} ${day}: ${JSON.stringify(data)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, a, b] = process.argv.slice(2);
  try {
    if (cmd === 'pendientes' && (a === undefined || (a === '--desde' && isDay(b)))) await pendientes(b);
    else if (cmd === 'subir' && a && b) await subir(a, b);
    else throw new Error('Uso: registros.mjs pendientes [--desde YYYY-MM-DD] | subir <hub_slug> <YYYY-MM-DD>');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
