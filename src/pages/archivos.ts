// Admin › Archivos del día (app spec, section 5): one Registro de inventario per hub. Whoever uploads
// picks the file under its hub and checks the day; the Edge Function checks both against the file.
import { proposedDate, uploadDaily, type Loaded } from '../lib/daily/upload';
import { AdminError } from '../lib/plan/store';
import { fetchFreshness, type HubFreshness } from '../lib/sources/freshness';
import { formatDay, localDate, now } from '../lib/time';
import type { HubRef } from '../router';
import { confirmDialog, errorBox, esc, fmtInt, header, pinDialog, toast } from '../ui';

interface Row {
  hub: HubFreshness;
  file: File | null;
  date: string;
  result: { ok: Loaded } | { error: string } | null;
}

export async function renderArchivos(root: HTMLElement, hub?: HubRef): Promise<void> {
  root.innerHTML = `
    <main class="c-page">
      ${header({ title: 'Archivos del día', sub: hub ? hub.display_name : 'Todos los hubs', back: 'Fuentes de datos' })}
      <div class="ic-stack" id="archivos"><div class="c-skeleton" style="height:420px"></div></div>
    </main>`;
  const box = root.querySelector<HTMLElement>('#archivos')!;
  try {
    const fresh = await fetchFreshness();
    if (!box.isConnected) return;
    const rows = fresh.hubs.filter((h) => h.in_plan && (!hub || h.hub_slug === hub.hub_slug)).map((h): Row => ({ hub: h, file: null, date: '', result: null }));
    box.innerHTML = `
      <p class="c-help">El Registro de inventario completo de cada hub, tal como se descarga de Retool en CSV. Subir otra vez el mismo día reemplaza su stock.</p>
      ${rows.map((_, i) => `<article class="c-card ic-card" data-row="${i}"></article>`).join('')}
      <div class="ic-actions"><button class="c-btn c-btn--teal c-btn--block" data-send></button></div>`;
    rows.forEach((_, i) => paintRow(box, rows, i));
    paintSend(box, rows);
    wire(box, rows);
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudieron cargar los hubs', (e as Error).message);
  }
}

const ready = (rows: Row[]) => rows.filter((r) => r.file && r.date && !(r.result && 'ok' in r.result));

function paintRow(box: HTMLElement, rows: Row[], i: number): void {
  const r = rows[i]!;
  const id = `file-${i}`;
  box.querySelector(`[data-row="${i}"]`)!.innerHTML = `
    <div class="c-between"><h2 class="c-h2">${esc(r.hub.display_name)}</h2>
      <span class="ic-muted ic-small ic-nowrap">${r.hub.file ? `Último: ${esc(formatDay(r.hub.file.date))}` : 'Sin archivos'}</span></div>
    <input class="ic-file" type="file" id="${id}" accept=".csv,text/csv">
    <label class="c-btn c-btn--outline" for="${id}">${r.file ? 'Cambiar archivo' : 'Elegir archivo'}<span class="ic-sr"> de ${esc(r.hub.display_name)}</span></label>
    ${r.file ? `
      <p class="c-help ic-file-name">${esc(r.file.name)}</p>
      <label class="c-field ic-date"><span class="c-label">Los datos son del</span>
        <input class="c-input c-input--sm" type="date" value="${esc(r.date)}" max="${localDate(now())}"></label>` : ''}
    <div role="status">${r.result ? resultHtml(r.result) : ''}</div>`;
}

function resultHtml(x: NonNullable<Row['result']>): string {
  if ('error' in x) return errorBox('No se subió', x.error);
  const { ok } = x;
  const n = (v: number, one: string, many: string) => `<b class="c-num">${fmtInt(v)}</b> ${v === 1 ? one : many}`;
  return `<p class="c-row ic-ok"><span class="c-dot"></span>Subido: ${esc(formatDay(ok.local_date))}</p>
    <p class="c-help">${n(ok.rows, 'producto', 'productos')}, ${n(ok.confirmed, 'confirmado', 'confirmados')}, ${n(ok.missed, 'con stock sin confirmar', 'con stock sin confirmar')}.${ok.stock_updated ? '' : ' Ya hay un archivo de un día más reciente, así que el stock actual no cambió.'}</p>`;
}

function paintSend(box: HTMLElement, rows: Row[]): void {
  const n = ready(rows).length;
  const b = box.querySelector<HTMLButtonElement>('[data-send]')!;
  b.disabled = n === 0;
  b.textContent = n === 0 ? 'Subir archivos' : n === 1 ? 'Subir 1 archivo' : `Subir ${n} archivos`;
}

function wire(box: HTMLElement, rows: Row[]): void {
  box.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    const i = Number(t.closest<HTMLElement>('[data-row]')?.dataset.row);
    const r = rows[i];
    if (!r) return;
    if (t.type === 'file') {
      const f = t.files?.[0];
      if (!f) return;
      r.file = f;
      r.date = proposedDate(f.name, localDate(now()));
    } else r.date = t.value;
    r.result = null;
    if (t.type === 'file') paintRow(box, rows, i);
    else box.querySelector(`[data-row="${i}"] [role="status"]`)!.innerHTML = '';
    paintSend(box, rows);
  });
  box.querySelector('[data-send]')!.addEventListener('click', () => void send(box, rows));
}

async function send(box: HTMLElement, rows: Row[]): Promise<void> {
  const todo = ready(rows);
  if (!todo.length) return;
  const sent = await pinDialog({
    title: todo.length === 1 ? 'Subir 1 archivo' : `Subir ${todo.length} archivos`,
    text: todo.map((r) => `${r.hub.display_name}: ${formatDay(r.date)}`).join(' · '),
    confirm: 'Subir',
    run: async (pin) => {
      for (const r of todo) {
        try {
          let x = await uploadDaily(pin, r.hub.hub_slug, r.date, r.file!);
          if ('ask' in x) {
            const yes = await confirmDialog({ title: r.hub.display_name, text: x.ask, confirm: 'Sí, subir', cancel: 'No subir' });
            if (yes) x = await uploadDaily(pin, r.hub.hub_slug, r.date, r.file!, x.confirm);
          }
          r.result = 'ok' in x ? x : { error: x.ask };
          if ('ok' in x && r.date >= (r.hub.file?.date ?? '')) r.hub.file = { date: r.date, loaded_at: now().toISOString(), rows: x.ok.rows, confirmed: x.ok.confirmed, with_stock: x.ok.with_stock, missed: x.ok.missed };
        } catch (e) {
          if (e instanceof AdminError && e.status === 401) throw e; // wrong PIN: ask again, nothing was sent
          r.result = { error: (e as Error).message };
        }
        if (box.isConnected) paintRow(box, rows, rows.indexOf(r));
      }
    },
  });
  if (!sent || !box.isConnected) return;
  paintSend(box, rows);
  const bad = todo.filter((r) => r.result && 'error' in r.result).length;
  toast(bad === 0 ? 'Archivos subidos' : `${bad} de ${todo.length} no se ${bad === 1 ? 'subió' : 'subieron'}`);
}
