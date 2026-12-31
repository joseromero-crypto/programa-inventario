// ic-admin: every write of the app, behind a PIN. Thin wrapper: the PIN check, permissions, validation
// and messages live in ../_shared/admin_handler.ts (Vitest-tested); each write is one SQL transaction
// (migrations 0008, 0009, 0011, 0013, 0014, 0027).
//
//   POST, header `x-admin-pin` = IC_ADMIN_PIN secret, or the PIN of the hub being written
//   Admin PIN, any hub:
//     ping · save_draft { plan } · import_program { plan } · activate { plan_id } · edit_start { plan_id, replace } · edit_publish / edit_discard { plan_id }
//     close_preview / close_apply { plan_id, week, … }
//     save_priorities { hub_slug, rules, picks } · copy_priorities { hub_slug, to }
//     save_location_rules { hub_slug, rules } · set_hub_pin { hub_slug, pin | null } · solve_flag { hub_slug, id }
//   Admin PIN, or the hub's own PIN:
//     unlock { hub_slug } · move { plan_id, slot_unit_id, day, role } (drafts only)
//     save_schedule { hub_slug, priority_days, cold_days, freezer_days, roles }
//     save_layout { hub_slug, base_version, layout }
//
// Called from the browser, so it answers CORS preflight. verify_jwt = false (anon app, PIN auth).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { json } from '../_shared/auth.ts';
import { handleAdmin } from '../_shared/admin_handler.ts';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, x-admin-pin, authorization, apikey, x-client-info',
};

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    console.error(fn, error.message);
    throw new Error(error.message);
  }
  return data as T;
}

async function planHub(planId: number): Promise<string | null> {
  const { data, error } = await db.from('ic_plans').select('hub_slug').eq('id', planId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as { hub_slug: string } | null)?.hub_slug ?? null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405, CORS);
  // Read the whole body before answering, even on a wrong PIN: answering a large upload (a saved
  // plan) before it is read leaves browsers waiting forever.
  const text = await req.text();
  return handleAdmin(text, req.headers.get('x-admin-pin'), { adminPin: Deno.env.get('IC_ADMIN_PIN'), rpc, planHub }, CORS);
});
