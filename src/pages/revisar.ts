// Administración › Productos a revisar: products someone didn't find on their rack ("No está ahí" in Mi día), per hub.
// Either Retool's inventory or the sorting is wrong. One leaves when it's marked as solved here, or by itself
// when Retool shows the product confirmed after it was flagged.
// Below, per hub: products confirmed among another rack's products (positions.ts), so their sorting may be wrong.
import { adminPin } from '../lib/adminSession';
import { fetchFlags, type Flag } from '../lib/flags';
import { loadGeneratorInput } from '../lib/plan/inputs';
import { suggestPositions, type Suggestion } from '../lib/positions';
import { currentLocations, fetchConf } from '../lib/seguimiento/data';
import { syncServerNow } from '../lib/sources/clock';
import { solveFlag } from '../lib/plan/store';
import { supabase } from '../lib/supabase';
import { addDays, formatDay, localDate } from '../lib/time';
import { errorBox, esc, fmtInt, toast } from '../ui';
import { fetchPlanHubs, hubOptions } from './hubSwitch';

interface Role { hub_slug: string; role_key: string; label: string }

const WINDOW_DAYS = 28;

export async function renderRevisar(root: HTMLElement): Promise<void> {
  root.className = 'ic-stack';
  root.innerHTML = '<div></div><div></div>';
  const [flags, positions] = [...root.children] as HTMLElement[];
  await Promise.all([renderFlags(flags!), renderPositions(positions!, root.parentElement!)]);
}

// ───────────── possible wrong positions ─────────────

/** panel remembers the hub while Administración is open, like Desempeño. */
async function renderPositions(box: HTMLElement, panel: HTMLElement): Promise<void> {
  box.className = 'ic-stack';
  try {
    const hubs = await fetchPlanHubs();
    const first = hubs.find((h) => h.hub_slug === panel.dataset.hub) ?? hubs[0];
    if (!box.isConnected || !first) return;
    box.innerHTML = `
      <h2 class="c-h2">Posibles posiciones equivocadas</h2>
      <p class="c-help">Productos que se confirmaron en medio de los de otro pasillo o de un estante que no es el de al lado, en 2 días distintos o más de las últimas 4 semanas. Salen solos cuando se corrige su posición en el sorting.</p>
      <label class="c-field ic-des-hub"><span class="c-label">Hub</span><select class="c-select c-select--sm">${hubOptions(hubs, first)}</select></label>
      <div data-list></div>`;
    const show = (slug: string) => {
      panel.dataset.hub = slug;
      const list = document.createElement('div'); // a new one per hub: a slow answer for the previous one is dropped
      box.querySelector('[data-list]')!.replaceChildren(list);
      void positionsOf(list, slug);
    };
    box.querySelector('select')!.addEventListener('change', (e) => show((e.target as HTMLSelectElement).value));
    show(first.hub_slug);
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudieron cargar los hubs', (e as Error).message);
  }
}

async function positionsOf(list: HTMLElement, hub: string): Promise<void> {
  list.innerHTML = '<div class="c-skeleton" style="height:180px"></div>';
  try {
    const today = await syncServerNow();
    const [loaded, conf, roles] = await Promise.all([
      loadGeneratorInput(hub),
      fetchConf(hub, addDays(today, -WINDOW_DAYS), today),
      supabase.from('ic_roles').select('role_key, label').eq('hub_slug', hub),
    ]);
    if (roles.error) throw new Error(roles.error.message);
    if (!list.isConnected) return;
    const found = suggestPositions({ rows: conf.rows, locations: currentLocations(loaded) });
    const who = (i: number) => {
      const [role, name] = conf.who[i] ?? ['', null];
      return role === 'extra' ? name ?? 'Un coordinador' : (roles.data as Pick<Role, 'role_key' | 'label'>[]).find((r) => r.role_key === role)?.label ?? role;
    };
    const now = (s: Suggestion) => (s.now.length ? `El sorting dice ${s.now.join(' y ')}` : s.aisle ? `Sin estante, pasillo ${s.aisle}` : 'Sin posición en el sorting');
    list.innerHTML = found.length ? `
      <section class="c-card ic-card">
        <div class="c-between"><h3 class="ic-subhead ic-mt0">Revisar en el estante</h3><span class="c-tag c-num">${fmtInt(found.length)}</span></div>
        <ul class="ic-prods">${found.map((s) => `
          <li><span class="ic-pick-name">${esc(s.name)}
              <span class="ic-when">${esc(`${now(s)} · ${s.sku}`)}</span>
              <span class="ic-when">${esc(`${who(s.who)} lo confirmó junto con ${s.rack} el ${formatDay(s.day)}; pasó en ${fmtInt(s.days)} días`)}</span></span>
            <span class="ic-prod-flag"><span class="ic-when">Quizá está en</span><b class="ic-nowrap">${esc(s.rack)}</b></span></li>`).join('')}</ul>
      </section>` : '<div class="c-empty">Ningún producto se confirmó en otro lugar más de un día.</div>';
  } catch (e) {
    if (list.isConnected) list.innerHTML = errorBox('No se pudieron buscar posiciones', (e as Error).message);
  }
}

// ───────────── "No está ahí" ─────────────

async function renderFlags(box: HTMLElement): Promise<void> {
  box.className = 'ic-stack';
  box.innerHTML = '<div class="c-skeleton" style="height:220px"></div>';
  let flags: Flag[];
  let names: Map<string, string>;
  let roles: Role[];
  try {
    const [f, h, r] = await Promise.all([
      fetchFlags(null),
      supabase.from('ic_hub_config').select('hub_slug, display_name').order('sort_order'),
      supabase.from('ic_roles').select('hub_slug, role_key, label'),
    ]);
    if (h.error ?? r.error) throw new Error((h.error ?? r.error)!.message);
    flags = f.filter((x) => x.open);
    names = new Map((h.data as { hub_slug: string; display_name: string }[]).map((x) => [x.hub_slug, x.display_name]));
    roles = r.data as Role[];
  } catch (e) {
    if (box.isConnected) box.innerHTML = errorBox('No se pudieron cargar los productos a revisar', (e as Error).message);
    return;
  }
  const label = (f: Flag) => roles.find((r) => r.hub_slug === f.hub_slug && r.role_key === f.role)?.label ?? f.role;
  const paint = () => {
    const cards = [...names].map(([slug, name]) => {
      const mine = flags.filter((f) => f.hub_slug === slug);
      if (!mine.length) return '';
      return `
        <section class="c-card ic-card">
          <div class="c-between"><h2 class="ic-subhead ic-mt0">${esc(name)}</h2><span class="c-tag c-num">${fmtInt(mine.length)}</span></div>
          <ul class="ic-prods">${mine.map((f) => `
            <li><span class="ic-pick-name">${esc(f.name)}
                <span class="ic-when">${esc([f.rack, f.place, f.sku, f.qty === null ? '' : `${fmtInt(f.qty)} en el sistema`].filter(Boolean).join(' · '))}</span>
                <span class="ic-when">${esc(`${label(f)} lo marcó el ${formatDay(localDate(new Date(f.created_at)))}; el estante tocaba el ${formatDay(f.due_day)}`)}</span></span>
              <button class="c-btn c-btn--outline c-btn--sm" data-solve="${f.id}">Resuelto</button></li>`).join('')}</ul>
        </section>`;
    }).join('');
    box.innerHTML = `
      <p class="c-help">Productos que alguien buscó en su estante y no encontró. Puede estar mal el inventario de Retool o su posición en el sorting. Salen al tocar «Resuelto», o solos cuando Retool los muestre confirmados.</p>
      ${cards || '<div class="c-empty">No hay productos a revisar.</div>'}`;
  };
  if (!box.isConnected) return;
  paint();
  box.addEventListener('click', async (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('[data-solve]');
    const f = b && flags.find((x) => x.id === Number(b.dataset.solve));
    const pin = adminPin();
    if (!b || !f || pin === null) return;
    b.disabled = true;
    try {
      await solveFlag(pin, f.hub_slug, f.id);
      flags = flags.filter((x) => x !== f);
      if (box.isConnected) paint();
    } catch (x) {
      b.disabled = false;
      toast((x as Error).message);
    }
  });
}
