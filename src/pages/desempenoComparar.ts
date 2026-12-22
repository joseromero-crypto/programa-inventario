// Desempeño › Comparar hubs: deltas, confirmations and planned racks of every hub, for the whole hub or one position.
// Every hub answers on its own: one that fails says so in its row and the others still show.
import { onlyRole, pooled, ranked, sumDays } from '../lib/desempeno/compare';
import { fetchCoverage, fetchRangeDeltas, fetchRecent, type Coverage, type Recent } from '../lib/desempeno/data';
import { countDeltas, deltaLines, mergeDeltas, splitDeltas, type DeltaLine, type DeltaMode, type Deltas } from '../lib/desempeno/deltas';
import { periodRanges, type Cycle, type Period, type Range } from '../lib/desempeno/period';
import { perWorkedDay, planStats, type PlanStats } from '../lib/desempeno/stats';
import { fetchHubConfig, type RoleRow } from '../lib/plan/inputs';
import { fetchActivePlanHead, fetchPlan, type PlanRow } from '../lib/plan/store';
import { loadTracking, type Tracking } from '../lib/seguimiento/data';
import { syncServerNow } from '../lib/sources/clock';
import type { HubRef } from '../router';
import { errorBox, esc, fmtInt, fmtPct } from '../ui';
import { LINE, deltaParts, hasPrices, lineAmount, modeSwitch, personName, share1 } from './desempenoDeltas';
import { mountPeriod } from './desempenoPeriodo';

const SKELETON = '<div class="c-skeleton" style="height:320px"></div>';
const AT_ONCE = 3; // hubs asked at the same time
const LINES = ['all', 'more', 'less', 'net'] as const;

interface HubBase { hub: HubRef; roles: RoleRow[]; workdays: number[]; head: PlanRow | null }
interface HubData { recent: Recent; deltas: Deltas | Error | null; cover: Coverage | Error | null }

export async function renderCompare(box: HTMLElement, hubs: HubRef[]): Promise<void> {
  box.innerHTML = SKELETON;
  try {
    const today = await syncServerNow();
    const bases = await Promise.all(hubs.map(async (hub): Promise<HubBase> => {
      const [{ hub: cfg, roles }, head] = await Promise.all([fetchHubConfig(hub.hub_slug), fetchActivePlanHead(hub.hub_slug)]);
      return { hub, roles, workdays: cfg.workdays, head };
    }));
    if (!box.isConnected) return;

    // By cycle only while every active plan has the same one; if not, "Semana 1" would be different days in each hub.
    const heads = bases.flatMap((b) => b.head ?? []);
    const cycle: Cycle | null = heads[0] && heads.every((h) => h.cycle_start === heads[0]!.cycle_start && h.cycle_weeks === heads[0]!.cycle_weeks)
      ? { start: heads[0].cycle_start, weeks: heads[0].cycle_weeks } : null;
    const period: Period = { by: cycle && cycle.start < today ? 'ciclo' : 'fecha', weeks: [], dates: '7d', cal: null };
    const labels = new Map(bases.flatMap((b) => b.roles.filter((r) => r.active).map((r) => [r.role_key as string, r.label] as const)));
    const view = { role: '', mode: 'money' as DeltaMode, line: 'all' as DeltaLine['key'] };
    let asked: Range[] = [];
    let data: (HubData | Error)[] | null = null;
    let racks: Promise<(Tracking | Error | null)[]> | null = null; // the slow part: once, then every period is cut from it

    box.innerHTML = `
      <div class="ic-period" data-period></div>
      <label class="c-field ic-des-hub"><span class="c-label">Posición</span><select class="c-select c-select--sm" data-role>
        <option value="">Todo el hub</option>${[...labels].map(([k, l]) => `<option value="${esc(k)}">${esc(l)}</option>`).join('')}<option value="extra">Coordinadores</option>
      </select></label>
      <div class="ic-stack" data-cards></div>`;
    const cards = box.querySelector<HTMLElement>('[data-cards]')!;

    const drawDeltas = () => {
      const el = cards.querySelector<HTMLElement>('[data-c-deltas]');
      if (!el || !data) return;
      el.innerHTML = deltasCard(bases, data, view);
      el.querySelectorAll<HTMLElement>('[data-mode]').forEach((b) => b.addEventListener('click', () => { view.mode = b.dataset.mode as DeltaMode; drawDeltas(); }));
      el.querySelectorAll<HTMLElement>('[data-line]').forEach((b) => b.addEventListener('click', () => { view.line = b.dataset.line as DeltaLine['key']; drawDeltas(); }));
    };
    const drawRacks = async () => {
      const el = cards.querySelector<HTMLElement>('[data-c-racks]')!;
      racks ??= pooled(bases, AT_ONCE, async (b) => (b.head ? loadTracking(b.hub.hub_slug, await fetchPlan(b.head), b.roles, today) : null));
      const list = await racks;
      if (el.isConnected) el.innerHTML = racksCard(bases, list, asked, view.role, today);
    };
    const draw = () => {
      if (!data) return;
      cards.innerHTML = `<div data-c-deltas></div>${confirmedCard(bases, data, view.role)}<div data-c-racks>${SKELETON}</div>`;
      drawDeltas();
      void drawRacks();
    };
    const load = async () => {
      const mine = periodRanges(period, cycle, today);
      asked = mine;
      data = null;
      if (!mine.length) return void (cards.innerHTML = '<div class="c-empty">Elige los días en el calendario.</div>');
      cards.innerHTML = SKELETON;
      const got = await pooled(bases, AT_ONCE, async (b): Promise<HubData> => {
        const recent = await fetchRecent(b.hub.hub_slug, [...b.roles.map((r) => r.role_key as string), 'extra'], b.workdays, today, mine);
        if (!recent.ranges.length) return { recent, deltas: null, cover: null };
        const [deltas, cover] = await Promise.all([
          fetchRangeDeltas(b.hub.hub_slug, recent.ranges).catch((e: Error) => e),
          fetchCoverage(b.hub.hub_slug, recent.ranges).catch((e: Error) => e),
        ]);
        return { recent, deltas, cover };
      });
      if (asked !== mine || !box.isConnected) return; // another period was chosen meanwhile
      data = got;
      draw();
    };

    mountPeriod(box.querySelector('[data-period]')!, period, cycle, today, () => void load());
    box.querySelector('[data-role]')!.addEventListener('change', (e) => {
      view.role = (e.target as HTMLSelectElement).value;
      draw();
    });
    await load();
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudo comparar los hubs', (e as Error).message);
  }
}

const card = (title: string, body: string, side = '') => `<section class="c-card ic-card"><div class="c-between"><h2 class="ic-subhead ic-mt0">${title}</h2>${side}</div>${body}</section>`;
const when = (t: string) => `<span class="ic-when">${esc(t)}</span>`;
const bar = (n: number | null, max: number) => `<span class="ic-bar" aria-hidden="true"><span style="width:${n === null || max === 0 ? 0 : ((Math.abs(n) / max) * 100).toFixed(1)}%"></span></span>`;
/** A hub's row that has nothing inside to open. */
const row = (name: string, sub: string, a: string, b: string, more = '', cls = '') =>
  `<div class="ic-crow is-hub${cls}"><span>${esc(name)}${sub ? when(sub) : ''}</span><span class="c-num">${a}</span><b class="c-num">${b}</b>${more}</div>`;
const days = (n: number) => `${fmtInt(n)} ${n === 1 ? 'día' : 'días'}`;

function deltasCard(bases: HubBase[], data: (HubData | Error)[], view: { role: string; mode: DeltaMode; line: DeltaLine['key'] }): string {
  const list = bases.map((b, i) => {
    const x = data[i]!;
    const d = x instanceof Error ? x : x.deltas;
    return { b, error: d instanceof Error ? d.message : null, d: d instanceof Error || d === null ? null : onlyRole(d, view.role) };
  });
  const full = list.flatMap((x) => (x.d && countDeltas(x.d).n > 0 ? [{ ...x, d: x.d }] : []));
  const priced = full.some((x) => hasPrices(x.d));
  const mode: DeltaMode = priced || !full.length ? view.mode : 'qty';
  const pick = (d: Deltas) => deltaLines(d, mode).find((l) => l.key === view.line)!;
  const shares = full.map((x) => Math.abs(pick(x.d).share ?? 0));
  const max = Math.max(0, ...shares);

  const rows = ranked(full, (x) => pick(x.d).share).map(({ b, d }) => {
    const l = pick(d);
    const { lines, group } = deltaParts(d.names, b.roles, mode);
    const positions = view.role ? '' : `<h4 class="ic-subhead">Por posición</h4>${ranked(splitDeltas(d, 'person'), (x) => deltaLines(x.part, mode)[2]!.share)
      .map((x) => group(x.part, esc(personName(b.roles, x.role, x.name)))).join('')}`;
    return `
      <details class="ic-dline is-hub">
        <summary><span>${esc(b.hub.display_name)}${when(`${fmtInt(countDeltas(d).n)} conf. · ${days(d.days)}`)}</span><span class="c-num">${share1(l.share) || '–'}</span><b class="c-num">${lineAmount(l, mode)}</b>${bar(l.share, max)}</summary>
        <div class="ic-dnest">${lines(d)}${positions}</div>
      </details>`;
  }).join('');
  const rest = list.filter((x) => !full.some((f) => f.b === x.b)).map((x) => row(x.b.hub.display_name, x.error ?? (view.role ? 'Sin datos de esta posición' : 'Sin archivos diarios'), '–', '–')).join('');
  const all = full.length > 1 ? mergeDeltas(full.map((x) => x.d)) : null;
  const total = all ? pick(all) : null;
  const uneven = new Set(full.map((x) => x.d.days)).size > 1;

  return card('Deltas', `
    <div class="c-seg ic-seg-full ic-seg-fit" role="group" aria-label="Qué comparar">${LINES.map((k) => `<button type="button" data-line="${k}" class="${k === view.line ? 'is-active' : ''}" aria-pressed="${k === view.line}">${LINE[k]}</button>`).join('')}</div>
    <p class="c-help">De mayor a menor %, que es la diferencia entre lo que el sistema esperaba. Toca un hub para ver su desglose.</p>
    ${uneven ? '<p class="c-help"><b>Los hubs no tienen los mismos días con archivo diario:</b> compara el %, no el total.</p>' : ''}
    <div>${total ? row('Todos los hubs', `${fmtInt(countDeltas(all!).n)} conf.`, share1(total.share) || '–', lineAmount(total, mode), '', ' is-all') : ''}${rows}${rest}</div>`,
  modeSwitch(mode, priced));
}

function confirmedCard(bases: HubBase[], data: (HubData | Error)[], role: string): string {
  const list = bases.map((b, i) => {
    const x = data[i]!;
    if (x instanceof Error) return { b, error: x.message, total: null, usual: null, cover: null };
    const per = sumDays(x.recent.days, role);
    return { b, error: null, total: per.reduce((t, d) => t + d.n, 0) || null, usual: perWorkedDay(per), cover: x.cover };
  });
  const max = Math.max(0, ...list.map((x) => x.usual?.perDay ?? 0));
  return card('Productos confirmados', `
    <p class="c-help">Por día trabajado (la mediana) y en total: un producto confirmado en dos días suma dos. Cuenta también los confirmados en cero.</p>
    <p class="c-help">Abajo, los productos distintos: del catálogo del hub, y de los que tuvieron stock algún día del periodo. En este último un cero no cuenta.</p>
    <div>${ranked(list, (x) => x.usual?.perDay ?? null).map((x) => row(x.b.hub.display_name, x.error ?? (x.usual ? days(x.usual.worked) : 'Sin confirmaciones'),
      x.usual ? `${fmtInt(x.usual.perDay)}/día` : '–', x.total ? fmtInt(x.total) : '–', bar(x.usual?.perDay ?? null, max) + (x.usual ? coverLines(x.cover, role) : ''))).join('')}</div>`);
}

/** Different products confirmed, out of the hub's catalogue and out of the ones that had stock. */
function coverLines(c: Coverage | Error | null, role: string): string {
  if (c === null) return '';
  if (c instanceof Error) return `<span class="ic-cover">${when(`Productos distintos: ${c.message}`)}</span>`;
  const [skus, units] = c.by[role] ?? [0, 0];
  const line = (name: string, n: number, of: number) => `<span>${name}</span><span class="c-num">${of ? `${fmtInt(n)} de ${fmtInt(of)}` : 'Sin archivo diario'}</span><b class="c-num">${of ? fmtPct(n / of) : '–'}</b>`;
  return `<span class="ic-cover">${line('Del catálogo', skus, c.catalog)}${line('Con stock', units, c.stock)}</span>`;
}

function racksCard(bases: HubBase[], racks: (Tracking | Error | null)[], asked: Range[], role: string, today: string): string {
  const share = (s: PlanStats) => (s.racks - s.pending) / s.racks;
  const list = bases.map((b, i) => {
    const t = racks[i]!;
    if (t === null || t instanceof Error) return { b, note: t === null ? 'Sin plan activo' : t.message, s: null };
    const { total, byRole } = planStats(t.visits.filter((v) => asked.some((x) => v.slot.day >= x.from && v.slot.day <= x.to)), today, t.dataThrough);
    const s = role ? byRole.get(role) : total;
    return { b, note: 'Sin estantes planeados con datos', s: s && s.racks ? s : null };
  });
  if (role === 'extra') return card('Estantes del plan', '<p class="c-help">El plan no les asigna estantes a los coordinadores.</p>');
  return card('Estantes del plan', `
    <p class="c-help">Confirmados de los planeados en los días con datos.</p>
    <div>${ranked(list, (x) => (x.s ? share(x.s) : null)).map((x) => (x.s
      ? row(x.b.hub.display_name, [x.s.late ? `${fmtInt(x.s.late)} tarde` : '', x.s.other ? `${fmtInt(x.s.other)} por otro rol` : ''].filter(Boolean).join(' · '), fmtPct(share(x.s)), `${fmtInt(x.s.racks - x.s.pending)} de ${fmtInt(x.s.racks)}`, bar(share(x.s), 1))
      : row(x.b.hub.display_name, x.note, '–', '–'))).join('')}</div>`);
}
