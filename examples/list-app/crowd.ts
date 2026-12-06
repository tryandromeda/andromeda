// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { type DatabaseSync, TIER_KEYS, type TierKey } from "./db.ts";
import type { TierItem } from "./tier-board.tsx";

export interface CrowdRanking {
  /** This list's items, placed where the crowd puts them. */
  items: TierItem[];
  /** How many tier lists in the family (including this one) ranked at least one item. */
  rankingCount: number;
  /** Whether any other list contributed a ranking. */
  hasOtherRankings: boolean;
}

interface LineageRow {
  id: number;
  list_id: number;
  origin_item_id: number | null;
  tier: TierKey | null;
}

/**
 * Computes the crowd ranking for `list`'s items.
 * Only public lists (plus this one) vote, but lineage is followed through private lists too.
 */
export function crowdRanking(
  db: DatabaseSync,
  list: { id: number; root_id: number },
  ownItems: TierItem[],
): CrowdRanking {
  const familyLists = db
    .prepare(
      `SELECT id, visibility FROM lists WHERE root_id = ? AND list_type = 'tier_list'`,
    )
    .all(list.root_id) as { id: number; visibility: string }[];
  const voters = new Set(
    familyLists
      .filter((family) => family.visibility === "public" || family.id === list.id)
      .map((family) => family.id),
  );

  const rows = familyLists.length === 0 ? [] : db
    .prepare(
      `SELECT id, list_id, origin_item_id, tier FROM list_items
       WHERE list_id IN (${familyLists.map(() => "?").join(", ")})`,
    )
    .all(...familyLists.map((family) => family.id)) as LineageRow[];
  const byId = new Map(rows.map((row) => [row.id, row]));

  // Oldest ancestor within the family. Bounded in case origin_item_id has a cycle.
  const ancestorCache = new Map<number, number>();
  const ancestorOf = (id: number): number => {
    const cached = ancestorCache.get(id);
    if (cached !== undefined) return cached;
    let current = id;
    for (let step = 0; step < 64; step++) {
      const origin = byId.get(current)?.origin_item_id;
      if (origin === null || origin === undefined || !byId.has(origin)) break;
      current = origin;
    }
    ancestorCache.set(id, current);
    return current;
  };

  // Tier indexes (S = 0 to F = 5) per ancestor.
  const votes = new Map<number, number[]>();
  const listsThatRanked = new Set<number>();
  for (const row of rows) {
    if (row.tier === null || !voters.has(row.list_id)) continue;
    const index = TIER_KEYS.indexOf(row.tier);
    if (index === -1) continue;
    listsThatRanked.add(row.list_id);
    const key = ancestorOf(row.id);
    const existing = votes.get(key);
    if (existing) existing.push(index);
    else votes.set(key, [index]);
  }

  const scored = ownItems.map((item) => {
    const itemVotes = votes.get(ancestorOf(item.id)) ?? [];
    const average = itemVotes.length === 0 ?
      null :
      itemVotes.reduce((sum, value) => sum + value, 0) / itemVotes.length;
    return { item, average, voteCount: itemVotes.length };
  });

  // Best average first; among equal averages, the more-agreed-on item first.
  scored.sort((a, b) =>
    (a.average ?? Infinity) - (b.average ?? Infinity) ||
    b.voteCount - a.voteCount ||
    a.item.id - b.item.id
  );

  return {
    items: scored.map(({ item, average }, index) => ({
      ...item,
      tier: average === null ? null : TIER_KEYS[Math.round(average)],
      // Keeps the averages' order within each tier row.
      position: index,
    })),
    rankingCount: listsThatRanked.size,
    hasOtherRankings: [...listsThatRanked].some((id) => id !== list.id),
  };
}
