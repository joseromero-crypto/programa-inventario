// Administración › Productos a revisar: products someone didn't find on their rack ("No está ahí" in Mi día), per hub.
// Either Retool's inventory or the sorting is wrong. One leaves when it's marked as solved here, or by itself
// when Retool shows the product confirmed after it was flagged.
import { adminPin } from '../lib/adminSession';
import { fetchFlags, type Flag } from '../lib/flags';
import { solveFlag } from '../lib/plan/store';
import { supabase } from '../lib/supabase';
import { formatDay, localDate } from '../lib/time';
import { errorBox, esc, fmtInt, toast } from '../ui';

interface Role { hub_slug: string; role_key: string; label: string }

export async function renderRevisar(box: HTMLElement): Promise<void> {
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
