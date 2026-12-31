import './styles/calii-theme.css';
import './styles/app.css';
import { clearAdminPin } from './lib/adminSession';
import { closeCoordinador, coordinadorOpen } from './lib/coordinadorSession';
import { draftShown, endDraftSession } from './lib/draftSession';
import { back, refresh, startRouter, type View } from './router';
import { paintDraftBar } from './pages/draftBar';
import { renderHubPicker } from './pages/hubPicker';
import { renderAdmin } from './pages/admin';
import { askCoordinador, renderCoordinador } from './pages/coordinador';
import { renderPlan } from './pages/plan';
import { renderMiDia } from './pages/miDia';
import { renderEstructura } from './pages/estructura';
import { renderMapa } from './pages/mapa';
import { renderPrioridades } from './pages/prioridades';
import { renderConfiguracion } from './pages/configuracion';
import { renderSeguimiento } from './pages/seguimiento';

const root = document.querySelector<HTMLDivElement>('#app');
if (!root) throw new Error('#app not found');

root.addEventListener('click', (e) => {
  if ((e.target as Element).closest('[data-action="back"]')) back();
});

startRouter((view: View) => {
  if (view.name === 'picker' || view.name === 'miDia') clearAdminPin(); // left Administración
  if (view.name === 'picker') endDraftSession(); // left the hub
  // Mi día is the team's screen: going back to it locks the rest, except to look at a draft on it.
  if (view.name === 'picker' || (view.name === 'miDia' && !draftShown())) closeCoordinador();
  paintDraftBar();
  switch (view.name) {
    case 'picker': return void renderHubPicker(root);
    case 'miDia': return void renderMiDia(root, view.hub);
    case 'admin': return void renderAdmin(root);
  }
  // The browser's forward button can land here with the PIN already forgotten.
  if (!coordinadorOpen(view.hub.hub_slug)) {
    root.innerHTML = '';
    return void askCoordinador(view.hub).then((ok) => (ok ? refresh() : back()));
  }
  switch (view.name) {
    case 'coordinador': return renderCoordinador(root, view.hub);
    case 'plan': return void renderPlan(root, view.hub);
    case 'prioridades': return void renderPrioridades(root, view.hub, view.admin);
    case 'configuracion': return void renderConfiguracion(root, view.hub, view.admin);
    case 'estructura': return void renderEstructura(root, view.hub);
    case 'mapa': return void renderMapa(root, view.hub);
    case 'seguimiento': return void renderSeguimiento(root, view.hub);
  }
});
