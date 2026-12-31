// In-memory navigation. Every page load starts at the hub picker (no remembered state);
// history entries carry the view so the phone's back button works inside the app.
export interface HubRef { hub_slug: string; display_name: string }
export type View =
  | { name: 'picker' }
  /** What a hub opens on: the team's screen. */
  | { name: 'miDia'; hub: HubRef }
  /** From here down, behind the hub's PIN. */
  | { name: 'coordinador'; hub: HubRef }
  | { name: 'admin' }
  | { name: 'plan'; hub: HubRef }
  | { name: 'estructura'; hub: HubRef }
  | { name: 'mapa'; hub: HubRef }
  /** admin: opened from Administración, with the hub selector on top. */
  | { name: 'prioridades'; hub: HubRef; admin?: boolean }
  | { name: 'configuracion'; hub: HubRef; admin?: boolean }
  | { name: 'seguimiento'; hub: HubRef };

/** A history entry: the view plus its position, so a blocked back/forward can be undone exactly. */
interface Entry { view: View; i: number }

type Renderer = (view: View) => void;
let render: Renderer = () => {};
let current: Entry = { view: { name: 'picker' }, i: 0 };

/** A PIN dialog (or any other blocking modal) must be answered with its own buttons. */
const modalOpen = () => document.querySelector('.c-modal-bg.is-open') !== null;

export function startRouter(r: Renderer): void {
  render = r;
  current = { view: { name: 'picker' }, i: 0 };
  history.replaceState(current, '');
  window.addEventListener('popstate', (e) => {
    try {
      const next = (e.state as Entry | null) ?? { view: { name: 'picker' }, i: 0 };
      if (next.i === current.i) return; // our own undo of a blocked step
      if (modalOpen()) {
        history.go(current.i - next.i); // stay put; history length is unchanged
        return;
      }
      current = next;
      render(current.view);
    } catch (x) {
      console.error('back navigation failed', x);
    }
  });
  render(current.view);
}

export function go(view: View): void {
  current = { view, i: current.i + 1 };
  history.pushState(current, '');
  window.scrollTo(0, 0);
  render(view);
}

/** Changes the view in place: back goes to wherever this entry came from. */
export function replace(view: View): void {
  current = { view, i: current.i };
  history.replaceState(current, '');
  window.scrollTo(0, 0);
  render(view);
}

/** Paints the current view again. */
export function refresh(): void {
  render(current.view);
}

export function back(): void {
  history.back();
}
