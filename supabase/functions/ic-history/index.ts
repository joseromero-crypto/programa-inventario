// ic-history: saves each day's result per person, for Histórico. Thin wrapper: the checks live in
// ../_shared/history_handler.ts (Vitest-tested); the write is one SQL function (migration 0024).
//
//   POST { hub_slug, cycle_no, cycle_start, cycle_weeks, force, days } with header `x-ingest-secret`
//
// Called by scripts/registros.mjs, never from a browser. verify_jwt = false (its own secret).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { json } from '../_shared/auth.ts';
import { handleHistory } from '../_shared/history_handler.ts';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  return handleHistory(await req.text(), req.headers.get('x-ingest-secret'), {
    ingestSecret: Deno.env.get('INGEST_SECRET'),
    save: async (p) => {
      const { data, error } = await db.rpc('ic_history_save', { p });
      if (error) throw new Error(error.message);
      return data;
    },
  });
});
