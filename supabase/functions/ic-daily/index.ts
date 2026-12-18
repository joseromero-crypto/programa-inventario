// ic-daily: loads one hub's daily Registro de inventario. Thin wrapper: access, checks and messages live
// in ../_shared/daily_handler.ts (Vitest-tested); the write is one SQL transaction (migration 0012).
//
//   POST ?hub=mh-…&date=YYYY-MM-DD[&confirm=hub,date,rows]   body: the CSV as downloaded
//   header `x-admin-pin` (upload screen) or `x-ingest-secret` (automatic task)
//   200 loaded · 409 { confirm } needs a person's answer · 422 rejected, with why · 401 wrong PIN
//
// Called from the browser, so it answers CORS preflight. verify_jwt = false (anon app, PIN auth).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { json } from '../_shared/auth.ts';
import { handleDaily } from '../_shared/daily_handler.ts';
import { localDate } from '../_shared/ic_conf.ts';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, x-admin-pin, authorization, apikey, x-client-info',
};

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

// deno-lint-ignore no-explicit-any
async function ok<T>(q: PromiseLike<{ data: any; error: { message: string } | null; count?: number | null }>): Promise<{ data: T; count: number }> {
  const { data, error, count } = await q;
  if (error) throw new Error(error.message);
  return { data: data as T, count: count ?? 0 };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405, CORS);
  // Read the whole body before answering, even on a wrong PIN (see ic-admin).
  const body = new Uint8Array(await req.arrayBuffer());
  return handleDaily({ params: new URL(req.url).searchParams, body, pin: req.headers.get('x-admin-pin'), secret: req.headers.get('x-ingest-secret') }, {
    adminPin: Deno.env.get('IC_ADMIN_PIN'),
    ingestSecret: Deno.env.get('INGEST_SECRET'),
    today: localDate(new Date()),
    config: async () => {
      const [h, l] = await Promise.all([
        ok(db.from('ic_hub_config').select('hub_slug, login_id, display_name, turno_split, sheet_aliases, in_plan')),
        ok(db.from('ic_logins').select('hub_slug, login, assign, category_map')),
      ]);
      // deno-lint-ignore no-explicit-any
      return { hubs: h.data as any, logins: l.data as any };
    },
    currentRows: async (hub) => (await ok(db.from('ic_stock_current').select('sku', { count: 'exact', head: true }).eq('hub_slug', hub))).count,
    categories: async () => (await ok<(string | null)[][]>(db.rpc('ic_mv_products'))).data.map((p) => [p[0]!, p[5] ?? null]),
    saveOriginal: async (path, bytes) => {
      const gz = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
      await ok(db.storage.from('ic-registros').upload(path, await new Response(gz).arrayBuffer(), { contentType: 'application/gzip', upsert: true }));
    },
    load: async (p) => (await ok<Record<string, unknown>>(db.rpc('ic_daily_load', { p }))).data,
  }, CORS);
});
