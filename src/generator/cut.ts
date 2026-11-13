// Contiguous cutting: split an ordered list into consecutive groups whose loads follow given
// targets (proportionally), never splitting an item. Used for role sections, weeks and days.

/**
 * Returns, for each item, the index of the group it falls in. Groups are contiguous and in order.
 * Targets are relative: the total load is shared out in proportion to them. An item goes to the
 * group its midpoint falls in, so each cut lands as close as possible to the ideal boundary.
 * Groups with a zero target get nothing (unless every target is zero: then shares are equal).
 */
export function cutSequence(loads: number[], targets: number[]): number[] {
  const groups = targets.length;
  if (groups === 0) return loads.map(() => -1);
  const total = loads.reduce((s, l) => s + l, 0);
  const sumT = targets.reduce((s, t) => s + Math.max(0, t), 0);
  const weights = sumT > 0 ? targets.map((t) => Math.max(0, t) / sumT) : targets.map(() => 1 / groups);

  const bounds: number[] = [];
  let acc = 0;
  for (const w of weights) bounds.push((acc += w * total));

  const out: number[] = [];
  let cum = 0;
  let k = 0;
  for (const load of loads) {
    while (k < groups - 1 && cum + load / 2 > bounds[k]! + 1e-9) k++;
    out.push(k);
    cum += load;
  }
  fillEmptyGroups(out, weights);
  return out;
}

/**
 * Items bigger than a group's share (e.g. a 93-SKU shelf vs a 48-SKU day) can leave a group empty
 * while other groups hold two or more. While a group with a share is empty, find the nearest group
 * holding more than one item and shift one item across each boundary in between, towards the empty
 * group. Groups stay contiguous and in order; only the boundaries move.
 */
function fillEmptyGroups(out: number[], weights: number[]): void {
  const n = weights.length;
  for (let guard = 0; guard < out.length * n; guard++) {
    const count = weights.map(() => 0);
    for (const g of out) if (g >= 0) count[g]!++;
    const empty = weights.findIndex((w, g) => w > 0 && count[g] === 0);
    if (empty < 0) return;
    let donor = -1;
    for (let d = 1; d < n && donor < 0; d++) {
      for (const h of [empty - d, empty + d]) if (donor < 0 && h >= 0 && h < n && count[h]! > 1) donor = h;
    }
    if (donor < 0) return; // fewer items than groups: nothing to share
    const step = donor < empty ? 1 : -1;
    // walk from the donor towards the empty group, passing one edge item across each boundary
    for (let g = donor; g !== empty; g += step) {
      const item = step === 1 ? out.lastIndexOf(g) : out.indexOf(g);
      out[item] = g + step;
    }
  }
}

/** Same as cutSequence, returning the groups themselves. */
export function cutInto<T>(items: T[], load: (t: T) => number, targets: number[]): T[][] {
  const idx = cutSequence(items.map(load), targets);
  const out: T[][] = targets.map(() => []);
  items.forEach((it, i) => out[idx[i]!]?.push(it));
  return out;
}
