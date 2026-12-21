import './styles/calii-theme.css';
import './styles/app.css';
import { clearAdminPin } from './lib/adminSession';
import { endDraftSession } from './lib/draftSession';
import { back, startRouter, type View } from './router';
import { paintDraftBar } from './pages/draftBar';
import { renderHubPicker } from './pages/hubPicker';
import { renderHubHome } from './pages/hubHome';
import { renderAdmin } from './pages/admin';
import { renderPlan } from './pages/plan';
import { renderMiDia } from './pages/miDia';
import { renderEstructura } from './pages/estructura';
import { renderPrioridades } from './pages/prioridades';
import { renderConfiguracion } from './pages/configuracion';
import { renderSeguimiento } from './pages/seguimiento';

const root = document.querySelector<HTMLDivElement>('#app');
if (!root) throw new Error('#app not found');

root.addEventListener('click', (e) => {
  if ((e.target as Element).closest('[data-action="back"]')) back();
});

startRouter((view: View) => {
  if (view.name === 'picker' || view.name === 'hub') clearAdminPin(); // left Administración
  if (view.name === 'picker') endDraftSession(); // left the hub
  paintDraftBar();
  switch (view.name) {
    case 'picker': return void renderHubPicker(root);
    case 'hub': return renderHubHome(root, view.hub);
    case 'admin': return void renderAdmin(root);
    case 'plan': return void renderPlan(root, view.hub);
    case 'prioridades': return void renderPrioridades(root, view.hub, view.admin);
    case 'configuracion': return void renderConfiguracion(root, view.hub, view.admin);
    case 'miDia': return void renderMiDia(root, view.hub);
    case 'estructura': return void renderEstructura(root, view.hub);
    case 'seguimiento': return void renderSeguimiento(root, view.hub);
  }
});
