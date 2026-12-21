// Administración › Programas: a hub's "Control estantes" sheet (.xlsx) becomes its active plan, so Mi día,
// Seguimiento and Desempeño follow what the hub is really doing. Everything is read and checked here
// first; nothing is saved until "Importar", and saved drafts are never touched.
import { adminPin } from '../lib/adminSession';
import { ANCHOR_MONDAY, loadGeneratorInput } from '../lib/plan/inputs';
import { isSheetPlan } from '../lib/plan/model';
import { parseProgram, programNotes, programPlan, PROGRAM_TABS, PROGRAM_WEEKS, type Program, type ProgramPlan } from '../lib/plan/program';
import { AdminError, fetchActivePlanHead, importProgram } from '../lib/plan/store';
import { currentLocations } from '../lib/seguimiento/data';
import { syncServerNow } from '../lib/sources/clock';
import { addDays, daysBetween, formatDay, isoWeekday, mondayOf } from '../lib/time';
import { readXlsx } from '../lib/xlsx';
import { errorBox, esc, fmtInt, toast } from '../ui';
import { fetchPlanHubs } from './hubSwitch';
import type { HubRef } from '../router';

interface Active { sheet: boolean; start: string }
interface Row {
  hub: HubRef;
  active: Active | null;
  fileName: string;
  /** Kept so another start date rebuilds the plan without choosing the file again. */
  source: { program: Program; loaded: Awaited<ReturnType<typeof loadGeneratorInput>> } | null;
  start: string;
  state: { kind: 'empty' } | { kind: 'reading' } | { kind: 'error'; text: string } | { kind: 'ready'; plan: ProgramPlan } | { kind: 'done' };
}

const plain = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

export async function renderProgramas(box: HTMLElement): Promise<void> {
  box.className = 'ic-cards';
  box.innerHTML = '<div class="c-skeleton" style="height:420px"></div>';
  try {
    const [today, hubs] = await Promise.all([syncServerNow(), fetchPlanHubs()]);
    const heads = await Promise.all(hubs.map((h) => fetchActivePlanHead(h.hub_slug)));
    if (!box.isConnected) return;
    const rows = hubs.map((hub, i): Row => {
      const p = heads[i];
      const active = p ? { sheet: isSheetPlan({ generatorVersion: p.generator_version }), start: p.cycle_start } : null;
      return { hub, active, fileName: '', source: null, start: active?.sheet ? active.start : addDays(mondayOf(today), -14), state: { kind: 'empty' } };
    });
    box.innerHTML = `
      <p class="c-help ic-cards-all">El programa de 4 semanas de cada hub pasa a ser su plan activo. En la hoja «Control estantes»: Archivo › Descargar › Microsoft Excel (.xlsx). Los borradores no cambian.</p>
      ${rows.map((_, i) => `<article class="c-card ic-card" data-row="${i}"></article>`).join('')}
      <div class="ic-cards-all"><button class="c-btn c-btn--teal c-btn--block" data-send></button></div>`;
    rows.forEach((_, i) => paintRow(box, rows, i, today));
    paintSend(box, rows);
    wire(box, rows, today);
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudieron cargar los hubs', (e as Error).message);
  }
}

const ready = (rows: Row[]) => rows.filter((r) => r.state.kind === 'ready');

function activeText(a: Active | null): string {
  if (!a) return 'Sin plan activo';
  return a.sheet ? `Hoja desde ${formatDay(a.start)}` : 'Plan de la app';
}

function paintRow(box: HTMLElement, rows: Row[], i: number, today: string): void {
  const r = rows[i]!;
  const id = `programa-${i}`;
  const blocked = r.active !== null && !r.active.sheet;
  box.querySelector(`[data-row="${i}"]`)!.innerHTML = `
    <div class="c-between"><h2 class="c-h2">${esc(r.hub.display_name)}</h2><span class="ic-muted ic-small ic-nowrap">${esc(activeText(r.active))}</span></div>
    ${blocked ? '<p class="c-help">Este hub ya sigue un plan de la app, y la hoja no lo reemplaza.</p>' : `
      <input class="ic-file" type="file" id="${id}" accept=".xlsx">
      <label class="c-btn c-btn--outline" for="${id}">${r.fileName ? 'Cambiar archivo' : 'Elegir archivo'}<span class="ic-sr"> de ${esc(r.hub.display_name)}</span></label>
      ${r.fileName ? `
        <p class="c-help ic-file-name">${esc(r.fileName)}</p>
        <label class="c-field ic-date"><span class="c-label">La Semana 1 empezó el lunes</span>
          <input class="c-input c-input--sm" type="date" value="${esc(r.start)}"></label>` : ''}
      <div role="status">${stateHtml(r, today)}</div>`}`;
}

function todayIn(start: string, today: string): string {
  const w = Math.floor(daysBetween(start, today) / 7) + 1;
  if (w < 1) return `Empieza el ${formatDay(start)}.`;
  return w > PROGRAM_WEEKS ? `Con esa fecha el programa ya terminó, el ${formatDay(addDays(start, PROGRAM_WEEKS * 7 - 1))}.` : `Hoy es Semana ${w}.`;
}

function stateHtml(r: Row, today: string): string {
  const s = r.state;
  if (s.kind === 'reading') return '<p class="c-help">Leyendo el archivo y el sorting…</p>';
  if (s.kind === 'error') return errorBox('No se puede importar', s.text);
  if (s.kind === 'done') return '<p class="c-row ic-ok"><span class="c-dot"></span>Importado: es el plan activo</p>';
  if (s.kind === 'empty') return '';
  const visits = s.plan.payload.slots.reduce((t, x) => t + x.items.length, 0);
  const notes = [...programNotes(s.plan.unmatched, s.plan.ignored), ...r.source!.program.warnings];
  const missing = s.plan.unmatched.length + s.plan.ignored.length;
  return `
    <p><b class="c-num">${fmtInt(s.plan.locations)}</b> ubicaciones y <b class="c-num">${fmtInt(visits)}</b> visitas. <b class="ic-nowrap">${esc(todayIn(r.start, today))}</b></p>
    ${notes.length ? `<details class="ic-exc"><summary><span>${missing ? `${fmtInt(missing)} sin seguimiento` : 'Avisos de la hoja'}</span></summary>${notes.map((n) => `<p class="c-help">${esc(n)}</p>`).join('')}
      ${missing ? '<p class="c-help">Se importan con su nombre y aparecen en Mi día, pero la app no puede saber si se confirmaron.</p>' : ''}</details>` : ''}`;
}

function paintSend(box: HTMLElement, rows: Row[]): void {
  const n = ready(rows).length;
  const b = box.querySelector<HTMLButtonElement>('[data-send]')!;
  b.disabled = n === 0;
  b.textContent = n === 0 ? 'Importar programas' : n === 1 ? 'Importar 1 programa' : `Importar ${n} programas`;
}

function build(r: Row): void {
  const { program, loaded } = r.source!;
  try {
    if (!r.start || isoWeekday(r.start) !== 1) throw new Error('La Semana 1 tiene que empezar en lunes.');
    r.state = { kind: 'ready', plan: programPlan({ program, hub: loaded.hub, roles: loaded.input.roles, rules: loaded.rules, norm: currentLocations(loaded), cycleStart: r.start, anchorMonday: ANCHOR_MONDAY, sortingVersion: loaded.sortingVersion }) };
  } catch (e) {
    r.state = { kind: 'error', text: (e as Error).message };
  }
}

function wire(box: HTMLElement, rows: Row[], today: string): void {
  box.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    const i = Number(t.closest<HTMLElement>('[data-row]')?.dataset.row);
    const r = rows[i];
    if (!r) return;
    if (t.type === 'file') {
      const f = t.files?.[0];
      if (f) void choose(box, rows, i, f, today);
      return;
    }
    r.start = t.value;
    if (r.source) build(r);
    paintRow(box, rows, i, today);
    paintSend(box, rows);
  });
  box.querySelector('[data-send]')!.addEventListener('click', () => void send(box, rows, today));
}

async function choose(box: HTMLElement, rows: Row[], i: number, f: File, today: string): Promise<void> {
  const r = rows[i]!;
  r.fileName = f.name;
  r.source = null;
  const mine: Row['state'] = (r.state = { kind: 'reading' });
  paintRow(box, rows, i, today);
  paintSend(box, rows);
  try {
    const program = parseProgram(await readXlsx(await f.arrayBuffer(), PROGRAM_TABS));
    // Racks have the same names in every hub: a file under the wrong hub would look fine.
    if (!program.hubName) throw new Error('El archivo no dice de qué hub es (pestaña Seguimiento catálogo).');
    if (!plain(r.hub.display_name).endsWith(plain(program.hubName))) throw new Error(`Este archivo es de ${program.hubName}.`);
    const loaded = await loadGeneratorInput(r.hub.hub_slug);
    if (loaded.counts.sorting === 0) throw new Error('El hub no tiene sorting.');
    if (r.state !== mine) return; // another file was chosen meanwhile
    r.source = { program, loaded };
    build(r);
  } catch (e) {
    if (r.state !== mine) return;
    r.state = { kind: 'error', text: (e as Error).message };
  }
  if (!box.isConnected) return;
  paintRow(box, rows, i, today);
  paintSend(box, rows);
}

async function send(box: HTMLElement, rows: Row[], today: string): Promise<void> {
  const todo = ready(rows);
  const pin = adminPin();
  if (!todo.length || pin === null) return;
  const b = box.querySelector<HTMLButtonElement>('[data-send]')!;
  box.inert = true;
  b.disabled = true;
  for (const [n, r] of todo.entries()) {
    b.textContent = todo.length === 1 ? 'Importando…' : `Importando ${n + 1} de ${todo.length}…`;
    if (r.state.kind !== 'ready') continue;
    try {
      await importProgram(pin, r.state.plan.payload);
      r.active = { sheet: true, start: r.start };
      r.state = { kind: 'done' };
    } catch (e) {
      r.state = { kind: 'error', text: e instanceof AdminError && e.status === 401 ? 'El PIN ya no es válido. Vuelve a la lista de hubs y entra otra vez.' : (e as Error).message };
    }
    if (box.isConnected) paintRow(box, rows, rows.indexOf(r), today);
  }
  box.inert = false;
  if (!box.isConnected) return;
  paintSend(box, rows);
  const bad = todo.filter((r) => r.state.kind === 'error').length;
  toast(bad === 0 ? (todo.length === 1 ? 'Programa importado' : 'Programas importados') : `${bad} de ${todo.length} no se ${bad === 1 ? 'importó' : 'importaron'}`);
}
