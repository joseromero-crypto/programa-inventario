// "No está ahí": products a person didn't find on their rack. Anyone with the app can add or undo one
// (ic-flag, no PIN); only Administración solves them (ic-admin). Read through ic_flag_list.
import { supabase } from './supabase';

export interface Flag {
  id: number;
  hub_slug: string;
  sku: string;
  name: string;
  rack: string;
  place: string;
  qty: number | null;
  role: string;
  due_day: string;
  created_at: string;
  /** Not solved, and Retool hasn't shown the product confirmed since. */
  open: boolean;
}

/** One hub's flags, or every hub's with null. Last 90 days, newest first. */
export async function fetchFlags(hubSlug: string | null): Promise<Flag[]> {
  const { data, error } = await supabase.rpc('ic_flag_list', { p_hub: hubSlug });
  if (error) throw new Error(error.message);
  return data as Flag[];
}

async function send<T>(body: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/ic-flag`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error('Sin respuesta del servidor. Intenta de nuevo.');
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Error ${res.status}`);
  return data as T;
}

export const addFlag = (f: Pick<Flag, 'hub_slug' | 'sku' | 'rack' | 'place' | 'qty' | 'role' | 'due_day'>) => send<{ id: number }>({ action: 'add', ...f });
export const undoFlag = (hub_slug: string, id: number) => send<{ ok: true }>({ action: 'undo', hub_slug, id });
