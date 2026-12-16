// Admin › Configuración de hubs: every hub in one table, to see what is still missing and open either screen.
// Codes need each hub's sorting file, so that column fills in after the rest.
import { specialCodes, untyped } from '../lib/config/codes';
import type { LocationRule } from '../lib/locationRules';
import { toProduct, toSortingRow } from '../lib/plan/inputs';
import { fetchPinStatus } from '../lib/plan/store';
import { daysText } from '../lib/priority/view';
import { fetchMasterview } from '../lib/sources/masterview';
import { fetchSorting } from '../lib/sources/sorting';
import { supabase } from '../lib/supabase';
import { formatDateTime } from '../lib/time';
import { go } from '../router';
import { errorBox, esc, fmtInt, header } from '../ui';
import { ADMIN_TITLE } from './hubSwitch';

interface HubRow { hub_slug: string; display_name: string; priority_days: number[] }
interface RoleCap { hub_slug: string; capacity_by_day: number[] }

async function rows<T>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data as T[];
}

const sub = (text: string) => `<span class="ic-when">${esc(text)}</span>`;
const missing = (text: string) => `<span class="c-tag c-tag--ink">${esc(text)}</span>`;
const count = (n: number, one: string, many: string) => `${fmtInt(n)} ${n === 1 ? one : many}`;

export async function renderHubsConfig(root: HTMLElement): Promise<void> {
  root.innerHTML = `
    <main class="c-page c-page--wide">
      ${header({ title: ADMIN_TITLE, sub: 'Qué tiene cada hub y qué le falta.', back: 'Hubs' })}
      <div class="ic-stack" id="hubs-config"><div class="c-skeleton" style="height:420px"></div></div>
    </main>`;
  const box = root.querySelector<HTMLElement>('#hubs-config')!;
  try {
    const [hubs, roles, prio, picks, rules, pins] = await Promise.all([
      rows<HubRow>(supabase.from('ic_hub_config').select('hub_slug, display_name, priority_days').eq('in_plan', true).eq('active', true).order('sort_order').order('hub_slug')),
      rows<RoleCap>(supabase.from('ic_roles').select('hub_slug, capacity_by_day').eq('active', true)),
      rows<{ hub_slug: string }>(supabase.from('ic_priority_rules').select('hub_slug')),
      rows<{ hub_slug: string }>(supabase.from('ic_priority_picks').select('hub_slug')),
      rows<LocationRule & { hub_slug: string }>(supabase.from('ic_location_rules').select('hub_slug, priority, match_regex, normalize_to, kind, group_label, note, active, category').order('priority')),
      fetchPinStatus(),
    ]);
    if (!box.isConnected) return;
    const of = <T extends { hub_slug: string }>(xs: T[], h: HubRow) => xs.filter((x) => x.hub_slug === h.hub_slug);

    box.innerHTML = `
      <div class="c-table-wrap ic-hubs-wrap"><table class="c-table ic-hubs">
        <thead><tr><th>Hub</th><th class="c-num">Capacidad por semana</th><th>Prioridad</th><th>Códigos sin tipo</th><th>PIN del coordinador</th><th><span class="ic-sr">Abrir</span></th></tr></thead>
        <tbody>${hubs.map((h) => {
          const cap = of(roles, h).reduce((s, r) => s + r.capacity_by_day.reduce((a, b) => a + b, 0), 0);
          const nRules = of(prio, h).length;
          const nPicks = of(picks, h).length;
          const since = pins[h.hub_slug];
          return `<tr>
            <th scope="row">${esc(h.display_name)}</th>
            <td class="c-num" data-label="Capacidad por semana"><span>${cap > 0 ? `${fmtInt(cap)} SKUs` : missing('Falta')}</span></td>
            <td data-label="Prioridad"><span>${nRules + nPicks > 0 ? esc([...(nRules ? [count(nRules, 'regla', 'reglas')] : []), ...(nPicks ? [`${fmtInt(nPicks)} a mano`] : [])].join(' · ')) : missing('Sin lista')}${sub(daysText(h.priority_days) || 'sin días')}</span></td>
            <td data-label="Códigos sin tipo"><span data-codes="${esc(h.hub_slug)}"><span class="ic-muted">Leyendo…</span></span></td>
            <td data-label="PIN del coordinador"><span>${since ? `Activo${sub(`desde ${formatDateTime(new Date(since))}`)}` : missing('Falta')}</span></td>
            <td><div class="c-row ic-hubs-go">
              <button class="c-btn c-btn--outline c-btn--sm" data-open="configuracion" data-hub="${esc(h.hub_slug)}" aria-label="${esc(`Configuración de ${h.display_name}`)}">Configuración</button>
              <button class="c-btn c-btn--outline c-btn--sm" data-open="prioridades" data-hub="${esc(h.hub_slug)}" aria-label="${esc(`Lista de prioridad de ${h.display_name}`)}">Prioridad</button>
            </div></td></tr>`;
        }).join('')}</tbody>
      </table></div>
      <p class="c-help">Un código sin tipo se planea como pasillo. Si tiene congelados, probablemente es un congelador: ponle su tipo en Configuración.</p>`;
    box.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLElement>('[data-open]');
      const h = hubs.find((x) => x.hub_slug === b?.dataset.hub);
      if (b && h) go({ name: b.dataset.open as 'configuracion' | 'prioridades', hub: { hub_slug: h.hub_slug, display_name: h.display_name }, admin: true });
    });

    const products = fetchMasterview().then((p) => p.map(toProduct));
    await Promise.all(hubs.map(async (h) => {
      const cell = box.querySelector<HTMLElement>(`[data-codes="${h.hub_slug}"]`)!;
      try {
        const [p, sorting] = await Promise.all([products, fetchSorting(h.hub_slug)]);
        const open = untyped(specialCodes({ products: p, sorting: sorting.items.map(toSortingRow) }, of(rules, h)));
        const frozen = open.filter((c) => c.frozen > 0).length;
        cell.innerHTML = open.length ? `${fmtInt(open.length)}${frozen ? sub(`${fmtInt(frozen)} con congelados`) : ''}` : 'Ninguno';
      } catch {
        cell.textContent = 'No se pudo leer el sorting';
      }
    }));
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudieron cargar los hubs', (e as Error).message);
  }
}
