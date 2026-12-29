// ic-history's request handling, without Deno or supabase-js: the morning script saves each day's result (migration 0024).
// Only with the ingest secret; no screen writes here.
import { json, secretMatches } from './auth.ts';

export const MAX_BODY = 500_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface HistoryDay { day: string; role: string; assigned: number; done: number; confirmed: number; delta: number | null }
export interface HistoryPayload { hub_slug: string; cycle_no: number; cycle_start: string; cycle_weeks: number; force: boolean; days: HistoryDay[] }

export function parseHistory(raw: string): HistoryPayload | null {
  if (raw.length > MAX_BODY) return null;
  let b: HistoryPayload;
  try {
    b = JSON.parse(raw) as HistoryPayload;
  } catch {
    return null;
  }
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const day = (v: unknown) => typeof v === 'string' && DAY.test(v) && !Number.isNaN(Date.parse(v));
  if (typeof b !== 'object' || b === null || typeof b.hub_slug !== 'string' || !Number.isInteger(b.cycle_no) || !Number.isInteger(b.cycle_weeks)) return null;
  if (!day(b.cycle_start) || typeof b.force !== 'boolean' || !Array.isArray(b.days) || !b.days.length) return null;
  const ok = b.days.every((d) => d && day(d.day) && typeof d.role === 'string' && d.role && num(d.assigned) && num(d.done) && Number.isInteger(d.confirmed) && num(d.confirmed) && (d.delta === null || num(d.delta)));
  return ok ? b : null;
}

export async function handleHistory(raw: string, secret: string | null, deps: { ingestSecret: string | undefined; save: (p: HistoryPayload) => Promise<unknown> }): Promise<Response> {
  if (!(await secretMatches(secret, deps.ingestSecret))) return json({ error: 'No autorizado.' }, 401);
  const p = parseHistory(raw);
  if (!p) return json({ error: 'Solicitud inválida.' }, 400);
  try {
    return json(await deps.save(p));
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
}
