/** @jsxImportSource preact */
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ArrowDownUp, Pencil, Plus, Trash2 } from "lucide-preact";
import { useState } from "preact/hooks";

interface DiffEntryView {
  key: string;
  kind: "added" | "removed" | "matched";
  contentChanged: boolean;
  reordered: boolean;
  sourceContent: string | null;
  targetContent: string | null;
  /** Item image shown beside the title on tier lists. */
  imageId?: string | null;
}

export interface PullRequestReviewProps {
  listId: number;
  prId: number;
  entries: DiffEntryView[];
  canReview: boolean;
}

function DiffStatus({ entry }: { entry: DiffEntryView }) {
  if (entry.kind === "added") return <><span className="icon"><Plus size={14} strokeWidth={2} /></span> Added</>;
  if (entry.kind === "removed") return <><span className="icon"><Trash2 size={14} strokeWidth={2} /></span> Removed</>;
  const parts: unknown[] = [];
  if (entry.contentChanged) parts.push(<><span className="icon"><Pencil size={14} strokeWidth={2} /></span> Modified</>);
  if (entry.reordered) parts.push(<><span className="icon"><ArrowDownUp size={14} strokeWidth={2} /></span> Reordered</>);
  if (parts.length === 0) return <>Unchanged</>;
  return <>{parts.map((p, i) => <span key={i}>{i > 0 ? " · " : ""}{p}</span>)}</>;
}

export default function PullRequestReview({ listId, prId, entries, canReview }: PullRequestReviewProps) {
  // Everything selected by default, same as the no-JS form
  const [selected, setSelected] = useState<Set<string>>(new Set(entries.map((e) => e.key)));

  const toggle = (key: string) => {
    setSelected((prev: Set<string>) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <form method="POST" action={`/lists/${listId}/pulls/${prId}`} className="pr-review">
      <input type="hidden" name="action" value="merge" />
      {canReview
        ? (
          <div className="pr-review-controls">
            <button type="button" onClick={() => setSelected(new Set(entries.map((e) => e.key)))}>
              Select all
            </button>
            <button type="button" onClick={() => setSelected(new Set())}>Select none</button>
            <span>{selected.size} of {entries.length} selected</span>
          </div>
        )
        : null}
      <ul className="pr-diff-list">
        {entries.map((entry) => (
          <li key={entry.key} className={`pr-diff-entry pr-diff-${entry.kind}`}>
            <label>
              <input
                type="checkbox"
                name="selected"
                value={entry.key}
                checked={selected.has(entry.key)}
                disabled={!canReview}
                onChange={() => toggle(entry.key)}
              />
              <span className="pr-diff-status"><DiffStatus entry={entry} /></span>
            </label>
            {entry.kind === "removed"
              ? <pre className="pr-diff-content removed">{entry.targetContent}</pre>
              : entry.contentChanged
              ? (
                <>
                  <pre className="pr-diff-content removed">{entry.targetContent}</pre>
                  <pre className="pr-diff-content added">{entry.sourceContent}</pre>
                </>
              )
              : entry.imageId
              ? (
                <div className="pr-diff-tier-item">
                  <img src={`/images/${entry.imageId}`} alt="" loading="lazy" />
                  <span>{entry.sourceContent}</span>
                </div>
              )
              : <pre className="pr-diff-content">{entry.sourceContent}</pre>}
          </li>
        ))}
      </ul>
      {canReview ? <button type="submit">Merge selected changes</button> : null}
    </form>
  );
}
