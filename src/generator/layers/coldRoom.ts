// The cold room (spec section 3): visited every week in two halves, never more. Positions inside it
// aren't reliable, so it isn't divided by rack: each half counts as half the load, and both list every
// SKU. Seguimiento adds the halves up (by the second day, the whole cold room), matching these names.
import type { Unit } from '../types';

export const COLD_ROOM = 'Frescos';
export const COLD_HALVES = ['Frescos parte 1', 'Frescos parte 2'] as const;

export function splitColdRoom(whole: Unit): Unit[] {
  return COLD_HALVES.map((key, i) => ({
    ...whole,
    key,
    aisle: COLD_ROOM,
    estante: String(i + 1),
    count: i === 0 ? Math.ceil(whole.count / 2) : Math.floor(whole.count / 2),
    positiveEst: whole.positiveEst / 2,
    load: whole.load / 2,
  }));
}
