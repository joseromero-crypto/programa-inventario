// Stock for one hub, via ic_sku_stock(hub): the latest daily file, or the last confirmed quantity (60 days)
// for what the file doesn't cover.
// The underlying view reads confirmations, which hold e-mails; the RPC returns [sku, last_qty] only.
import { supabase } from '../supabase';

export async function fetchStock(hubSlug: string): Promise<[string, number][]> {
  const { data, error } = await supabase.rpc('ic_sku_stock', { p_hub: hubSlug });
  if (error) throw new Error(error.message);
  return data as [string, number][];
}

/** Of the products nobody confirmed, those that had stock on the day asked. days: the ones whose file is loaded. */
export async function fetchStockOn(hubSlug: string, pairs: [string, string][]): Promise<{ days: string[]; had: [string, string][] }> {
  const { data, error } = await supabase.rpc('ic_stock_on', { p_hub: hubSlug, p_pairs: pairs });
  if (error) throw new Error(error.message);
  return data as { days: string[]; had: [string, string][] };
}

/** The day of the stock in use; null = no daily file yet, the stock is the last confirmed quantity. Only a label. */
export async function fetchStockDate(hubSlug: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('ic_stock_date', { p_hub: hubSlug });
  return error ? null : (data as string | null);
}
