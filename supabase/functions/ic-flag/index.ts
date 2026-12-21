// ic-flag: "No está ahí" in Mi día. Thin wrapper: checks and messages live in ../_shared/flag_handler.ts
// (Vitest-tested); each write is one SQL function (migration 0014).
//
//   POST { action: 'add', hub_slug, sku, rack, place, qty, role, due_day } → { id }
//   POST { action: 'undo', hub_slug, id }
//
// No PIN. verify_jwt = false (anon app); called from the browser, so it answers CORS preflight.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { json } from '../_shared/auth.ts';
import { handleFlag } from '../_shared/flag_handler.ts';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization, apikey, x-client-info',
};

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405, CORS);
  return handleFlag(await req.text(), async (fn, args) => {
    const { data, error } = await db.rpc(fn, args);
    if (error) {
      console.error(fn, error.message);
      throw new Error(error.message);
    }
    return data;
  }, CORS);
});
