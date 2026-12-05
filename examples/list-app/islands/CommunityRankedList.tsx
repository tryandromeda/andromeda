/** @jsxImportSource preact */
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { Heart } from "lucide-preact";
import { useState } from "preact/hooks";

interface RankedItemInput {
  id: number;
  content: string;
  position: number;
  like_count: number;
  viewer_has_liked: number;
}

interface RankedItem {
  id: number;
  content: string;
  position: number;
  likeCount: number;
  liked: boolean;
}

export interface CommunityRankedListProps {
  listId: number;
  items: RankedItemInput[];
  previewByItemId: Record<number, string>;
  canLike: boolean;
}

function outlineLabel(content: string): string {
  const line = content.split("\n").find((value) => value.trim().length > 0) ??
    "";
  const text = line.replace(/^#{1,6}\s*/, "").trim() || "(empty)";
  return text.length > 34 ? `${text.slice(0, 34)}…` : text;
}

function ordered(items: RankedItem[]): RankedItem[] {
  return [...items].sort((a, b) =>
    b.likeCount - a.likeCount || a.position - b.position || a.id - b.id
  );
}

// Same scrollspy as ListEditor.tsx, copied since islands can't import each other
let scrollSpyAttached = false;

function attachScrollSpy() {
  if (scrollSpyAttached) return;
  scrollSpyAttached = true;

  const TOP_OFFSET = 70;

  let ticking = false;
  const update = () => {
    ticking = false;
    const cells = Array.from(
      document.querySelectorAll(".notebook-canvas .cell[id^='cell-']"),
    );
    if (cells.length === 0) return;

    let activeCell = cells[0];
    for (const cell of cells) {
      if (cell.getBoundingClientRect().top <= TOP_OFFSET) activeCell = cell;
      else break;
    }

    const activeHref = `#${activeCell.id}`;
    for (
      const link of document.querySelectorAll(
        ".notebook-rail .notebook-outline a",
      )
    ) {
      const isActive = link.getAttribute("href") === activeHref;
      link.classList.toggle("in-view", isActive);
      if (isActive) {
        const linkRect = link.getBoundingClientRect();
        const railRect = link.parentElement.getBoundingClientRect();
        if (linkRect.top < railRect.top || linkRect.bottom > railRect.bottom) {
          link.scrollIntoView({ block: "nearest" });
        }
      }
    }
  };

  window.addEventListener("scroll", () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(update);
  }, { passive: true });

  update();
}

export default function CommunityRankedList(
  { listId, items: initialItems, previewByItemId, canLike }:
    CommunityRankedListProps,
) {
  const [items, setItems] = useState<RankedItem[]>(
    initialItems.map((item) => ({
      id: item.id,
      content: item.content,
      position: item.position,
      likeCount: item.like_count,
      liked: item.viewer_has_liked === 1,
    })),
  );
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const ranked = ordered(items);

  // Also runs during SSR, where `window`/`document` don't exist
  if (typeof window !== "undefined") attachScrollSpy();

  const toggle = (item: RankedItem) => {
    if (!canLike) {
      location.href = "/login";
      return;
    }
    if (pendingId !== null) return;
    setPendingId(item.id);
    fetch(`/api/lists/${listId}/items/${item.id}/like`, {
      method: item.liked ? "DELETE" : "POST",
    })
      .then(async (response) => {
        if (!response.ok) {
          const problem = await response.json().catch(() => ({
            error: `Request failed (${response.status})`,
          }));
          throw new Error(
            problem.error ?? `Request failed (${response.status})`,
          );
        }
        return response.json();
      })
      .then((result: { liked: boolean; count: number; }) => {
        setItems((current: RankedItem[]) =>
          current.map((candidate) =>
            candidate.id === item.id ?
              {
                ...candidate,
                likeCount: result.count,
                liked: result.liked,
              } :
              candidate
          )
        );
        setError("");
      })
      .catch((reason: Error) => setError(reason.message))
      .finally(() => setPendingId(null));
  };

  const outline = () => (
    <nav className="notebook-outline" aria-label="Community ranking">
      {ranked.map((item, index) => (
        <a key={item.id} href={`#cell-${item.id}`}>
          <span className="idx">{String(index + 1).padStart(2, "0")}</span>
          <span className="label">{outlineLabel(item.content)}</span>
        </a>
      ))}
      {ranked.length === 0 ?
        <p className="notebook-outline-empty">No items yet</p> :
        null}
    </nav>
  );

  return (
    <>
      <details className="notebook-mobile-outline">
        <summary>
          <span>Community ranking</span>
          <span className="notebook-outline-count">
            {ranked.length} {ranked.length === 1 ? "item" : "items"}
          </span>
        </summary>
        {outline()}
      </details>
      <aside className="notebook-rail">
        <div className="notebook-rail-label">Community ranking</div>
        {outline()}
      </aside>
      <main className="notebook-canvas community-ranked-list">
        {error ? <p className="error">{error}</p> : null}
        {ranked.length === 0 ?
          <p className="empty">This list has no items yet.</p> :
          null}
        {ranked.map((item, index) => (
          <div
            key={item.id}
            id={`cell-${item.id}`}
            className="cell community-ranked-cell"
          >
            <span className="cell-rank">#{index + 1}</span>
            <div
              className="cell-body"
              dangerouslySetInnerHTML={{
                __html: previewByItemId[item.id] ?? "",
              }}
            >
            </div>
            <button
              type="button"
              className={item.liked ?
                "item-like-button liked" :
                "item-like-button"}
              disabled={pendingId === item.id}
              aria-label={`${item.liked ? "Unlike" : "Like"} this item`}
              title={canLike ? "Vote for this item" : "Log in to vote"}
              onClick={() => toggle(item)}
            >
              <span className="icon">
                <Heart size="1em" fill={item.liked ? "currentColor" : "none"} aria-hidden="true" />
              </span>
              {item.likeCount}
            </button>
          </div>
        ))}
      </main>
    </>
  );
}
