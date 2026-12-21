// ic-flag's request handling, without Deno or supabase-js: a person in Mi día says a product isn't on its
// rack, or takes that back. No PIN (Jose): it can only add or undo a flag. The database checks that the hub,
// the person and the product exist (migration 0014).
import { json } from './auth.ts';
import { sqlError } from './plan_admin.ts';

export const MAX_BODY = 4000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export type FlagRequest =
  | { action: 'add'; hub_slug: string; sku: string; rack: string; place: string; qty: number | null; role: string; due_day: string }
  | { action: 'undo'; hub_slug: string; id: number };

export function parseFlag(raw: string): FlagRequest | null {
  if (raw.length > MAX_BODY) return null;
  let b: Record<string, unknown>;
  try {
    b = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof b !== 'object' || b === null) return null;
  const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max;
  if (!str(b.hub_slug, 60)) return null;
  if (b.action === 'undo') return Number.isSafeInteger(b.id) ? { action: 'undo', hub_slug: b.hub_slug, id: b.id as number } : null;
  if (b.action !== 'add' || !str(b.sku, 40) || !str(b.rack, 80) || !str(b.role, 20)) return null;
  if (typeof b.place !== 'string' || b.place.length > 80) return null;
  if (typeof b.due_day !== 'string' || !DAY.test(b.due_day) || Number.isNaN(Date.parse(b.due_day))) return null;
  const qty = typeof b.qty === 'number' && Number.isFinite(b.qty) ? b.qty : null;
  return { action: 'add', hub_slug: b.hub_slug, sku: b.sku, rack: b.rack, place: b.place, qty, role: b.role, due_day: b.due_day };
}

export async function handleFlag(raw: string, rpc: (fn: string, args: Record<string, unknown>) => Promise<unknown>, headers: Record<string, string> = {}): Promise<Response> {
  const r = parseFlag(raw);
  if (!r) return json({ error: 'Solicitud inválida.' }, 400, headers);
  try {
    if (r.action === 'undo') return json(await rpc('ic_flag_undo', { p_hub: r.hub_slug, p_id: r.id }), 200, headers);
    const { action: _, ...p } = r;
    return json(await rpc('ic_flag_add', { p }), 200, headers);
  } catch (e) {
    const x = sqlError((e as Error).message ?? String(e));
    return json({ error: x.error }, x.status, headers);
  }
}
