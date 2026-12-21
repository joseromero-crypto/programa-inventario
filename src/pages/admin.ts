// Administración (app spec, section 6, screen 6): hubs, the day's files, the hubs' sheets, products flagged in Mi día, the state of the data and Desempeño,
// in one screen. Each tab loads the first time it opens; chosen files survive a change of tab. Productos a revisar, Datos and
// Desempeño reload every time, so they show what was just uploaded. The admin PIN is asked to enter, and uploads use it.
import { adminPin, setAdminPin } from '../lib/adminSession';
import { checkAdminPin } from '../lib/plan/store';
import { back } from '../router';
import { header, pinDialog } from '../ui';
import { renderArchivos } from './archivos';
import { renderDatos } from './datos';
import { renderDesempeno } from './desempeno';
import { renderProgramas } from './programas';
import { renderRevisar } from './revisar';
import { ADMIN_TITLE } from './hubSwitch';
import { renderHubsConfig } from './hubsConfig';

const TABS = [['hubs', 'Hubs', renderHubsConfig], ['archivos', 'Archivos', renderArchivos], ['programas', 'Programas', renderProgramas], ['revisar', 'Productos a revisar', renderRevisar], ['datos', 'Datos', renderDatos], ['desempeno', 'Desempeño', renderDesempeno]] as const;

/** Reloaded every time they open. */
const FRESH = new Set<string>(['revisar', 'datos', 'desempeno']);

export async function renderAdmin(root: HTMLElement): Promise<void> {
  if (adminPin() === null) {
    root.innerHTML = `<main class="c-page c-page--wide">${header({ title: ADMIN_TITLE, back: 'Hubs' })}</main>`;
    const ok = await pinDialog({
      title: 'Entrar a Administración', text: 'Se pide una vez, hasta que vuelvas a la lista de hubs.', confirm: 'Entrar', busy: 'Revisando…',
      run: async (pin) => {
        await checkAdminPin(pin);
        setAdminPin(pin);
      },
    });
    if (!ok) return back();
  }
  root.innerHTML = `
    <main class="c-page c-page--wide">
      ${header({ title: ADMIN_TITLE, back: 'Hubs' })}
      <div class="ic-stack">
        <div class="c-seg ic-seg-full ic-seg-fit ic-seg-wrap" role="group" aria-label="Sección">${TABS.map(([id, label]) => `<button data-tab="${id}" aria-pressed="false">${label}</button>`).join('')}</div>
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
      if (!on || (panel.firstElementChild && !FRESH.has(tab))) continue;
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
