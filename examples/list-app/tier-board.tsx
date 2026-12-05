// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The read-only tier board, server-rendered. Shares class names with islands/TierListEditor.tsx.

import { TIER_KEYS, type TierKey } from "./db.ts";

export interface TierItem {
  id: number;
  content: string;
  image_id: string | null;
  tier: TierKey | null;
  position: number;
}

/** Items in one tier (or the toolbox, for `null`), in their ranked order. */
export function itemsIn(items: TierItem[], tier: TierKey | null): TierItem[] {
  return items
    .filter((item) => item.tier === tier)
    .sort((a, b) => a.position - b.position || a.id - b.id);
}

export function TierTile({ item }: { item: TierItem }) {
  return (
    <figure
      className={item.image_id ? "tier-tile" : "tier-tile text-only"}
      title={item.content}
    >
      {item.image_id ?
        (
          <img
            src={`/images/${item.image_id}`}
            alt={item.content}
            loading="lazy"
            draggable="false"
          />
        ) :
        null}
      <figcaption className="tier-tile-title">{item.content}</figcaption>
    </figure>
  );
}

export function TierBoard({ items }: { items: TierItem[] }) {
  const unranked = itemsIn(items, null);
  return (
    <div className="tier-page">
      {items.length === 0 ? <p className="empty">This tier list has no items yet.</p> : null}
      <div className="tier-board">
        {TIER_KEYS.map((tier) => (
          <div className="tier-row" key={tier}>
            <div className={`tier-label tier-label-${tier}`}>{tier}</div>
            <div className="tier-items">
              {itemsIn(items, tier).map((item) => <TierTile key={item.id} item={item} />)}
            </div>
          </div>
        ))}
      </div>
      {/* Visitors see unranked items too. */}
      {unranked.length > 0 ?
        (
          <section className="tier-toolbox">
            <h2 className="tier-toolbox-title">Unranked</h2>
            <div className="tier-items">
              {unranked.map((item) => <TierTile key={item.id} item={item} />)}
            </div>
          </section>
        ) :
        null}
    </div>
  );
}
