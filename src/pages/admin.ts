// Administración (app spec, section 6, screen 6). It opens on Cumplimiento, every hub at once; then Desempeño, Histórico and the products
// flagged in Mi día. Ajustes holds the rest: hubs, the day's files, the state of the data and the hubs' sheets.
// Each tab loads the first time it opens; chosen files survive a change of tab. The ones in FRESH reload every time, so they
// show what was just uploaded. The admin PIN is asked to enter, and uploads use it.
import { adminPin, setAdminPin } from '../lib/adminSession';
import { checkAdminPin } from '../lib/plan/store';
import { back } from '../router';
import { header, pinDialog } from '../ui';
import { renderArchivos } from './archivos';
import { renderCumplimiento } from './cumplimiento';
import { renderDatos } from './datos';
import { renderDesempeno } from './desempeno';
import { renderHistorico } from './historico';
import { renderProgramas } from './programas';
import { renderRevisar } from './revisar';
import { ADMIN_TITLE } from './hubSwitch';
import { renderHubsConfig } from './hubsConfig';

const TABS = [['cumplimiento', 'Cumplimiento', renderCumplimiento], ['desempeno', 'Desempeño', renderDesempeno], ['historico', 'Histórico', renderHistorico], ['revisar', 'Productos a revisar', renderRevisar],
  ['hubs', 'Hubs', renderHubsConfig], ['archivos', 'Archivos', renderArchivos], ['datos', 'Datos', renderDatos], ['programas', 'Programas', renderProgramas]] as const;
/** What is looked at every day goes first; setting things up is one tab with its own row. */
const SETUP = ['hubs', 'archivos', 'datos', 'programas'];

/** Reloaded every time they open. */
const FRESH = new Set<string>(['cumplimiento', 'revisar', 'datos', 'desempeno', 'historico']);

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
        <div class="c-seg ic-seg-full ic-seg-fit ic-seg-wrap" role="group" aria-label="Sección">${TABS.filter(([id]) => !SETUP.includes(id)).map(([id, label]) => `<button data-tab="${id}" aria-pressed="false">${label}</button>`).join('')}<button data-tab="hubs" data-setup aria-pressed="false">Ajustes</button></div>
        <div class="ic-chipset" data-setup-row hidden role="group" aria-label="Ajustes">${TABS.filter(([id]) => SETUP.includes(id)).map(([id, label]) => `<button class="c-chip" data-tab="${id}" aria-pressed="false">${label}</button>`).join('')}</div>
        ${TABS.map(([id]) => `<section data-panel="${id}" hidden></section>`).join('')}
      </div>
    </main>`;
  const open = (id: string) => {
    const setup = SETUP.includes(id);
    const all = root.querySelector<HTMLElement>('[data-setup]')!;
    all.classList.toggle('is-active', setup);
    all.setAttribute('aria-pressed', String(setup));
    root.querySelector<HTMLElement>('[data-setup-row]')!.hidden = !setup;
    for (const [tab, , render] of TABS) {
      const on = tab === id;
      const b = root.querySelector<HTMLElement>(`[data-tab="${tab}"]:not([data-setup])`)!;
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
  root.querySelectorAll('.c-seg, [data-setup-row]').forEach((nav) => nav.addEventListener('click', (e) => {
    const id = (e.target as Element).closest<HTMLElement>('[data-tab]')?.dataset.tab;
    if (id) open(id);
  }));
  open('cumplimiento');
}
