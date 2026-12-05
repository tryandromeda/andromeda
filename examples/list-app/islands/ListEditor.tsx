/** @jsxImportSource preact */
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Notebook-style list editor with an outline rail beside a canvas of cells.

import {
  AlertTriangle,
  CheckSquare,
  GripVertical,
  Heart,
  Plus,
  Square,
  Trash2,
} from "lucide-preact";
import { useState } from "preact/hooks";
import type { ListType } from "../db.ts";

type ListIconName =
  | "grip"
  | "trash"
  | "plus"
  | "heart"
  | "warning"
  | "check-square"
  | "square"
  | "heart-fill";

function Icon({ name }: { name: ListIconName; }) {
  return (
    <span className="icon">
      {name === "grip" ? <GripVertical size="1em" aria-hidden="true" /> : null}
      {name === "trash" ? <Trash2 size="1em" aria-hidden="true" /> : null}
      {name === "plus" ? <Plus size="1em" aria-hidden="true" /> : null}
      {name === "heart" ? <Heart size="1em" aria-hidden="true" /> : null}
      {name === "heart-fill" ? <Heart size="1em" fill="currentColor" aria-hidden="true" /> : null}
      {name === "warning" ? <AlertTriangle size="1em" aria-hidden="true" /> : null}
      {name === "check-square" ? <CheckSquare size="1em" aria-hidden="true" /> : null}
      {name === "square" ? <Square size="1em" aria-hidden="true" /> : null}
    </span>
  );
}

interface Cell {
  id: number;
  content: string;
  position: number;
  previewHtml: string;
  likeCount: number;
  liked: boolean;
  /** Checklists: ticked off. */
  checked: boolean;
}

export interface ListEditorProps {
  listId: number;
  listType: ListType;
  items: {
    id: number;
    content: string;
    position: number;
    like_count?: number;
    viewer_has_liked?: number;
    checked_at?: string | null;
  }[];
  previewByItemId: Record<number, string>;
}

function sortedByPosition(cells: Cell[]): Cell[] {
  return [...cells].sort((a, b) => a.position - b.position || a.id - b.id);
}

function orderedCells(cells: Cell[], listType: ListType): Cell[] {
  if (listType !== "community_ranked") return sortedByPosition(cells);
  return [...cells].sort((a, b) =>
    b.likeCount - a.likeCount || a.position - b.position || a.id - b.id
  );
}

// Markdown escapes raw HTML, so warn when a draft has tags.
// A fixed tag list so prose like "5 < 7" doesn't trip it.
const HTML_TAGS = new Set([
  "a", "abbr", "article", "aside", "b", "blockquote", "br", "button", "canvas",
  "code", "col", "div", "em", "embed", "figure", "footer", "form", "h1", "h2",
  "h3", "h4", "h5", "h6", "header", "hr", "i", "iframe", "img", "input",
  "label", "li", "link", "main", "mark", "meta", "nav", "object", "ol", "p",
  "pre", "s", "script", "section", "select", "small", "span", "strong",
  "style", "sub", "sup", "svg", "table", "tbody", "td", "textarea", "tfoot",
  "th", "thead", "tr", "u", "ul", "video",
]);

function isAsciiAlnum(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") ||
    (ch >= "0" && ch <= "9");
}

/** True if `text` will render a literal tag. Scans code points since Nova regex indices are byte offsets. */
function looksLikeHtml(text: string): boolean {
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== "<") continue;
    // `<!-- ... -->` counts too
    if (chars[i + 1] === "!" && chars[i + 2] === "-" && chars[i + 3] === "-") {
      return true;
    }
    let j = chars[i + 1] === "/" ? i + 2 : i + 1;
    let name = "";
    while (j < chars.length && isAsciiAlnum(chars[j])) {
      name += chars[j];
      j++;
    }
    if (name === "" || !HTML_TAGS.has(name.toLowerCase())) continue;
    // A real tag name ends with `>`, whitespace or `/`
    const after = chars[j];
    if (after === ">" || after === "/" || after === " " || after === "\n" ||
      after === "\t") {
      return true;
    }
  }
  return false;
}

/** Warning shown under an editor whose draft contains HTML. */
function HtmlWarning() {
  return (
    <p className="editor-warning">
      <Icon name="warning" />
      {/* One span so the sentence is a single flex child and wraps as prose */}
      <span>
        HTML isn't supported here — tags are shown as plain text. Use markdown
        instead: <code>**bold**</code> <code>*italic*</code>{" "}
        <code>[text](url)</code> <code>`code`</code>
      </span>
    </p>
  );
}

/** First non-empty line of a cell's raw content, stripped of markdown heading markers, for the outline. */
function outlineLabel(content: string): string {
  const line = content.split("\n").find((l) => l.trim().length > 0) ?? "";
  const stripped = line.replace(/^#{1,6}\s*/, "").trim();
  const text = stripped || "(empty)";
  return text.length > 34 ? `${text.slice(0, 34)}…` : text;
}

// Scrollspy for the outline. Plain DOM since there's no `useEffect`; the module-level
// guard keeps re-renders from attaching a second listener.
let scrollSpyAttached = false;

function attachScrollSpy() {
  if (scrollSpyAttached) return;
  scrollSpyAttached = true;

  const TOP_OFFSET = 70; // clears the sticky .notebook-topbar (53px)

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

async function api<T = null>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const res = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers ?? {}) },
  });
  if (!res.ok) {
    const problem = await res.json().catch(() => ({}) as { error?: string; });
    throw new Error(
      (problem as { error?: string; }).error ??
        `Request failed (${res.status})`,
    );
  }
  return (res.status === 204 ? null : await res.json()) as T;
}

export default function ListEditor(
  { listId, listType, items, previewByItemId }: ListEditorProps,
) {
  const [cells, setCells] = useState<Cell[]>(
    items.map((item) => ({
      id: item.id,
      content: item.content,
      position: item.position,
      previewHtml: previewByItemId[item.id] ?? "",
      likeCount: item.like_count ?? 0,
      liked: item.viewer_has_liked === 1,
      checked: !!item.checked_at,
    })),
  );
  const [hideDone, setHideDone] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draftContent, setDraftContent] = useState("");
  const [draggedId, setDraggedId] = useState<number | null>(null);
  const [newContent, setNewContent] = useState("");
  const [error, setError] = useState("");
  const [pendingLikeId, setPendingLikeId] = useState<number | null>(null);

  const commitEdit = (id: number) => {
    const content = draftContent;
    setEditingId(null);
    const current = cells.find((cell) => cell.id === id);
    if (current?.content === content) return;
    api<{ content: string; previewHtml: string; }>(
      `/api/lists/${listId}/items/${id}`,
      {
        method: "PUT",
        body: JSON.stringify({ content }),
      },
    )
      .then((updated) => {
        setCells((list: Cell[]) =>
          list.map((
            c,
          ) => (c.id === id ?
            {
              ...c,
              content: updated.content,
              previewHtml: updated.previewHtml,
            } :
            c)
          )
        );
      })
      .catch((err: Error) => setError(err.message));
  };

  // Commit explicitly since blur isn't reliably ordered before the next click.
  // Clicking the active cell again deselects it.
  const startEdit = (cell: Cell) => {
    if (editingId === cell.id) {
      commitEdit(cell.id);
      return;
    }
    if (editingId !== null) commitEdit(editingId);
    setEditingId(cell.id);
    setDraftContent(cell.content);
  };

  const cancelEdit = () => setEditingId(null);

  const deleteCell = (id: number) => {
    if (editingId === id) setEditingId(null);
    api(`/api/lists/${listId}/items/${id}`, { method: "DELETE" })
      .then(() => setCells((list: Cell[]) => list.filter((c) => c.id !== id)))
      .catch((err: Error) => setError(err.message));
  };

  const addCell = () => {
    const content = newContent.trim();
    if (!content) return;
    api<{
      id: number;
      content: string;
      position: number;
      previewHtml: string;
    }>(`/api/lists/${listId}/items`, {
      method: "POST",
      body: JSON.stringify({ content }),
    })
      .then((c) => {
        setCells((
          list: Cell[],
        ) => [...list, {
          id: c.id,
          content: c.content,
          position: c.position,
          previewHtml: c.previewHtml,
          likeCount: 0,
          liked: false,
          checked: false,
        }]);
        setNewContent("");
        setError("");
      })
      .catch((err: Error) => setError(err.message));
  };

  // The cell being dragged over and which side the drop lands on.
  // Tracked on the container, not each cell: the drop gap is margin, which doesn't fire dragover.
  const [dropTarget, setDropTarget] = useState<
    { id: number; position: "before" | "after" } | null
  >(null);

  const onCanvasDragOver = (
    e: { preventDefault(): void; clientY: number; currentTarget: Element },
  ) => {
    e.preventDefault();
    if (draggedId === null) return;
    let closestId: number | null = null;
    let closestDist = Infinity;
    let position: "before" | "after" = "before";
    for (const el of Array.from(e.currentTarget.querySelectorAll('.cell[id^="cell-"]'))) {
      const id = Number(el.id.slice("cell-".length));
      if (id === draggedId) continue;
      const rect = el.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      const dist = Math.abs(e.clientY - mid);
      if (dist < closestDist) {
        closestDist = dist;
        closestId = id;
        position = e.clientY < mid ? "before" : "after";
      }
    }
    if (closestId === null) return;
    setDropTarget((prev: { id: number; position: "before" | "after" } | null) =>
      prev && prev.id === closestId && prev.position === position ? prev : { id: closestId, position }
    );
  };

  const onCanvasDrop = () => {
    if (dropTarget) dropOn(dropTarget.id, dropTarget.position);
    else clearDragState();
  };

  const clearDragState = () => {
    setDraggedId(null);
    setDropTarget(null);
  };

  const dropOn = (targetId: number, position: "before" | "after") => {
    if (listType === "community_ranked") return;
    const dragged = draggedId;
    clearDragState();
    if (dragged === null || dragged === targetId) return;

    const others = sortedByPosition(cells.filter((c) => c.id !== dragged));
    const targetIndex = others.findIndex((c) => c.id === targetId);
    const target = others[targetIndex];
    const neighbor = position === "before" ? others[targetIndex - 1] : others[targetIndex + 1];
    const newPosition = neighbor ?
      (neighbor.position + target.position) / 2 :
      (position === "before" ? target.position - 1 : target.position + 1);

    setCells((list: Cell[]) =>
      list.map((c) => (c.id === dragged ? { ...c, position: newPosition } : c))
    );
    api(`/api/lists/${listId}/items/${dragged}`, {
      method: "PUT",
      body: JSON.stringify({ position: newPosition }),
    })
      .catch((err: Error) => setError(err.message));
  };


  // Optimistic, reverts if the save fails
  const toggleChecked = (cell: Cell) => {
    const checked = !cell.checked;
    const setChecked = (value: boolean) =>
      setCells((list: Cell[]) =>
        list.map((c) => (c.id === cell.id ? { ...c, checked: value } : c))
      );
    setChecked(checked);
    api(`/api/lists/${listId}/items/${cell.id}`, {
      method: "PUT",
      body: JSON.stringify({ checked }),
    })
      .catch((err: Error) => {
        setChecked(!checked);
        setError(err.message);
      });
  };

  const toggleItemLike = (cell: Cell) => {
    if (pendingLikeId !== null) return;
    setPendingLikeId(cell.id);
    api<{ liked: boolean; count: number; }>(
      `/api/lists/${listId}/items/${cell.id}/like`,
      {
        method: cell.liked ? "DELETE" : "POST",
      },
    )
      .then((next) => {
        setCells((list: Cell[]) =>
          list.map((candidate) =>
            candidate.id === cell.id ?
              {
                ...candidate,
                liked: next.liked,
                likeCount: next.count,
              } :
              candidate
          )
        );
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setPendingLikeId(null));
  };

  // Also runs during SSR, where `window`/`document` don't exist
  if (typeof window !== "undefined") attachScrollSpy();

  const isChecklist = listType === "checklist";
  const doneCount = cells.filter((cell) => cell.checked).length;
  const ordered = orderedCells(cells, listType).filter((cell) =>
    !(isChecklist && hideDone && cell.checked && editingId !== cell.id)
  );
  const placeholder = listType === "github_repos" ?
    "owner/repo" :
    listType === "community_ranked" ?
    "Add something for the community to rank..." :
    listType === "packages" ?
    "npm/express or crates/serde" :
    isChecklist ?
    "Add something to do, see or try..." :
    "Write markdown...";

  const outlineLinks = () => (
    <nav className="notebook-outline" aria-label="List outline">
      {ordered.map((cell, i) => (
        <a
          key={cell.id}
          href={`#cell-${cell.id}`}
          className={editingId === cell.id ? "current" : ""}
          onClick={() => startEdit(cell)}
        >
          <span className="idx">{String(i + 1).padStart(2, "0")}</span>
          <span className="label">{outlineLabel(cell.content)}</span>
        </a>
      ))}
      {ordered.length === 0 ?
        <p className="notebook-outline-empty">No cells yet</p> :
        null}
    </nav>
  );

  return (
    <>
      <details className="notebook-mobile-outline">
        <summary>
          <span>Outline</span>
          <span className="notebook-outline-count">
            {ordered.length} {ordered.length === 1 ? "cell" : "cells"}
          </span>
        </summary>
        {outlineLinks()}
      </details>
      <aside className="notebook-rail">
        <div className="notebook-rail-label">Outline</div>
        {outlineLinks()}
      </aside>
      <main
        className="notebook-canvas"
        onDragOver={draggedId !== null ?
          (e: { preventDefault(): void; clientY: number; currentTarget: Element; }) =>
            onCanvasDragOver(e) :
          undefined}
        onDrop={draggedId !== null ? onCanvasDrop : undefined}
      >
        {error ? <p className="error">{error}</p> : null}
        {isChecklist ?
          (
            <div className="checklist-progress">
              <div
                className="checklist-bar"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={cells.length}
                aria-valuenow={doneCount}
                aria-label="Progress"
              >
                <span
                  style={`width: ${cells.length === 0 ? 0 : (doneCount / cells.length) * 100}%`}
                >
                </span>
              </div>
              <span className="checklist-count">
                {doneCount} of {cells.length} done
              </span>
              {doneCount > 0 ?
                (
                  <button
                    type="button"
                    className="checklist-hide"
                    aria-pressed={hideDone ? "true" : "false"}
                    onClick={() => setHideDone(!hideDone)}
                  >
                    {hideDone ? "Show done" : "Hide done"}
                  </button>
                ) :
                null}
            </div>
          ) :
          null}
        {ordered.map((cell, index) => (
          <div
            key={cell.id}
            id={`cell-${cell.id}`}
            className={[
              editingId === cell.id ? "cell active" : "cell",
              listType === "community_ranked" ? "community-ranked-cell" : "",
              draggedId === cell.id ? "dragging" : "",
              isChecklist && cell.checked ? "checked" : "",
              dropTarget && dropTarget.id === cell.id ? `drop-${dropTarget.position}` : "",
            ].filter(Boolean).join(" ")}
            draggable={listType !== "community_ranked" && editingId === null ?
              "true" :
              "false"}
            onDragStart={() => setDraggedId(cell.id)}
            onDragEnd={clearDragState}
          >
            {listType === "community_ranked" ?
              (
                <span className="cell-rank" title="Ranked by community likes">
                  #{index + 1}
                </span>
              ) :
              (
                <span className="cell-handle" title="Drag to reorder">
                  <Icon name="grip" />
                </span>
              )}
            {isChecklist ?
              (
                <button
                  type="button"
                  className="cell-check"
                  role="checkbox"
                  aria-checked={cell.checked ? "true" : "false"}
                  aria-label={cell.checked ? "Mark as not done" : "Mark as done"}
                  title={cell.checked ? "Mark as not done" : "Mark as done"}
                  onClick={() => toggleChecked(cell)}
                >
                  <Icon name={cell.checked ? "check-square" : "square"} />
                </button>
              ) :
              null}
            {editingId === cell.id ?
              (
                <div className="cell-editor-wrap">
                  <textarea
                    className="cell-editor"
                    autofocus
                    rows={4}
                    value={draftContent}
                    onInput={(e: { target: { value: string; }; }) =>
                      setDraftContent(e.target.value)}
                    onBlur={() => commitEdit(cell.id)}
                    onKeyDown={(e: { key: string; preventDefault(): void; }) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        cancelEdit();
                      }
                    }}
                  >
                  </textarea>
                  {looksLikeHtml(draftContent) ? <HtmlWarning /> : null}
                </div>
              ) :
              (
                <div
                  className="cell-body"
                  onMouseDown={(e: { preventDefault(): void; }) => {
                    // Keep the textarea from blurring first, or the blur render
                    // makes cells draggable mid-gesture and the click is dropped
                    if (editingId !== null) e.preventDefault();
                  }}
                  onClick={() => startEdit(cell)}
                  dangerouslySetInnerHTML={{ __html: cell.previewHtml }}
                >
                </div>
              )}
            {listType === "community_ranked" ?
              (
                <button
                  type="button"
                  className={cell.liked ?
                    "item-like-button liked" :
                    "item-like-button"}
                  disabled={pendingLikeId === cell.id}
                  aria-label={`${cell.liked ? "Unlike" : "Like"} this item`}
                  onClick={() => toggleItemLike(cell)}
                >
                  <Icon name={cell.liked ? "heart-fill" : "heart"} />{" "}
                  {cell.likeCount}
                </button>
              ) :
              null}
            <button
              type="button"
              className="cell-kill"
              onClick={() => deleteCell(cell.id)}
              title="Delete cell"
            >
              <Icon name="trash" />
            </button>
          </div>
        ))}
        <div className="notebook-add-cell">
          <textarea
            rows={2}
            placeholder={placeholder}
            value={newContent}
            onInput={(e: { target: { value: string; }; }) =>
              setNewContent(e.target.value)}
          >
          </textarea>
          <button type="button" onClick={() => addCell()}>
            <Icon name="plus" /> Add
          </button>
        </div>
        {looksLikeHtml(newContent) ? <HtmlWarning /> : null}
      </main>
    </>
  );
}
