// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Pull-request diffing and selective merge at item granularity.
// Items match by `origin_item_id` lineage (set up by forkList).

import { type DatabaseSync, detachItemCopies, type ListItem } from "./db.ts";

export type DiffKind = "added" | "removed" | "matched";

export interface DiffEntry {
  kind: DiffKind;
  /** Present for "added" and "matched". */
  sourceItem?: ListItem;
  /** Present for "removed" and "matched". */
  targetItem?: ListItem;
  /** Only meaningful for "matched": source content differs from target. */
  contentChanged: boolean;
  /** Only meaningful for "matched": relative order among matched items changed. */
  reordered: boolean;
}

/**
 * Diffs `sourceItems` (the fork) against `targetItems` (the merge target).
 * Items match only via `origin_item_id`, never by position.
 */
export function computeDiff(sourceItems: ListItem[], targetItems: ListItem[]): DiffEntry[] {
  const sourceSorted = [...sourceItems].sort((a, b) => a.position - b.position);
  const targetSorted = [...targetItems].sort((a, b) => a.position - b.position);
  const targetById = new Map(targetSorted.map((item) => [item.id, item]));
  const targetRank = new Map(targetSorted.map((item, index) => [item.id, index]));

  const matchedTargetIds = new Set<number>();
  const entries: DiffEntry[] = [];
  let highestSeenRank = -1;

  for (const source of sourceSorted) {
    const target = source.origin_item_id !== null ? targetById.get(source.origin_item_id) : undefined;
    if (!target) {
      entries.push({ kind: "added", sourceItem: source, contentChanged: false, reordered: false });
      continue;
    }
    matchedTargetIds.add(target.id);
    const rank = targetRank.get(target.id)!;
    // Reordered if it now comes before an item that used to precede it.
    const reordered = rank < highestSeenRank;
    if (rank > highestSeenRank) highestSeenRank = rank;
    entries.push({
      kind: "matched",
      sourceItem: source,
      targetItem: target,
      contentChanged: source.content !== target.content,
      reordered,
    });
  }

  for (const target of targetSorted) {
    if (!matchedTargetIds.has(target.id)) {
      entries.push({ kind: "removed", targetItem: target, contentChanged: false, reordered: false });
    }
  }

  return entries;
}

/** The diff entries a PR may carry. Tier list PRs only add items; rankings in the copy aren't proposed edits. */
export function pullRequestEntries(diff: DiffEntry[], listType: string): DiffEntry[] {
  if (listType !== "tier_list") return diff;
  return diff.filter((entry) => entry.kind === "added");
}

/** Stable key for a diff entry, used as the review checkbox value. */
export function diffEntryKey(entry: DiffEntry): string {
  if (entry.kind === "removed") return `removed:${entry.targetItem!.id}`;
  return `${entry.kind}:${entry.sourceItem!.id}`;
}

/**
 * Applies the diff entries whose key is in `selectedKeys` to `targetListId`.
 * Merged "added" items are relinked so the next PR from the same fork sees them as matched.
 */
export function applyDiffSelection(
  db: DatabaseSync,
  targetListId: number,
  diff: DiffEntry[],
  selectedKeys: Set<string>,
): void {
  const timestamp = new Date().toISOString();
  db.exec("BEGIN");
  try {
    for (const entry of diff) {
      const key = diffEntryKey(entry);
      if (!selectedKeys.has(key)) continue;

      if (entry.kind === "added" && entry.sourceItem) {
        const row = db
          .prepare("SELECT MAX(position) AS max_position FROM list_items WHERE list_id = ?")
          .get(targetListId) as { max_position: number | null };
        const position = (row.max_position ?? -1) + 1;
        // Keep the image, drop the tier: added items arrive unranked.
        const result = db
          .prepare(
            `INSERT INTO list_items (list_id, content, position, origin_item_id, image_id, tier, created_at, updated_at)
             VALUES (?, ?, ?, NULL, ?, NULL, ?, ?)`,
          )
          .run(
            targetListId,
            entry.sourceItem.content,
            position,
            entry.sourceItem.image_id ?? null,
            timestamp,
            timestamp,
          );
        db.prepare("UPDATE list_items SET origin_item_id = ? WHERE id = ?")
          .run(Number(result.lastInsertRowid), entry.sourceItem.id);
      } else if (entry.kind === "matched" && entry.sourceItem && entry.targetItem) {
        db.prepare("UPDATE list_items SET content = ?, position = ?, updated_at = ? WHERE id = ?").run(
          entry.sourceItem.content,
          entry.sourceItem.position,
          timestamp,
          entry.targetItem.id,
        );
      } else if (entry.kind === "removed" && entry.targetItem) {
        detachItemCopies(db, entry.targetItem.id);
        db.prepare("DELETE FROM list_items WHERE id = ?").run(entry.targetItem.id);
      }
    }
    db.prepare("UPDATE lists SET updated_at = ? WHERE id = ?").run(timestamp, targetListId);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
