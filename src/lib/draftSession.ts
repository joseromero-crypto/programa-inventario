// Drafts on this tab: whose drafts a PIN has opened, and which hub's draft Mi día and Seguimiento are showing
// instead of the active plan. Only in memory: a reload or going back to the hubs ends both. The PIN itself is
// never kept, so every change still asks for it.
import type { HubRef } from '../router';

let open: string | null = null;
let shown: HubRef | null = null;

export const draftsOpen = (hubSlug: string): boolean => open === hubSlug;
export const openDrafts = (hubSlug: string): void => void (open = hubSlug);

export const draftShown = (): HubRef | null => shown;
export const showDraft = (hub: HubRef): void => void (shown = hub);
export const hideDraft = (): void => void (shown = null);

export function endDraftSession(): void {
  open = null;
  shown = null;
}
