// ic-admin's request handling, without Deno or supabase-js: the PIN check, what each PIN may do, and
// the call for each action. The database is passed in, so the same code runs in the Edge Function and
// in the tests.
import { hashPin, json, pinMatches, secretMatches, type StoredPin } from './auth.ts';
import { configCall, isConfigAction, mayRun, parseConfigRequest, type Access } from './config_admin.ts';
import { applyPayload, closeInput, cycleEnd, parseCloseRequest, previewBody, type CloseContext, type CloseRequest, type ConfForPlan } from './close_admin.ts';
import { parseAdminRequest, rpcCall, sqlError } from './plan_admin.ts';
import { computeClose } from './week_close.ts';

export interface AdminDeps {
  adminPin: string | undefined;
  /** Calls a SQL function with the service role. Throws an Error with the Postgres message. */
  rpc: <T>(fn: string, args: Record<string, unknown>) => Promise<T>;
  /** The hub a plan belongs to; null = no such plan. */
  planHub: (planId: number) => Promise<string | null>;
}

const WRONG = 'PIN incorrecto';
const NOT_ALLOWED = 'Este PIN es de coordinador: solo cambia capacidades, días, movimientos del plan y el mapa de su hub. Lo demás necesita el PIN de administración.';

/** The admin PIN, or the PIN of the hub being written. The admin PIN is tried first. */
async function identify(pin: string | null, hub: string | null, deps: AdminDeps): Promise<Access | { error: string; status: number }> {
  if (await secretMatches(pin, deps.adminPin)) return { role: 'admin' };
  if (!pin || !hub) return { error: WRONG, status: 401 };
  const stored = await deps.rpc<(StoredPin & { locked: boolean }) | null>('ic_hub_pin_get', { p_hub: hub });
  if (!stored) return { error: WRONG, status: 401 };
  if (stored.locked) return { error: 'Demasiados intentos con el PIN de este hub. Espera 15 minutos.', status: 429 };
  const ok = await pinMatches(pin, stored);
  await deps.rpc('ic_hub_pin_attempt', { p_hub: hub, p_ok: ok });
  return ok ? { role: 'coordinator', hub } : { error: WRONG, status: 401 };
}

async function weekClose(req: CloseRequest, actor: string, deps: AdminDeps, headers: Record<string, string>): Promise<Response> {
  const ctx = await deps.rpc<CloseContext | null>('ic_close_context', { p_plan_id: req.plan_id });
  if (!ctx) return json({ error: 'El plan ya no existe. Recarga la página.' }, 404, headers);
  const conf = await deps.rpc<ConfForPlan>('ic_conf_for_plan', { p_hub: ctx.plan.hub_slug, p_from: ctx.plan.cycle_start, p_to: cycleEnd(ctx.plan.cycle_start, ctx.plan.cycle_weeks) });
  const result = computeClose(closeInput(req, ctx, conf));
  if (req.action === 'close_preview') return json(previewBody(result), 200, headers);
  if (!result.canApply) return json({ error: result.blockers[0] ?? 'No se puede cerrar.' }, 409, headers);
  if (result.fingerprint !== req.expect) {
    return json({ error: 'Los datos cambiaron desde la vista previa (confirmaciones o sorting). Prepara el cierre de nuevo.' }, 409, headers);
  }
  return json(await deps.rpc('ic_week_close_apply', { p: applyPayload(req.plan_id, result, req.week), p_actor: actor }), 200, headers);
}

export async function handleAdmin(text: string, pin: string | null, deps: AdminDeps, headers: Record<string, string> = {}): Promise<Response> {
  const err = (error: string, status: number) => json({ error }, status, headers);
  let body: Record<string, unknown> | null = null;
  try {
    const b: unknown = JSON.parse(text);
    if (typeof b === 'object' && b !== null && !Array.isArray(b)) body = b as Record<string, unknown>;
  } catch {
    // answered after the PIN check, like any other bad request
  }
  try {
    const action = typeof body?.action === 'string' ? body.action : '';
    // The hub comes from the plan itself for plan actions: a hub_slug sent next to a plan_id is ignored.
    let hub: string | null = null;
    if (body && 'plan_id' in body) hub = Number.isSafeInteger(body.plan_id) ? await deps.planHub(body.plan_id as number) : null;
    else if (action === 'save_draft' || action === 'import_program') hub = ((body?.plan as Record<string, unknown> | null)?.hub_slug as string | undefined) ?? null;
    else if (typeof body?.hub_slug === 'string') hub = body.hub_slug.trim();

    const access = await identify(pin, typeof hub === 'string' ? hub : null, deps);
    if ('error' in access) return err(access.error, access.status);
    if (!body) return err('invalid JSON', 400);
    if (!mayRun(access, action, hub)) return err(NOT_ALLOWED, 403);
    const actor = access.role === 'admin' ? 'administrador (PIN)' : `coordinador ${access.hub} (PIN)`;

    if (action === 'close_preview' || action === 'close_apply') {
      const r = parseCloseRequest(body);
      return typeof r === 'string' ? err(r, 400) : await weekClose(r, actor, deps, headers);
    }
    if (isConfigAction(action)) {
      const r = parseConfigRequest(body);
      if (typeof r === 'string') return err(r, 400);
      if (r.action === 'set_hub_pin' && r.pin !== null && (await secretMatches(r.pin, deps.adminPin))) return err('El PIN del hub no puede ser igual al de administración.', 400);
      const call = configCall(r, actor, r.action === 'set_hub_pin' && r.pin !== null ? await hashPin(r.pin) : null);
      return json(await deps.rpc(call.fn, call.args), 200, headers);
    }
    const parsed = parseAdminRequest(body);
    if (!parsed.ok) return err(parsed.error, 400);
    const call = rpcCall(parsed.value, actor);
    return json(call ? await deps.rpc(call.fn, call.args) : { ok: true, role: access.role }, 200, headers);
  } catch (e) {
    const x = sqlError((e as Error).message ?? String(e));
    return err(x.error, x.status);
  }
}
