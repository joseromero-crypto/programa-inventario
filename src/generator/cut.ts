// Contiguous cutting: split an ordered list into consecutive groups whose loads follow given
// targets (proportionally), never splitting an item. Used for role sections, weeks and days.

/**
 * Returns, for each item, the index of the group it falls in. Groups are contiguous and in order.
 * Targets are relative: the total load is shared out in proportion to them. Of every possible cut it takes the one
 * whose groups are closest to their share (least squares), so one big rack doesn't leave the days around it uneven.
 * No group with a share stays empty while there are items for all. A zero target gets nothing (unless every target is
 * zero: then shares are equal). Ties: the last group with the fewest items.
 */
export function cutSequence(loads: number[], targets: number[]): number[] {
  const groups = targets.length;
  if (groups === 0) return loads.map(() => -1);
  const total = loads.reduce((s, l) => s + l, 0);
  const sumT = targets.reduce((s, t) => s + Math.max(0, t), 0);
  const share = targets.map((t) => (sumT > 0 ? Math.max(0, t) / sumT : 1 / groups));
  const n = loads.length;
  const sums = [0];
  for (const l of loads) sums.push(sums[sums.length - 1]! + l);
  const EMPTY = (total + 1) ** 2 * (groups + 1); // worse than any uneven cut

  // best[i] = cost of the first i items in the groups so far; from[g][i] = where group g starts
  let best = Array.from({ length: n + 1 }, (_, i) => (i === 0 ? 0 : Infinity));
  const from: number[][] = [];
  for (const w of share) {
    const next: number[] = [];
    const start: number[] = [];
    for (let i = 0; i <= n; i++) {
      let cost = Infinity;
      let at = i;
      for (let j = w > 0 ? i - 1 : -1; j >= 0; j--) {
        const c = best[j]! + (sums[i]! - sums[j]! - w * total) ** 2;
        if (c < cost - 1e-6) [cost, at] = [c, j];
      }
      const none = best[i]! + (w > 0 ? EMPTY : 0);
      if (none < cost - 1e-6) [cost, at] = [none, i];
      next.push(cost);
      start.push(at);
    }
    best = next;
    from.push(start);
  }
  const out = new Array<number>(n).fill(groups - 1);
  for (let g = groups - 1, i = n; g >= 0; g--) {
    const j = from[g]![i]!;
    out.fill(g, j, i);
    i = j;
  }
  return out;
}

/** Same as cutSequence, returning the groups themselves. */
export function cutInto<T>(items: T[], load: (t: T) => number, targets: number[]): T[][] {
  const idx = cutSequence(items.map(load), targets);
  const out: T[][] = targets.map(() => []);
  items.forEach((it, i) => out[idx[i]!]?.push(it));
  return out;
}
