/** @jsxImportSource preact */
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Tier-list editor for a list's owners with tier rows, unranked toolbox, and add form.

import { Image, Plus } from "lucide-preact";
import { useState } from "preact/hooks";
import type { TierKey } from "../db.ts";

function Icon({ name }: { name: "plus" | "image" }) {
  return (
    <span className="icon">
      {name === "plus" ? <Plus size="1em" aria-hidden="true" /> : null}
      {name === "image" ? <Image size="1em" aria-hidden="true" /> : null}
    </span>
  );
}

/** Local copy of db.ts's TIER_KEYS. */
const TIERS: TierKey[] = ["S", "A", "B", "C", "D", "F"];

/** Where an item can sit: a tier, or the toolbox (an item with no tier). */
type Zone = TierKey | "toolbox";

interface Item {
  id: number;
  content: string;
  image_id: string | null;
  tier: TierKey | null;
  position: number;
}

export interface TierListEditorProps {
  listId: number;
  items: Item[];
}

const tierOf = (zone: Zone): TierKey | null => zone === "toolbox" ? null : zone;
const zoneOf = (item: Item): Zone => item.tier ?? "toolbox";

function itemsIn(items: Item[], zone: Zone): Item[] {
  const tier = tierOf(zone);
  return items
    .filter((item) => item.tier === tier)
    .sort((a, b) => a.position - b.position || a.id - b.id);
}

async function api<T = null>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers ?? {}) },
  });
  if (!res.ok) {
    const problem = await res.json().catch(() => ({}) as { error?: string });
    throw new Error((problem as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return (res.status === 204 ? null : await res.json()) as T;
}

/** Edge length of the square every uploaded image is redrawn to. */
const IMAGE_SIZE = 256;

/** Crops `file` to a centred IMAGE_SIZE square as a WebP (or JPEG) data URL. */
function prepareImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const canvas = document.createElement("canvas");
      canvas.width = IMAGE_SIZE;
      canvas.height = IMAGE_SIZE;
      const g = canvas.getContext("2d");
      if (!g) return reject(new Error("Couldn't process that image"));
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const sx = (img.naturalWidth - side) / 2;
      const sy = (img.naturalHeight - side) / 2;
      const draw = (background: string | null) => {
        g.clearRect(0, 0, IMAGE_SIZE, IMAGE_SIZE);
        if (background) {
          g.fillStyle = background;
          g.fillRect(0, 0, IMAGE_SIZE, IMAGE_SIZE);
        }
        g.drawImage(img, sx, sy, side, side, 0, 0, IMAGE_SIZE, IMAGE_SIZE);
      };
      draw(null);
      let data = canvas.toDataURL("image/webp", 0.85);
      // No WebP support gives back a large PNG. Use JPEG on white so transparency doesn't go black
      if (!data.startsWith("data:image/webp")) {
        draw("#ffffff");
        data = canvas.toDataURL("image/jpeg", 0.88);
      }
      resolve(data);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Couldn't read that image"));
    };
    img.src = url;
  });
}

// Adding pictures: the picker, dropped files or folders, and paste all end in addFiles()

/** Extensions to trust when a dropped file reports no MIME type (folder drops often don't). */
const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|avif|bmp|heic|heif)$/i;

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || IMAGE_EXTENSIONS.test(file.name);
}

/** "best_pizza-2.jpg" to "best pizza 2". */
function titleFromFileName(name: string): string {
  const base = name
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (base || "Untitled").slice(0, 80);
}

/** Natural order, so "item 2" sorts before "item 10". */
const byFileName = (a: File, b: File) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** Whether a drag carries files from outside the page, as opposed to a tile being moved. */
function carriesFiles(e: DragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
}

/** Every file in a dropped folder, however deeply nested. */
async function filesInEntry(entry: FileSystemEntry): Promise<File[]> {
  if (entry.isFile) {
    return [
      await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject)
      ),
    ];
  }
  if (!entry.isDirectory) return [];
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const children: FileSystemEntry[] = [];
  // readEntries returns at most ~100 entries per call
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject)
    );
    if (batch.length === 0) break;
    children.push(...batch);
  }
  return (await Promise.all(children.map(filesInEntry))).flat();
}

/** The files in a drop, with folders expanded. Entries must be read synchronously in the event. */
function droppedFiles(dataTransfer: DataTransfer | null): Promise<File[]> {
  if (!dataTransfer) return Promise.resolve([]);
  const entries = Array.from(dataTransfer.items)
    .map((item) => (item.kind === "file" ? item.webkitGetAsEntry?.() : null))
    .filter((entry): entry is FileSystemEntry => !!entry);
  if (entries.length === 0) return Promise.resolve(Array.from(dataTransfer.files));
  return Promise.all(entries.map(filesInEntry)).then((nested) => nested.flat());
}

// One document paste listener per page, calling the latest render's handler (no effect hook)
let pasteHandler: ((e: ClipboardEvent) => void) | null = null;
let pasteListenerAttached = false;
function attachPasteListener() {
  if (pasteListenerAttached || typeof document === "undefined") return;
  pasteListenerAttached = true;
  document.addEventListener("paste", (e) => pasteHandler?.(e as ClipboardEvent));
}

/** Moves the cursor to the add form's title box, e.g. after staging a pasted image. */
function focusTitleInput() {
  const input = document.querySelector<HTMLInputElement>(".toolbox-title-input");
  if (!input) return;
  input.scrollIntoView({ block: "center", behavior: "smooth" });
  input.focus();
}

export default function TierListEditor({ listId, items: initialItems }: TierListEditorProps) {
  const [items, setItems] = useState<Item[]>(initialItems);
  const [dragId, setDragId] = useState<number | null>(null);
  const [drop, setDrop] = useState<{ zone: Zone; beforeId: number | null } | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [title, setTitle] = useState("");
  const [image, setImage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** Progress of a multi-file upload, or null when none is running. */
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  /** Files are being dragged over the editor. */
  const [fileDrag, setFileDrag] = useState(false);

  const selected = items.find((item) => item.id === selectedId) ?? null;

  /** Moves `id` into `zone`, before `beforeId` (or to the end for null). */
  const move = (id: number, zone: Zone, beforeId: number | null) => {
    const item = items.find((candidate) => candidate.id === id);
    if (!item) return;
    const siblings = itemsIn(items.filter((other) => other.id !== id), zone);
    let index = beforeId === null ? siblings.length : siblings.findIndex((s) => s.id === beforeId);
    if (index < 0) index = siblings.length;
    const prev = siblings[index - 1];
    const next = siblings[index];

    // No-op move
    if (zoneOf(item) === zone) {
      const current = itemsIn(items, zone);
      const at = current.findIndex((c) => c.id === id);
      if (current[at - 1]?.id === prev?.id && current[at + 1]?.id === next?.id) return;
    }

    const position = prev && next ?
      (prev.position + next.position) / 2 :
      prev ?
      prev.position + 1 :
      next ?
      next.position - 1 :
      item.position;
    const tier = tierOf(zone);

    setItems((list: Item[]) => list.map((i) => i.id === id ? { ...i, tier, position } : i));
    setError("");
    api(`/api/lists/${listId}/items/${id}`, {
      method: "PUT",
      body: JSON.stringify({ tier, position }),
    }).catch((err: Error) => {
      // Revert just this item so later moves survive
      setItems((list: Item[]) => list.map((i) => i.id === id ? item : i));
      setError(err.message);
    });
  };

  const clearDrag = () => {
    setDragId(null);
    setDrop(null);
  };

  // Drops are handled per zone, not per tile. Insert before the first tile after the pointer in reading order
  const dropHandlers = (zone: Zone) => ({
    onDragOver: (e: DragEvent & { currentTarget: Element }) => {
      if (dragId === null) {
        // Files from outside
        if (!carriesFiles(e)) return;
        e.preventDefault();
        setDrop((prev: { zone: Zone; beforeId: number | null } | null) =>
          prev && prev.zone === zone ? prev : { zone, beforeId: null }
        );
        return;
      }
      e.preventDefault();
      let beforeId: number | null = null;
      for (const el of Array.from(e.currentTarget.querySelectorAll(".tier-tile[data-id]"))) {
        const id = Number((el as HTMLElement).dataset.id);
        if (id === dragId) continue;
        const rect = el.getBoundingClientRect();
        const sameLine = Math.abs(e.clientY - (rect.top + rect.height / 2)) <= rect.height / 2;
        if (e.clientY < rect.top || (sameLine && e.clientX < rect.left + rect.width / 2)) {
          beforeId = id;
          break;
        }
      }
      setDrop((prev: { zone: Zone; beforeId: number | null } | null) =>
        prev && prev.zone === zone && prev.beforeId === beforeId ? prev : { zone, beforeId }
      );
    },
    onDragLeave: (e: DragEvent & { currentTarget: Element }) => {
      // dragleave also fires when moving onto a child
      const into = e.relatedTarget as Node | null;
      if (into && e.currentTarget.contains(into)) return;
      setDrop((prev: { zone: Zone } | null) => prev && prev.zone === zone ? null : prev);
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      if (dragId === null && carriesFiles(e)) {
        // Files dropped on a tier go into it, not the toolbox
        e.stopPropagation();
        setFileDrag(false);
        clearDrag();
        droppedFiles(e.dataTransfer).then((files) => addFiles(files, tierOf(zone)));
        return;
      }
      if (dragId !== null && drop && drop.zone === zone) move(dragId, zone, drop.beforeId);
      clearDrag();
    },
    // Tap-to-move: sends the selected item to the end of this zone
    onClick: () => {
      if (selectedId === null) return;
      move(selectedId, zone, null);
      setSelectedId(null);
    },
  });

  const zoneClass = (zone: Zone, base: string) => {
    let cls = base;
    if (drop && drop.zone === zone) cls += " drop-here";
    if (drop && drop.zone === zone && drop.beforeId === null) cls += " drop-end";
    if (selectedId !== null) cls += " awaiting-move";
    return cls;
  };

  const toggleSelect = (id: number) =>
    setSelectedId((current: number | null) => current === id ? null : id);

  const tile = (item: Item, zone: Zone) => {
    let cls = item.image_id ? "tier-tile" : "tier-tile text-only";
    if (item.id === selectedId) cls += " selected";
    if (item.id === dragId) cls += " dragging";
    if (drop && drop.zone === zone && drop.beforeId === item.id) cls += " drop-before";
    return (
      <div
        key={item.id}
        className={cls}
        data-id={String(item.id)}
        draggable="true"
        tabIndex={0}
        role="button"
        aria-pressed={item.id === selectedId ? "true" : "false"}
        title={item.content}
        onDragStart={(e: DragEvent) => {
          setSelectedId(null);
          setDragId(item.id);
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", String(item.id));
          }
        }}
        onDragEnd={clearDrag}
        onClick={(e: Event) => {
          // Don't bubble to the zone's tap-to-move
          e.stopPropagation();
          toggleSelect(item.id);
        }}
        onKeyDown={(e: KeyboardEvent) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            toggleSelect(item.id);
          } else if (e.key === "Escape") {
            setSelectedId(null);
          }
        }}
      >
        {item.image_id ?
          <img src={`/images/${item.image_id}`} alt={item.content} loading="lazy" draggable="false" /> :
          null}
        <span className="tier-tile-title">{item.content}</span>
      </div>
    );
  };

  const rename = (item: Item) => {
    const next = window.prompt("Rename item", item.content);
    if (next === null) return;
    const content = next.trim();
    if (!content || content === item.content) return;
    api<Item>(`/api/lists/${listId}/items/${item.id}`, {
      method: "PUT",
      body: JSON.stringify({ content }),
    })
      .then((updated) =>
        setItems((list: Item[]) =>
          list.map((i) => i.id === item.id ? { ...i, content: updated.content } : i)
        )
      )
      .catch((err: Error) => setError(err.message));
  };

  const remove = (item: Item) => {
    if (!confirm(`Delete "${item.content}"? This can't be undone.`)) return;
    api(`/api/lists/${listId}/items/${item.id}`, { method: "DELETE" })
      .then(() => {
        setItems((list: Item[]) => list.filter((i) => i.id !== item.id));
        setSelectedId(null);
      })
      .catch((err: Error) => setError(err.message));
  };

  /** Puts one picture in the add form, so its title can be checked before adding. */
  const stage = (file: File, titleFromName: boolean) =>
    prepareImage(file)
      .then((data) => {
        setImage(data);
        setError("");
        if (titleFromName) {
          setTitle((current: string) => current.trim() ? current : titleFromFileName(file.name));
        }
        focusTitleInput();
      })
      .catch((err: Error) => setError(err.message));

  /** Adds pictures from files. A single toolbox picture is staged in the form; more are added sequentially. */
  const addFiles = async (files: File[], tier: TierKey | null) => {
    if (bulk) {
      setError("Still adding the last batch — drop these again once it's done.");
      return;
    }
    const images = files.filter(isImageFile).sort(byFileName);
    const skipped = files.length - images.length;
    if (images.length === 0) {
      setError(files.length === 0 ? "No files found in that drop." : "None of those files are images.");
      return;
    }
    if (images.length === 1 && tier === null) {
      await stage(images[0], true);
      return;
    }

    setError("");
    setBulk({ done: 0, total: images.length });
    let failed = 0;
    let lastError = "";
    for (const file of images) {
      try {
        const data = await prepareImage(file);
        const item = await api<Item>(`/api/lists/${listId}/items`, {
          method: "POST",
          body: JSON.stringify({ content: titleFromFileName(file.name), image: data, tier }),
        });
        setItems((list: Item[]) => [...list, item]);
      } catch (err) {
        failed++;
        lastError = (err as Error).message;
        // List is full
        if (/at most \d+ items/.test(lastError)) {
          failed += images.length - (images.indexOf(file) + 1);
          break;
        }
      }
      setBulk((b: { done: number; total: number } | null) => b && { ...b, done: b.done + 1 });
    }
    setBulk(null);

    const notes: string[] = [];
    if (failed > 0) notes.push(`${failed} of ${images.length} couldn't be added (${lastError})`);
    if (skipped > 0) notes.push(`${skipped} non-image ${skipped === 1 ? "file was" : "files were"} skipped`);
    setError(notes.join(". "));
  };

  const pickImage = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    // Cleared so picking the same file again still fires
    input.value = "";
    addFiles(files, null);
  };

  // A pasted image is staged in the add form with an empty title
  pasteHandler = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData?.files ?? []).filter(isImageFile);
    if (files.length === 0) return;
    e.preventDefault();
    if (files.length === 1) stage(files[0], false);
    else addFiles(files, null);
  };
  attachPasteListener();

  const add = (e: Event) => {
    e.preventDefault();
    const content = title.trim();
    if (!content) {
      setError("Give the item a title");
      return;
    }
    setBusy(true);
    api<Item>(`/api/lists/${listId}/items`, {
      method: "POST",
      body: JSON.stringify({ content, image }),
    })
      .then((item) => {
        setItems((list: Item[]) => [...list, item]);
        setTitle("");
        setImage(null);
        setError("");
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  };

  const unranked = itemsIn(items, "toolbox");

  return (
    <div
      className={fileDrag ? "tier-page tier-editor file-drag" : "tier-page tier-editor"}
      onDragOver={(e: DragEvent) => {
        if (dragId !== null || !carriesFiles(e)) return;
        e.preventDefault();
        if (!fileDrag) setFileDrag(true);
      }}
      onDragLeave={(e: DragEvent & { currentTarget: Element }) => {
        const into = e.relatedTarget as Node | null;
        if (into && e.currentTarget.contains(into)) return;
        setFileDrag(false);
        setDrop(null);
      }}
      onDrop={(e: DragEvent) => {
        // Drops outside a tier row go to the toolbox
        if (dragId !== null || !carriesFiles(e)) return;
        e.preventDefault();
        setFileDrag(false);
        setDrop(null);
        droppedFiles(e.dataTransfer).then((files) => addFiles(files, null));
      }}
    >
      <p className="tier-hint">
        Drag items between tiers — or tap an item, then tap the tier it belongs in.
        Drop or paste pictures to add them; drop them on a tier to rank them at once.
      </p>
      {error ? <p className="error">{error}</p> : null}
      {bulk ?
        (
          <p className="tier-bulk-status" role="status">
            Adding {Math.min(bulk.done + 1, bulk.total)} of {bulk.total}…
          </p>
        ) :
        null}

      <div className="tier-board">
        {TIERS.map((tier) => (
          <div key={tier} className={zoneClass(tier, "tier-row")} {...dropHandlers(tier)}>
            <div className={`tier-label tier-label-${tier}`}>{tier}</div>
            <div className="tier-items">
              {itemsIn(items, tier).map((item) => tile(item, tier))}
            </div>
          </div>
        ))}
      </div>

      {selected ?
        (
          <div className="tier-selection">
            <span className="tier-selection-name">
              <b>{selected.content}</b> selected — tap a tier to move it
            </span>
            <button type="button" className="button-secondary" onClick={() => rename(selected)}>
              Rename
            </button>
            {selected.tier !== null ?
              (
                <button
                  type="button"
                  className="button-secondary"
                  onClick={() => {
                    move(selected.id, "toolbox", null);
                    setSelectedId(null);
                  }}
                >
                  Unrank
                </button>
              ) :
              null}
            <button type="button" className="button-secondary danger" onClick={() => remove(selected)}>
              Delete
            </button>
            <button type="button" onClick={() => setSelectedId(null)}>Done</button>
          </div>
        ) :
        null}

      <section className={zoneClass("toolbox", "tier-toolbox")} {...dropHandlers("toolbox")}>
        <h2 className="tier-toolbox-title">
          Toolbox <span className="tier-toolbox-count">{unranked.length}</span>
        </h2>
        <div className="tier-items">
          {unranked.map((item) => tile(item, "toolbox"))}
        </div>
        {unranked.length === 0 ?
          (
            <p className="tier-toolbox-empty">
              {items.length === 0 ?
                "Add items below, then drag them into a tier." :
                "Everything's ranked. New items land here."}
            </p>
          ) :
          null}

        {/* A tap in the form shouldn't move the selection to the toolbox */}
        <form className="toolbox-add" onSubmit={add} onClick={(e: Event) => e.stopPropagation()}>
          <label className={image ? "toolbox-image-pick has-image" : "toolbox-image-pick"}>
            {image ? <img src={image} alt="" /> : <Icon name="image" />}
            <span className="visually-hidden">{image ? "Change image" : "Choose images"}</span>
            <input type="file" accept="image/*" multiple onChange={pickImage} />
          </label>
          <input
            type="text"
            className="toolbox-title-input"
            placeholder="Item title"
            maxLength={80}
            value={title}
            onInput={(e: Event) => setTitle((e.target as HTMLInputElement).value)}
            aria-label="Item title"
          />
          <button type="submit" disabled={busy}>
            <Icon name="plus" /> {busy ? "Adding…" : "Add"}
          </button>
        </form>
      </section>
    </div>
  );
}
