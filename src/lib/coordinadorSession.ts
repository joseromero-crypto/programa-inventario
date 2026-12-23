// Whether a PIN has opened the hub's coordinador side in this tab. Only in memory and without the PIN itself, so every
// change still asks for it. It ends on going back to Mi día or to the hubs, and on reload: the phone may be shared.
// It only hides screens; writes are checked by ic-admin.
import { adminPin } from './adminSession';

let hub: string | null = null;

/** Someone in Administración has already typed the admin PIN. */
export const coordinadorOpen = (hubSlug: string): boolean => hub === hubSlug || adminPin() !== null;
export const openCoordinador = (hubSlug: string): void => void (hub = hubSlug);
export const closeCoordinador = (): void => void (hub = null);
