import { go, type HubRef } from '../router';
import { header, navRow } from '../ui';

export function renderHubHome(root: HTMLElement, hub: HubRef): void {
  root.innerHTML = `
    <main class="c-page">
      ${header({ title: hub.display_name, back: 'Hubs' })}
      <nav class="c-list">
        ${navRow('Mi día', 'data-go="miDia"')}
        ${navRow('Plan', 'data-go="plan"')}
        ${navRow('Seguimiento', 'data-go="seguimiento"')}
        ${navRow('Guía de estructura', 'data-go="estructura"')}
      </nav>
      <section class="ic-section">
        <h2 class="c-label">Administración</h2>
        <nav class="c-list">
          ${navRow('Lista de prioridad', 'data-go="prioridades"')}
          ${navRow('Configuración', 'data-go="configuracion"')}
          ${navRow('Fuentes de datos', 'data-go="fuentes"')}
        </nav>
      </section>
    </main>`;
  root.querySelectorAll<HTMLElement>('[data-go]').forEach((b) => b.addEventListener('click', () => {
    const name = b.dataset.go as 'miDia' | 'estructura' | 'plan' | 'seguimiento' | 'prioridades' | 'configuracion' | 'fuentes';
    go({ name, hub });
  }));
}
