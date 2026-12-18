import './styles/calii-theme.css';
import './styles/app.css';
import { back, startRouter, type View } from './router';
import { renderHubPicker } from './pages/hubPicker';
import { renderHubHome } from './pages/hubHome';
import { renderFuentes } from './pages/fuentes';
import { renderArchivos } from './pages/archivos';
import { renderPlan } from './pages/plan';
import { renderMiDia } from './pages/miDia';
import { renderEstructura } from './pages/estructura';
import { renderPrioridades } from './pages/prioridades';
import { renderConfiguracion } from './pages/configuracion';
import { renderHubsConfig } from './pages/hubsConfig';
import { renderSeguimiento } from './pages/seguimiento';

const root = document.querySelector<HTMLDivElement>('#app');
if (!root) throw new Error('#app not found');

root.addEventListener('click', (e) => {
  if ((e.target as Element).closest('[data-action="back"]')) back();
});

startRouter((view: View) => {
  switch (view.name) {
    case 'picker': return void renderHubPicker(root);
    case 'hub': return renderHubHome(root, view.hub);
    case 'fuentes': return void renderFuentes(root, view.hub);
    case 'archivos': return void renderArchivos(root, view.hub);
    case 'plan': return void renderPlan(root, view.hub);
    case 'hubsConfig': return void renderHubsConfig(root);
    case 'prioridades': return void renderPrioridades(root, view.hub, view.admin);
    case 'configuracion': return void renderConfiguracion(root, view.hub, view.admin);
    case 'miDia': return void renderMiDia(root, view.hub);
    case 'estructura': return void renderEstructura(root, view.hub);
    case 'seguimiento': return void renderSeguimiento(root, view.hub);
  }
});
