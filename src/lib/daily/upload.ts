// Sends one hub's daily file to the ic-daily Edge Function (admin PIN, never stored).
import { AdminError } from '../plan/store';
import { addDays } from '../time';

/** The day the data is of: the download's date (in Retool's file name, else today) minus one. */
export function proposedDate(fileName: string, today: string): string {
  const m = /(\d{4}-\d{2}-\d{2})/.exec(fileName)?.[1];
  const ok = m !== undefined && !Number.isNaN(Date.parse(`${m}T12:00:00Z`)) && m <= today;
  return addDays(ok ? m : today, -1);
}

export interface Loaded { local_date: string; rows: number; confirmed: number; new: number; with_stock: number; missed: number; stock_updated: boolean }
/** confirm: what the file can't prove and a person has to answer. */
export type UploadResult = { ok: Loaded } | { ask: string; confirm: string[] };

export async function uploadDaily(pin: string, hub: string, date: string, file: File, confirm: string[] = []): Promise<UploadResult> {
  const q = new URLSearchParams({ hub, date });
  if (confirm.length) q.set('confirm', confirm.join(','));
  let body: ArrayBuffer;
  try {
    body = await file.arrayBuffer();
  } catch {
    throw new AdminError('No se pudo leer el archivo. Elígelo de nuevo.', -1);
  }
  let res: Response;
  try {
    res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/ic-daily?${q}`, {
      method: 'POST', headers: { 'content-type': 'text/csv', 'x-admin-pin': pin }, body, signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new AdminError('Sin respuesta del servidor. Intenta de nuevo.', 0);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; confirm?: string[] };
  if (res.status === 409 && data.confirm) return { ask: data.error ?? '', confirm: data.confirm };
  if (!res.ok) throw new AdminError(data.error ?? `Error ${res.status}`, res.status);
  return { ok: data as unknown as Loaded };
}
