// Hub › Coordinador: everything that isn't Mi día, behind the hub's PIN (or the admin's). First, how the team is doing.
import { coordinadorOpen, openCoordinador } from '../lib/coordinadorSession';
import { hasLayout } from '../lib/mapa/store';
import { openDrafts } from '../lib/draftSession';
import { checkHubPin } from '../lib/plan/store';
import { go, type HubRef } from '../router';
import { header, navRow, pinDialog } from '../ui';
import { mountHubCumplimiento } from './cumplimiento';

const SCREENS = [['plan', 'Plan'], ['seguimiento', 'Seguimiento'], ['estructura', 'Guía de estructura'], ['prioridades', 'Lista de prioridad'], ['configuracion', 'Configuración']] as const;

/** True once this tab may see the hub's coordinador side. Asks for the PIN if needed; it also opens the hub's drafts. */
export async function askCoordinador(hub: HubRef): Promise<boolean> {
  if (coordinadorOpen(hub.hub_slug)) return true;
  return pinDialog({
    title: `Coordinador de ${hub.display_name}`, text: 'Se pide una vez, hasta que vuelvas a Mi día.', confirm: 'Entrar', busy: 'Revisando…',
    pinLabel: 'PIN del hub o de administración',
    run: async (pin) => {
      await checkHubPin(pin, hub.hub_slug);
      openCoordinador(hub.hub_slug);
      openDrafts(hub.hub_slug);
    },
  });
}

export function renderCoordinador(root: HTMLElement, hub: HubRef): void {
  root.innerHTML = `
    <main class="c-page">
      ${header({ title: 'Coordinador', sub: hub.display_name, back: 'Mi día' })}
      <div class="ic-stack">
        <div class="ic-stack ic-pb0 ic-col" data-comp></div>
        <nav class="c-list">${SCREENS.map(([name, label]) => navRow(label, `data-go="${name}"`)).join('')}</nav>
      </div>
    </main>`;
  root.querySelectorAll<HTMLElement>('[data-go]').forEach((b) => b.addEventListener('click', () => go({ name: b.dataset.go as (typeof SCREENS)[number][0], hub })));
  // Only hubs with a floor map have the screen.
  const guide = root.querySelector<HTMLElement>('[data-go="estructura"]')!;
  void hasLayout(hub.hub_slug).then((yes) => {
    if (!yes || !guide.isConnected) return;
    guide.insertAdjacentHTML('afterend', navRow('Mapa', 'data-map'));
    root.querySelector('[data-map]')!.addEventListener('click', () => go({ name: 'mapa', hub }));
  }).catch((e: Error) => console.error('map check failed', e));
  void mountHubCumplimiento(root.querySelector<HTMLElement>('[data-comp]')!, hub);
}
