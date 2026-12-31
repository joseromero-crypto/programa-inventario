// Reads a hub's floor map (ic_layouts, anon may SELECT). It is written through ic-admin: saveLayout in lib/plan/store.ts.
import { parseLayout, type Layout } from '../../../supabase/functions/_shared/layout';
import { supabase } from '../supabase';

export interface LayoutVersion { version: number; actor: string; created_at: string }
export interface SavedLayout extends LayoutVersion { layout: Layout }

/** Only hubs with a saved map show the Mapa screen. */
export async function hasLayout(hubSlug: string): Promise<boolean> {
  const { data, error } = await supabase.from('ic_layouts').select('version').eq('hub_slug', hubSlug).limit(1);
  if (error) throw new Error(error.message);
  return data.length > 0;
}

/** The latest version, or the one asked for. null = no map. */
export async function fetchLayout(hubSlug: string, version?: number): Promise<SavedLayout | null> {
  let q = supabase.from('ic_layouts').select('version, actor, created_at, layout').eq('hub_slug', hubSlug);
  if (version !== undefined) q = q.eq('version', version);
  const { data, error } = await q.order('version', { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  const row = data[0] as (LayoutVersion & { layout: unknown }) | undefined;
  if (!row) return null;
  const layout = parseLayout(row.layout);
  if (typeof layout === 'string') throw new Error(layout);
  return { ...row, layout };
}

/** Newest first. */
export async function fetchLayoutVersions(hubSlug: string): Promise<LayoutVersion[]> {
  const { data, error } = await supabase.from('ic_layouts').select('version, actor, created_at').eq('hub_slug', hubSlug).order('version', { ascending: false }).limit(30);
  if (error) throw new Error(error.message);
  return data as LayoutVersion[];
}
