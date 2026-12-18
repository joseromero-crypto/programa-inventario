// Top of Configuración and Lista de prioridad when the admin comes from Administración:
// change hub or screen without going back. Replaces the history entry, so back returns to the overview.
import { supabase } from '../lib/supabase';
import { replace, type HubRef } from '../router';
import { confirmDialog, esc } from '../ui';

export const ADMIN_TITLE = 'Administración';
const SCREENS = [['configuracion', 'Configuración'], ['prioridades', 'Lista de prioridad']] as const;
type Screen = (typeof SCREENS)[number][0];

export async function fetchPlanHubs(): Promise<HubRef[]> {
  const { data, error } = await supabase.from('ic_hub_config').select('hub_slug, display_name').eq('in_plan', true).eq('active', true).order('sort_order').order('hub_slug');
  if (error) throw new Error(error.message);
  return data as HubRef[];
}

export const hubOptions = (hubs: HubRef[], hub: HubRef) => hubs.map((h) => `<option value="${esc(h.hub_slug)}"${h.hub_slug === hub.hub_slug ? ' selected' : ''}>${esc(h.display_name)}</option>`).join('');

/** isDirty: whether the screen has changes that leaving would lose. */
export function mountHubSwitch(el: HTMLElement, screen: Screen, hub: HubRef, isDirty: () => boolean): void {
  el.className = 'ic-switch';
  el.innerHTML = `
    <label class="c-field"><span class="c-label">Hub</span><select class="c-select c-select--sm" data-hub-select>${hubOptions([hub], hub)}</select></label>
    <div class="c-seg ic-seg-full" role="group" aria-label="Pantalla">${SCREENS.map(([name, label]) => `<button data-screen="${name}" class="${name === screen ? 'is-active' : ''}" aria-pressed="${name === screen}">${label}</button>`).join('')}</div>`;
  const select = el.querySelector<HTMLSelectElement>('[data-hub-select]')!;
  let hubs = [hub];
  fetchPlanHubs().then((list) => {
    hubs = list;
    select.innerHTML = hubOptions(list, hub);
  }).catch(() => { /* the current hub stays; the rest of the screen reports connection errors */ });

  const leave = async (name: Screen, to: HubRef) => {
    if (name === screen && to.hub_slug === hub.hub_slug) return;
    const ok = !isDirty() || await confirmDialog({ title: 'Hay cambios sin guardar', text: `Si sales ahora se pierden los cambios de ${hub.display_name}.`, confirm: 'Salir sin guardar', cancel: 'Seguir aquí' });
    if (ok) replace({ name, hub: to, admin: true });
    else select.value = hub.hub_slug;
  };
  select.addEventListener('change', () => void leave(screen, hubs.find((h) => h.hub_slug === select.value) ?? hub));
  el.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-screen]');
    if (b) void leave(b.dataset.screen as Screen, hub);
  });
}
