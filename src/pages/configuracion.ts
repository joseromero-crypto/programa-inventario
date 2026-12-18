// Hub › Configuración (app spec sections 1, 4 and 6): capacity per person and weekday, the fixed days of
// the week (admin PIN or the hub's own PIN), location rules, special codes and the hub's PIN (admin).
import type { GeneratorInput } from '../generator/types';
import { compileRules, type LocationKind, type LocationRule } from '../lib/locationRules';
import { setCodeKind, specialCodes } from '../lib/config/codes';
import { fetchRecent } from '../lib/desempeno/data';
import { perWorkedDay } from '../lib/desempeno/stats';
import { loadGeneratorInput, type HubConfigRow, type RoleRow } from '../lib/plan/inputs';
import { fetchPinStatus, saveLocationRules, saveSchedule, setHubPin } from '../lib/plan/store';
import { weekdayOf } from '../lib/dayLabel';
import { formatDateTime, localDate, now } from '../lib/time';
import type { HubRef } from '../router';
import { errorBox, esc, fmtInt, header, pinDialog, toast } from '../ui';
import { ADMIN_TITLE, mountHubSwitch } from './hubSwitch';

const WEEK = [1, 2, 3, 4, 5, 6, 7];
const MAX_SKUS = 2000;
const CODES_SHOWN = 12;
const TASKS = [
  ['priority_days', 'Prioridad', 'Estantes de la lista de prioridad'],
  ['cold_days', 'Frescos', 'Cuarto frío en dos partes'],
  ['freezer_days', 'Congeladores', 'La mitad cada semana'],
] as const;
const KINDS: [LocationKind, string][] = [['shelf_aisle', 'Pasillo con estantes'], ['cold_room', 'Cuarto frío'], ['freezer', 'Congelador'], ['ignore', 'Ignorar']];

type Days = Record<(typeof TASKS)[number][0], number[]>;

interface State {
  hub: HubRef;
  cfg: HubConfigRow;
  input: GeneratorInput;
  roles: RoleRow[];
  caps: Map<string, number[]>;
  days: Days;
  rules: LocationRule[];
  savedSchedule: string;
  savedRules: string;
  pinSince: string | null;
  allCodes: boolean;
}

const scheduleSig = (st: Pick<State, 'caps' | 'days'>) => JSON.stringify([[...st.caps], st.days]);
const cap1 = (s: string) => s.replace(/^./, (x) => x.toUpperCase());

export async function renderConfiguracion(root: HTMLElement, hub: HubRef, admin = false): Promise<void> {
  root.innerHTML = `
    <main class="c-page c-page--wide">
      ${header({ title: 'Configuración', sub: admin ? undefined : hub.display_name, back: admin ? ADMIN_TITLE : hub.display_name })}
      ${admin ? '<div data-switch></div>' : ''}
      <div class="ic-stack" id="config"><div class="c-skeleton" style="height:320px"></div><div class="c-skeleton" style="height:320px"></div></div>
    </main>`;
  const box = root.querySelector<HTMLElement>('#config')!;
  let unsaved = () => false;
  if (admin) mountHubSwitch(root.querySelector<HTMLElement>('[data-switch]')!, 'configuracion', hub, () => unsaved());
  try {
    const [loaded, pins] = await Promise.all([loadGeneratorInput(hub.hub_slug), fetchPinStatus()]);
    if (!box.isConnected) return;
    const st: State = {
      hub, cfg: loaded.hub, input: loaded.input,
      roles: loaded.roles.filter((r) => r.active),
      caps: new Map(loaded.roles.filter((r) => r.active).map((r) => [r.role_key, [...r.capacity_by_day]])),
      days: { priority_days: [...loaded.hub.priority_days], cold_days: [...loaded.hub.cold_days], freezer_days: [...loaded.hub.freezer_days] },
      rules: structuredClone(loaded.rules), savedSchedule: '', savedRules: JSON.stringify(loaded.rules),
      pinSince: pins[hub.hub_slug] ?? null, allCodes: false,
    };
    st.savedSchedule = scheduleSig(st);
    box.innerHTML = `<section class="c-card ic-card" id="cfg-schedule"></section><section class="c-card ic-card" id="cfg-rules"></section><section class="c-card ic-card" id="cfg-pin"></section>`;
    unsaved = () => scheduleSig(st) !== st.savedSchedule || JSON.stringify(st.rules) !== st.savedRules;
    wire(box, st);
    paintSchedule(box, st);
    paintRules(box, st);
    paintPin(box, st);
    void fillRecommended(box, st);
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo cargar la configuración', (e as Error).message);
  }
}

// ───────────── capacity and days ─────────────

function paintSchedule(box: HTMLElement, st: State): void {
  box.querySelector<HTMLElement>('#cfg-schedule')!.innerHTML = `
    <h2 class="c-h2">Capacidad y días</h2>
    <p class="c-help">Es una guía para repartir el trabajo: el plan siempre incluye todo el catálogo, aunque se pase. Son SKUs con stock por persona y día. Vacío o 0 = ese día no confirma.</p>
    <div class="c-table-wrap"><table class="c-table ic-caps">
      <thead><tr><th>Rol</th>${WEEK.map((d) => `<th class="c-num">${esc(cap1(weekdayOf(d).slice(0, 3)))}</th>`).join('')}<th class="c-num">Semana</th><th class="c-num">Recomendada por día</th></tr></thead>
      <tbody>${st.roles.map((r) => `
        <tr><th scope="row">${esc(r.label)}</th>${WEEK.map((d) => {
          const v = st.caps.get(r.role_key)![d - 1]!;
          return `<td><input class="c-input c-input--sm ic-cap" type="number" inputmode="numeric" min="0" max="${MAX_SKUS}" data-role="${r.role_key}" data-dow="${d}" value="${v || ''}" placeholder="0" aria-label="${esc(`${r.label}, ${weekdayOf(d)}`)}"></td>`;
        }).join('')}<td class="c-num"><b data-total="${r.role_key}"></b></td><td class="c-num" data-rec="${r.role_key}"><span class="ic-muted">Leyendo…</span></td></tr>`).join('')}</tbody>
    </table></div>
    <p class="c-help">La recomendada es lo que cada persona confirma de verdad: la mediana de productos por día trabajado en las últimas 4 semanas. No se aplica sola.</p>
    <h3 class="ic-subhead">Semana del auxiliar de inventarios</h3>
    <div class="ic-tasks">${TASKS.map(([key, label, help]) => `
      <div class="c-field"><span class="c-label">${esc(label)}<span class="ic-when">${esc(help)}</span></span>
        <div class="ic-chipset" role="group" aria-label="${esc(label)}">${WEEK.slice(0, 6).map((d) => `<button class="c-chip ic-chip${st.days[key].includes(d) ? ' is-active' : ''}" data-act="day" data-task="${key}" data-dow="${d}" aria-pressed="${st.days[key].includes(d)}">${esc(weekdayOf(d))}</button>`).join('')}</div></div>`).join('')}</div>
    <div data-schedule-foot></div>`;
  scheduleFoot(box, st);
}

/** Reads the last 4 weeks after the page shows: a few thousand rows that nothing else here needs. */
async function fillRecommended(box: HTMLElement, st: State): Promise<void> {
  const recent = await fetchRecent(st.hub.hub_slug, st.roles.map((r) => r.role_key), st.cfg.workdays, localDate(now())).catch(() => null);
  for (const r of st.roles) {
    const cell = box.querySelector<HTMLElement>(`[data-rec="${r.role_key}"]`);
    const rec = recent && perWorkedDay(recent.days.get(r.role_key) ?? []);
    if (cell) cell.innerHTML = !recent ? 'No se pudo leer' : rec ? `<b>${fmtInt(rec.perDay)}</b><span class="ic-when">${fmtInt(rec.worked)} ${rec.worked === 1 ? 'día' : 'días'}</span>` : '<span class="ic-muted">Sin datos</span>';
  }
}

function scheduleFoot(box: HTMLElement, st: State): void {
  for (const [role, caps] of st.caps) box.querySelector(`[data-total="${role}"]`)!.textContent = fmtInt(caps.reduce((a, b) => a + b, 0));
  const aux = st.caps.get('aux_inv');
  const idle = aux ? TASKS.filter(([k]) => st.days[k].length > 0 && !st.days[k].some((d) => aux[d - 1]! > 0)).map(([, l]) => l.toLowerCase()) : [];
  const changed = scheduleSig(st) !== st.savedSchedule;
  box.querySelector('[data-schedule-foot]')!.innerHTML = `
    ${idle.length ? `<p class="c-help"><b>Ojo:</b> el auxiliar de inventarios no trabaja los días de ${esc(idle.join(' ni de '))}.</p>` : ''}
    <div class="c-row ic-actions"><button class="c-btn c-btn--teal" data-act="save-schedule" ${changed ? '' : 'disabled'}>Guardar capacidad y días</button>
    <span class="c-help">${changed ? 'Hay cambios sin guardar.' : 'Guardado.'} Se usa en el siguiente borrador.</span></div>`;
}

// ───────────── location rules and special codes ─────────────

const kindSelect = (kind: LocationKind, attrs: string, label: string) =>
  `<select class="c-select c-select--sm ic-kind" ${attrs} aria-label="${esc(label)}">${KINDS.map(([k, l]) => `<option value="${k}"${k === kind ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;

function paintRules(box: HTMLElement, st: State): void {
  const codes = specialCodes(st.input, st.rules);
  const shown = st.allCodes ? codes : codes.slice(0, CODES_SHOWN);
  const own = new Set(codes.filter((c) => c.hasRule).map((c) => c.code));
  const general = st.rules.map((r, i) => ({ r, i })).filter(({ r }) => !(r.note?.startsWith('Código especial ') && own.has(r.note.slice('Código especial '.length)))).sort((a, b) => a.r.priority - b.r.priority);
  const changed = JSON.stringify(st.rules) !== st.savedRules;
  const bad = compileRules(st.rules).errors.length;
  const detail = (c: (typeof codes)[number]) => [
    c.racks ? `${fmtInt(c.racks)} ${c.racks === 1 ? 'estante' : 'estantes'}` : 'sin estante',
    ...(c.frozen ? [`${fmtInt(c.frozen)} ${c.frozen === 1 ? 'congelado' : 'congelados'}`] : []),
    ...(c.coldRoom ? [`${fmtInt(c.coldRoom)} en frescos por su categoría`] : []),
  ].join(' · ');
  box.querySelector<HTMLElement>('#cfg-rules')!.innerHTML = `
    <h2 class="c-h2">Ubicaciones</h2>
    <h3 class="ic-subhead">Códigos especiales <span class="ic-muted c-num">${fmtInt(codes.length)}</span></h3>
    <p class="c-help">Códigos del sorting que no siguen las reglas generales. Se planean como pasillos con sus propios estantes mientras no cambies su tipo. Los códigos parecidos nunca se juntan.</p>
    ${codes.length ? `<ul class="ic-codelist">${shown.map((c) => `
      <li><span class="ic-pick-name"><b>${esc(c.code)}</b><span class="ic-when">${fmtInt(c.products)} ${c.products === 1 ? 'producto' : 'productos'} · ${esc(detail(c))}</span></span>${kindSelect(c.kind, `data-code="${esc(c.code)}"`, `Tipo de ${c.code}`)}</li>`).join('')}</ul>
      ${codes.length > shown.length ? `<button class="c-btn c-btn--outline c-btn--sm ic-self" data-act="all-codes">Ver los ${fmtInt(codes.length)} códigos</button>` : ''}` : '<p>Este hub no tiene códigos especiales.</p>'}
    <h3 class="ic-subhead">Reglas generales</h3>
    <p class="c-help">Se aplica la primera que coincide.</p>
    <ul class="ic-codelist">${general.map(({ r, i }) => `
      <li><span class="ic-pick-name"><b>${esc(r.note || r.match_regex)}</b><span class="ic-when">${esc(r.match_regex)}${r.category ? ` · solo ${esc(r.category)}` : ''}</span></span>
        <span class="c-row ic-rule-ctl">${kindSelect(r.kind, `data-rule="${i}"`, `Tipo de la regla ${r.match_regex}`)}<button class="c-btn c-btn--${r.active ? 'soft' : 'outline'} c-btn--sm" data-act="toggle-rule" data-i="${i}" aria-pressed="${r.active}">${r.active ? 'Activa' : 'Apagada'}</button></span></li>`).join('')}</ul>
    ${bad ? `<p class="c-help is-error">${fmtInt(bad)} regla(s) con expresión inválida.</p>` : ''}
    <div class="c-row ic-actions"><button class="c-btn c-btn--ink" data-act="save-rules" ${changed ? '' : 'disabled'}>Guardar ubicaciones</button>
    <span class="c-help">${changed ? 'Hay cambios sin guardar.' : 'Guardado.'} Solo con el PIN de administración.</span></div>`;
}

// ───────────── hub PIN ─────────────

function paintPin(box: HTMLElement, st: State): void {
  box.querySelector<HTMLElement>('#cfg-pin')!.innerHTML = `
    <h2 class="c-h2">PIN del coordinador</h2>
    <p>${st.pinSince ? `Activo desde ${esc(formatDateTime(new Date(st.pinSince)))}.` : 'Este hub todavía no tiene PIN.'}</p>
    <p class="c-help">Con él, el coordinador cambia capacidad, días y movimientos del borrador de ${esc(st.hub.display_name)}. No cambia la lista de prioridad ni otros hubs.</p>
    <div class="c-row ic-actions"><button class="c-btn c-btn--outline" data-act="set-pin">${st.pinSince ? 'Cambiar PIN' : 'Crear PIN'}</button>
    ${st.pinSince ? '<button class="c-btn c-btn--outline" data-act="drop-pin">Quitar PIN</button>' : ''}</div>`;
}

// ───────────── actions ─────────────

function wire(box: HTMLElement, st: State): void {
  box.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (!t.classList.contains('ic-cap')) return;
    const n = Math.round(Number(t.value));
    st.caps.get(t.dataset.role!)![Number(t.dataset.dow) - 1] = Number.isFinite(n) ? Math.min(MAX_SKUS, Math.max(0, n)) : 0;
    scheduleFoot(box, st);
  });
  box.addEventListener('change', (e) => {
    const t = e.target as HTMLSelectElement;
    if (t.dataset.code !== undefined) st.rules = setCodeKind(st.rules, t.dataset.code, t.value as LocationKind);
    else if (t.dataset.rule !== undefined) st.rules[Number(t.dataset.rule)]!.kind = t.value as LocationKind;
    else return;
    paintRules(box, st);
  });
  box.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('[data-act]');
    if (!b) return;
    switch (b.dataset.act) {
      case 'day': {
        const key = b.dataset.task as keyof Days;
        const d = Number(b.dataset.dow);
        st.days[key] = st.days[key].includes(d) ? st.days[key].filter((x) => x !== d) : [...st.days[key], d].sort((x, y) => x - y);
        const on = st.days[key].includes(d);
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', String(on));
        return scheduleFoot(box, st);
      }
      case 'all-codes':
        st.allCodes = true;
        return paintRules(box, st);
      case 'toggle-rule': {
        const r = st.rules[Number(b.dataset.i)]!;
        r.active = !r.active;
        return paintRules(box, st);
      }
      case 'save-schedule': return void onSaveSchedule(box, st);
      case 'save-rules': return void onSaveRules(box, st);
      case 'set-pin': return void onPin(box, st, true);
      case 'drop-pin': return void onPin(box, st, false);
    }
  });
}

async function onSaveSchedule(box: HTMLElement, st: State): Promise<void> {
  const done = await pinDialog({
    title: 'Guardar capacidad y días',
    text: `Cambia la capacidad de ${st.hub.display_name} para el siguiente borrador. Los planes guardados no cambian.`,
    confirm: 'Guardar',
    pinLabel: 'PIN del hub o de administración',
    run: async (pin) => {
      await saveSchedule(pin, st.hub.hub_slug, { ...st.days, roles: [...st.caps].map(([role, capacity_by_day]) => ({ role, capacity_by_day })) });
    },
  });
  if (!done) return;
  st.savedSchedule = scheduleSig(st);
  scheduleFoot(box, st);
  toast('Capacidad y días guardados');
}

async function onSaveRules(box: HTMLElement, st: State): Promise<void> {
  const done = await pinDialog({
    title: 'Guardar ubicaciones',
    text: 'Cambia cómo se leen los códigos del sorting en el siguiente borrador y en Seguimiento.',
    confirm: 'Guardar',
    run: async (pin) => {
      await saveLocationRules(pin, st.hub.hub_slug, st.rules);
    },
  });
  if (!done) return;
  st.savedRules = JSON.stringify(st.rules);
  paintRules(box, st);
  toast('Ubicaciones guardadas');
}

async function onPin(box: HTMLElement, st: State, set: boolean): Promise<void> {
  const done = await pinDialog({
    title: set ? 'PIN del coordinador' : 'Quitar PIN',
    text: set ? `De 6 a 12 números. Solo sirve para ${st.hub.display_name}. Guárdalo: la app no lo puede mostrar después.` : `El coordinador de ${st.hub.display_name} ya no podrá guardar cambios.`,
    confirm: set ? 'Guardar PIN' : 'Quitar',
    fieldsHtml: set ? '<label class="c-field"><span class="c-label">PIN nuevo del hub</span><input class="c-input c-input--sm" name="hubpin" type="password" inputmode="numeric" autocomplete="new-password" maxlength="12"></label>' : undefined,
    run: async (pin, modal) => {
      const value = set ? modal.querySelector<HTMLInputElement>('input[name="hubpin"]')!.value.trim() : null;
      if (value !== null && !/^\d{6,12}$/.test(value)) throw new Error('El PIN nuevo debe tener de 6 a 12 números.');
      await setHubPin(pin, st.hub.hub_slug, value);
    },
  });
  if (!done) return;
  st.pinSince = (await fetchPinStatus().catch(() => ({}) as Record<string, string>))[st.hub.hub_slug] ?? null;
  paintPin(box, st);
  toast(set ? 'PIN guardado' : 'PIN quitado');
}
