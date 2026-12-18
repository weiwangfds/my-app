export interface ChannelLayout {
  groups: number[][];
  heights: number[];
}

export function activeWeightSum(groups: number[][], heights: number[], flags: boolean[]): number {
  let sum = 0;
  for (let gi = 0; gi < groups.length; gi++) {
    if (!groups[gi].some((channel) => flags[channel])) continue;
    const weight = heights[gi];
    sum += Number.isFinite(weight) && weight > 0 ? weight : 1;
  }
  return sum > 0 ? sum : 1;
}

export function toggleChannelVisibility(flags: boolean[], index: number): boolean[] {
  return flags.map((on, i) => (i === index ? !on : on));
}

export function mergeChannelPair(
  groups: number[][],
  heights: number[],
  a: number,
  b: number,
): ChannelLayout | null {
  const next = groups.map((group) => group.slice());
  const ga = next.findIndex((group) => group.includes(a));
  const gb = next.findIndex((group) => group.includes(b));
  if (ga < 0 || gb < 0 || ga === gb) return null;
  const target = Math.min(ga, gb);
  const other = Math.max(ga, gb);
  next[target] = [...next[target], ...next[other]].sort((x, y) => x - y);
  next.splice(other, 1);
  const nextHeights = heights.slice();
  nextHeights[target] = (nextHeights[target] ?? 1) + (nextHeights[other] ?? 1);
  nextHeights.splice(other, 1);
  return { groups: next, heights: nextHeights };
}

export function splitChannelGroup(
  groups: number[][],
  heights: number[],
  channel: number,
): ChannelLayout | null {
  const next = groups.map((group) => group.slice());
  const gi = next.findIndex((group) => group.includes(channel));
  if (gi < 0 || next[gi].length <= 1) return null;
  const count = next[gi].length;
  const totalWeight = heights[gi] ?? 1;
  next[gi] = next[gi].filter((c) => c !== channel);
  next.splice(gi + 1, 0, [channel]);
  const nextHeights = heights.slice();
  nextHeights[gi] = (totalWeight * (count - 1)) / count;
  nextHeights.splice(gi + 1, 0, totalWeight / count);
  return { groups: next, heights: nextHeights };
}

export function separateAllGroups(groups: number[][], heights: number[]): ChannelLayout {
  const flatGroups: number[][] = [];
  const flatHeights: number[] = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const group = groups[gi];
    const weight = (heights[gi] ?? 1) / Math.max(1, group.length);
    for (const channel of group) {
      flatGroups.push([channel]);
      flatHeights.push(weight);
    }
  }
  return { groups: flatGroups, heights: flatHeights };
}

export function mergeAllGroups(groups: number[][], heights: number[]): ChannelLayout | null {
  const flat = groups.flat();
  if (!flat.length) return null;
  const totalWeight = heights.reduce((sum, weight) => sum + (Number.isFinite(weight) && weight > 0 ? weight : 1), 0);
  return { groups: [flat], heights: [Math.max(1, totalWeight)] };
}

export function resolveGroupForChannel(groups: number[][], index: number): number[] {
  return groups.find((members) => members.includes(index)) ?? [index];
}

export function toggleMergeSelection(groups: number[][], selection: number[], index: number): number[] {
  const group = resolveGroupForChannel(groups, index);
  if (group.every((channel) => selection.includes(channel))) {
    return selection.filter((channel) => !group.includes(channel));
  }
  const next = new Set(selection);
  for (const channel of group) next.add(channel);
  return [...next].sort((a, b) => a - b);
}

export function countMergeGroups(groups: number[][], selection: number[]): number {
  return groups.filter((group) => group.some((channel) => selection.includes(channel))).length;
}

export function mergeSelectedGroups(
  groups: number[][],
  heights: number[],
  selection: number[],
): ChannelLayout | null {
  if (selection.length < 2) return null;
  const selectedGroups: number[] = [];
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].some((channel) => selection.includes(channel))) selectedGroups.push(i);
  }
  if (selectedGroups.length < 2) return null;
  const target = selectedGroups[0];
  const combinedChannels = selectedGroups.flatMap((gi) => groups[gi]).sort((a, b) => a - b);
  const combinedWeight = selectedGroups.reduce((sum, gi) => {
    const weight = heights[gi];
    return sum + (Number.isFinite(weight) && weight > 0 ? weight : 1);
  }, 0);
  const nextGroups: number[][] = [];
  const nextHeights: number[] = [];
  for (let i = 0; i < groups.length; i++) {
    if (i === target) {
      nextGroups.push(combinedChannels);
      nextHeights.push(combinedWeight);
    } else if (!selectedGroups.includes(i)) {
      nextGroups.push(groups[i].slice());
      nextHeights.push(heights[i] ?? 1);
    }
  }
  return { groups: nextGroups, heights: nextHeights };
}
