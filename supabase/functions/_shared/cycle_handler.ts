// ic-cycle's request handling, without Deno or supabase-js: the morning script saves and starts each hub's next plan
// (migration 0025), and adds the racks that appear during a cycle (0026). Only with the ingest secret. The database checks the dates again.
import { json, secretMatches } from './auth.ts';
import { parseAdminRequest, sqlError } from './plan_admin.ts';

export const MAX_BODY = 5_000_000;

const ERRORS: Record<string, string> = {
  IC_NO_ACTIVE: 'El hub no tiene plan activo.',
  IC_CYCLE_RUNNING: 'El ciclo activo todavía no termina.',
  IC_CYCLE_START: 'El plan no empieza después del ciclo activo.',
};

export async function handleCycle(raw: string, secret: string | null, deps: { ingestSecret: string | undefined; rpc: (fn: string, args: Record<string, unknown>) => Promise<unknown> }): Promise<Response> {
  if (!(await secretMatches(secret, deps.ingestSecret))) return json({ error: 'No autorizado.' }, 401);
  let b: { action?: unknown; plan?: unknown; hub_slug?: unknown; plan_id?: unknown; add?: unknown; remove?: unknown } | null = null;
  try {
    if (raw.length <= MAX_BODY) b = JSON.parse(raw);
  } catch { /* answered below */ }
  let call: [string, Record<string, unknown>];
  if (b?.action === 'save') {
    const p = parseAdminRequest({ action: 'save_draft', plan: b.plan });
    if (!p.ok) return json({ error: p.error }, 400);
    call = ['ic_cycle_save', { p: (p.value as { plan: unknown }).plan }];
  } else if (b?.action === 'activate' && typeof b.hub_slug === 'string') call = ['ic_cycle_activate', { p_hub: b.hub_slug }];
  else if (b?.action === 'racks' && typeof b.hub_slug === 'string' && Number.isInteger(b.plan_id) && Array.isArray(b.add) && Array.isArray(b.remove) && b.add.length <= 20) {
    call = ['ic_plan_new_racks', { p: { hub_slug: b.hub_slug, plan_id: b.plan_id, add: b.add, remove: b.remove } }];
  } else return json({ error: 'Solicitud inválida.' }, 400);
  try {
    return json(await deps.rpc(...call));
  } catch (e) {
    const message = (e as Error).message;
    const own = ERRORS[/IC_[A-Z_]+/.exec(message)?.[0] ?? ''];
    if (own) return json({ error: own }, 409);
    const { status, error } = sqlError(message);
    return json({ error }, status);
  }
}
