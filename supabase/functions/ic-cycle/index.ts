// ic-cycle: saves each hub's next plan and starts it when the cycle ends. Thin wrapper: the checks live in
// ../_shared/cycle_handler.ts (Vitest-tested); the writes are SQL functions (migration 0025).
//
//   POST { action: 'save', plan } | { action: 'activate', hub_slug } with header `x-ingest-secret`
//
// Called by scripts/registros.mjs, never from a browser. verify_jwt = false (its own secret).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { json } from '../_shared/auth.ts';
import { handleCycle } from '../_shared/cycle_handler.ts';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  return handleCycle(await req.text(), req.headers.get('x-ingest-secret'), {
    ingestSecret: Deno.env.get('INGEST_SECRET'),
    rpc: async (fn, args) => {
      const { data, error } = await db.rpc(fn, args);
      if (error) throw new Error(error.message);
      return data;
    },
  });
});
