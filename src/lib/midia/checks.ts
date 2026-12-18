// The check marks of Mi día: personal tracking, kept only on this device, per hub and for the active plan
// (a new plan starts clean). Nothing is sent anywhere: coverage, performance and the plan never see them.
type Store = Pick<Storage, 'getItem' | 'setItem'>;

const key = (hubSlug: string) => `ic-mi-dia:${hubSlug}`;

/** Visits (ic_slot_units.id) marked as done. Unreadable or from another plan = none. */
export function readChecks(store: Store, hubSlug: string, planId: number): Set<number> {
  try {
    const v = JSON.parse(store.getItem(key(hubSlug)) ?? 'null') as { plan?: unknown; done?: unknown } | null;
    if (v?.plan !== planId || !Array.isArray(v.done)) return new Set();
    return new Set(v.done.filter((x): x is number => typeof x === 'number'));
  } catch {
    return new Set();
  }
}

/** False when the device doesn't let the app save (private mode, full): the marks last until it closes. */
export function writeChecks(store: Store, hubSlug: string, planId: number, done: Set<number>): boolean {
  try {
    store.setItem(key(hubSlug), JSON.stringify({ plan: planId, done: [...done] }));
    return true;
  } catch {
    return false;
  }
}
