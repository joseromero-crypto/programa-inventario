// ic-admin: coordinator writes, behind the admin PIN. Thin wrapper: validation, error messages and
// the weekly-close logic live in ../_shared (Vitest-tested); each write is one SQL transaction
// (migrations 0008, 0009).
//
//   POST, header `x-admin-pin` = IC_ADMIN_PIN secret
//     { action: 'ping' }                                          → { ok: true }
//     { action: 'save_draft', plan: DraftPayload }                → { plan_id, cycle_no, slots, units, replaced_drafts }
//     { action: 'move', plan_id, slot_unit_id, day, role }        → { ok, unit_key, slot_id }   (drafts only)
//     { action: 'activate', plan_id }                             → { ok, plan_id, previous_plan }
//     { action: 'close_preview', plan_id, week, sorting_version, units, weekly }
//                                                                  → summary + changes + fingerprint (nothing written)
//     { action: 'close_apply', ...same, expect: fingerprint }     → { ok, week, added, removed }
//
// Called from the browser, so it answers CORS preflight. verify_jwt = false (anon app, PIN auth).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { json, secretMatches } from '../_shared/auth.ts';
import { parseAdminRequest, rpcCall, sqlError } from '../_shared/plan_admin.ts';
import { applyPayload, closeInput, cycleEnd, parseCloseRequest, previewBody, type CloseContext, type CloseRequest, type ConfForPlan } from '../_shared/close_admin.ts';
import { computeClose } from '../_shared/week_close.ts';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, x-admin-pin, authorization, apikey, x-client-info',
};
const ACTOR = 'coordinador (PIN)';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    console.error(fn, error.message);
    throw error;
  }
  return data as T;
}

async function weekClose(req: CloseRequest): Promise<Response> {
  try {
    const ctx = await rpc<CloseContext | null>('ic_close_context', { p_plan_id: req.plan_id });
    if (!ctx) return json({ error: 'El plan ya no existe. Recarga la página.' }, 404, CORS);
    const conf = await rpc<ConfForPlan>('ic_conf_for_plan', { p_hub: ctx.plan.hub_slug, p_from: ctx.plan.cycle_start, p_to: cycleEnd(ctx.plan.cycle_start, ctx.plan.cycle_weeks) });
    const result = computeClose(closeInput(req, ctx, conf));
    if (req.action === 'close_preview') return json(previewBody(result), 200, CORS);
    if (!result.canApply) return json({ error: result.blockers[0] ?? 'No se puede cerrar.' }, 409, CORS);
    if (result.fingerprint !== req.expect) {
      return json({ error: 'Los datos cambiaron desde la vista previa (confirmaciones o sorting). Prepara el cierre de nuevo.' }, 409, CORS);
    }
    return json(await rpc('ic_week_close_apply', { p: applyPayload(req.plan_id, result, req.week), p_actor: ACTOR }), 200, CORS);
  } catch (e) {
    const err = sqlError((e as Error).message ?? String(e));
    return json({ error: err.error }, err.status, CORS);
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405, CORS);
  // Read the whole body before answering, even on a wrong PIN: answering a large upload (a saved
  // plan) before it is read leaves browsers waiting forever.
  const text = await req.text();
  if (!(await secretMatches(req.headers.get('x-admin-pin'), Deno.env.get('IC_ADMIN_PIN')))) {
    return json({ error: 'PIN incorrecto' }, 401, CORS);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'invalid JSON' }, 400, CORS);
  }
  const action = (body as { action?: unknown } | null)?.action;
  if (action === 'close_preview' || action === 'close_apply') {
    const r = parseCloseRequest(body as Record<string, unknown>);
    return typeof r === 'string' ? json({ error: r }, 400, CORS) : weekClose(r);
  }
  const parsed = parseAdminRequest(body);
  if (!parsed.ok) return json({ error: parsed.error }, 400, CORS);

  const call = rpcCall(parsed.value, ACTOR);
  if (!call) return json({ ok: true }, 200, CORS);
  const { data, error } = await db.rpc(call.fn, call.args);
  if (error) {
    console.error(call.fn, error.message);
    const e = sqlError(error.message);
    return json({ error: e.error }, e.status, CORS);
  }
  return json(data, 200, CORS);
});
