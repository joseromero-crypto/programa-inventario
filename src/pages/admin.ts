// Administración (app spec, section 6, screen 6): hubs, the day's files and the state of the data, in one
// screen. Each tab loads the first time it opens; chosen files survive a change of tab. Datos reloads
// every time, so it shows what was just uploaded.
import { header } from '../ui';
import { renderArchivos } from './archivos';
import { renderDatos } from './datos';
import { ADMIN_TITLE } from './hubSwitch';
import { renderHubsConfig } from './hubsConfig';

const TABS = [['hubs', 'Hubs', renderHubsConfig], ['archivos', 'Archivos', renderArchivos], ['datos', 'Datos', renderDatos]] as const;

export function renderAdmin(root: HTMLElement): void {
  root.innerHTML = `
    <main class="c-page c-page--wide">
      ${header({ title: ADMIN_TITLE, back: 'Hubs' })}
      <div class="ic-stack">
        <div class="c-seg ic-seg-full" role="group" aria-label="Sección">${TABS.map(([id, label]) => `<button data-tab="${id}" aria-pressed="false">${label}</button>`).join('')}</div>
        ${TABS.map(([id]) => `<section data-panel="${id}" hidden></section>`).join('')}
      </div>
    </main>`;
  const open = (id: string) => {
    for (const [tab, , render] of TABS) {
      const on = tab === id;
      const b = root.querySelector<HTMLElement>(`[data-tab="${tab}"]`)!;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
      const panel = root.querySelector<HTMLElement>(`[data-panel="${tab}"]`)!;
      panel.hidden = !on;
      if (!on || (panel.firstElementChild && tab !== 'datos')) continue;
      const box = document.createElement('div');
      panel.replaceChildren(box);
      void render(box);
    }
  };
  root.querySelector('.c-seg')!.addEventListener('click', (e) => {
    const id = (e.target as Element).closest<HTMLElement>('[data-tab]')?.dataset.tab;
    if (id) open(id);
  });
  open('hubs');
}
