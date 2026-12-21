// The bar over every screen while the draft is shown in place of the active plan. It lives outside #app, so
// no screen can be painted without it.
import { draftShown, hideDraft } from '../lib/draftSession';
import { refresh } from '../router';
import { esc } from '../ui';

export function paintDraftBar(): void {
  let bar = document.querySelector<HTMLElement>('.ic-draft-bar');
  const hub = draftShown();
  if (!hub) return void bar?.remove();
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'ic-draft-bar';
    bar.setAttribute('role', 'status');
    document.body.prepend(bar);
    bar.addEventListener('click', (e) => {
      if (!(e.target as Element).closest('button')) return;
      hideDraft();
      refresh();
    });
  }
  bar.innerHTML = `<span><b>Estás viendo el borrador de ${esc(hub.display_name)}.</b> Mi día y Seguimiento lo muestran solo en esta pestaña.</span><button class="c-btn c-btn--outline c-btn--sm">Salir del borrador</button>`;
}
