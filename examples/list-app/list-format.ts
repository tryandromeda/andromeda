// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { isTierKey, type ListItem, type ListType, TIER_KEYS, type TierKey } from "./db.ts";

export type ExportFormat = "md" | "json" | "csv";

export interface ExportableList {
  title: string;
  description: string;
  list_type: ListType;
  tags: string[];
  /** The list's own page, absolute. */
  url: string;
  items: ListItem[];
  /** Absolute origin, for turning image ids into links that work elsewhere. */
  origin: string;
}

/** Items in reading order: tier lists by tier, then unranked. */
function exportOrder(list: ExportableList): ListItem[] {
  if (list.list_type !== "tier_list") return list.items;
  const rank = (tier: TierKey | null) => tier === null ? TIER_KEYS.length : TIER_KEYS.indexOf(tier);
  return [...list.items].sort((a, b) =>
    rank(a.tier) - rank(b.tier) || a.position - b.position || a.id - b.id
  );
}

function imageUrl(list: ExportableList, item: ListItem): string | null {
  return item.image_id ? `${list.origin}/images/${item.image_id}` : null;
}

/** One Markdown list entry, with any further lines of the item indented under it. */
function markdownEntry(marker: string, content: string): string {
  const [first, ...rest] = content.trim().split("\n");
  return [`${marker}${first}`, ...rest.map((line) => line.trim() ? `  ${line}` : "")].join("\n");
}

function toMarkdown(list: ExportableList): string {
  const out: string[] = [`# ${list.title}`, ""];
  if (list.description.trim()) out.push(list.description.trim(), "");
  if (list.tags.length > 0) out.push(list.tags.map((tag) => `#${tag}`).join(" "), "");

  if (list.list_type === "tier_list") {
    const groups: [string, TierKey | null][] = [
      ...TIER_KEYS.map((key) => [key, key] as [string, TierKey]),
      ["Unranked", null],
    ];
    const ordered = exportOrder(list);
    for (const [heading, tier] of groups) {
      const inTier = ordered.filter((item) => item.tier === tier);
      if (inTier.length === 0) continue;
      out.push(`## ${heading}`, "");
      for (const item of inTier) {
        const picture = imageUrl(list, item);
        out.push(`- ${item.content.trim()}${picture ? ` ![](${picture})` : ""}`);
      }
      out.push("");
    }
  } else {
    for (const item of list.items) {
      const marker = list.list_type === "checklist" ? (item.checked_at ? "- [x] " : "- [ ] ") : "- ";
      out.push(markdownEntry(marker, item.content));
    }
    out.push("");
  }
  return out.join("\n");
}

function toJson(list: ExportableList): string {
  return JSON.stringify(
    {
      format: "lists.v1",
      title: list.title,
      description: list.description,
      list_type: list.list_type,
      tags: list.tags,
      url: list.url,
      exported_at: new Date().toISOString(),
      items: exportOrder(list).map((item) => ({
        content: item.content,
        ...(list.list_type === "tier_list" ? { tier: item.tier, image_url: imageUrl(list, item) } : {}),
        ...(list.list_type === "checklist" ? { done: item.checked_at !== null, done_at: item.checked_at } : {}),
      })),
    },
    null,
    2,
  );
}

function csvCell(value: string): string {
  const needsQuotes = value.includes('"') || value.includes(",") || value.includes("\n") ||
    value.includes("\r") || value !== value.trim();
  return needsQuotes ? `"${value.replaceAll('"', '""')}"` : value;
}

function toCsv(list: ExportableList): string {
  const header = ["position", "content"];
  if (list.list_type === "tier_list") header.push("tier", "image_url");
  if (list.list_type === "checklist") header.push("done");
  const rows = exportOrder(list).map((item, index) => {
    const row = [String(index + 1), item.content];
    if (list.list_type === "tier_list") row.push(item.tier ?? "", imageUrl(list, item) ?? "");
    if (list.list_type === "checklist") row.push(item.checked_at ? "yes" : "no");
    return row;
  });
  // BOM so Excel reads UTF-8. The importer strips it.
  return "﻿" + [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export const EXPORT_TYPES: Record<ExportFormat, string> = {
  md: "text/markdown; charset=utf-8",
  json: "application/json; charset=utf-8",
  csv: "text/csv; charset=utf-8",
};

export function exportList(list: ExportableList, format: ExportFormat): string {
  if (format === "json") return toJson(list);
  if (format === "csv") return toCsv(list);
  return toMarkdown(list);
}

/** A safe ASCII file name for the list, without extension. */
export function exportFileName(title: string, fallback: string): string {
  let name = "";
  for (const ch of Array.from(title.toLowerCase())) {
    const keep = (ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9");
    if (keep) name += ch;
    else if (!name.endsWith("-")) name += "-";
  }
  const trimmed = Array.from(name.split("-").filter(Boolean).join("-")).slice(0, 60).join("");
  return trimmed || fallback;
}

// --- Import ----------------------------------------------------------------

export interface ImportedItem {
  content: string;
  tier: TierKey | null;
  checked: boolean;
  /** A link that came with the item (a CSV's URL column, say). */
  link: string | null;
  /** A picture's URL, as written in the file. */
  imageUrl: string | null;
}

export interface ImportedList {
  format: "json" | "csv" | "markdown" | "text";
  title: string | null;
  description: string | null;
  tags: string[];
  /** The list type the file implies: stated outright (JSON), or from tiers and tick boxes. */
  suggestedType: ListType;
  items: ImportedItem[];
}

/** Why an import failed. Redirects carry the code, not the message, so links can't inject text. */
export const IMPORT_ERRORS = {
  empty: "There's nothing to import — choose a file or paste a list.",
  too_big: "That's too big to import. Try a file under 1 MB.",
  bad_json: "That file isn't valid JSON.",
  json_shape: "Couldn't find any items in that JSON. Expected an array, or an object with an \"items\" array.",
  no_items: "Couldn't find any items to import in that.",
} as const;

export type ImportErrorCode = keyof typeof IMPORT_ERRORS;

export type ImportError = Error & { code: ImportErrorCode };

/** A plain Error with a code. Nova: a subclass with a field and constructor throws "Uninitialized this binding". */
function importError(code: ImportErrorCode): ImportError {
  return Object.assign(new Error(IMPORT_ERRORS[code]), { name: "ImportError", code });
}

export function isImportError(error: unknown): error is ImportError {
  return error instanceof Error && error.name === "ImportError" && "code" in error;
}

const LIST_TYPES: ListType[] = ["generic", "github_repos", "community_ranked", "packages", "tier_list", "checklist"];

function item(content: string, fields: Partial<ImportedItem> = {}): ImportedItem {
  return { content, tier: null, checked: false, link: null, imageUrl: null, ...fields };
}

function truthy(value: string): boolean {
  return ["x", "✓", "✔", "yes", "y", "true", "1", "done", "checked", "completed", "watched", "read"]
    .includes(value.trim().toLowerCase());
}

/** "S", "s tier", "Tier S" → "S"; anything else → null. */
function tierFrom(value: string): TierKey | null {
  const key = value.trim().toUpperCase().replaceAll("TIER", "").trim();
  return isTierKey(key) ? key : null;
}

function suggestType(items: ImportedItem[], sawTaskBoxes: boolean): ListType {
  if (items.some((entry) => entry.tier !== null)) return "tier_list";
  if (sawTaskBoxes || items.some((entry) => entry.checked)) return "checklist";
  return "generic";
}

/** Everything after the first `count` code points. Safe on text with emoji, unlike `slice`. */
function dropChars(text: string, count: number): string {
  return Array.from(text).slice(count).join("");
}

/** Splits a trailing `![alt](url)` picture off a line, using `split` rather than a regex. */
function splitTrailingImage(text: string): { text: string; imageUrl: string | null } {
  const trimmed = text.trim();
  if (!trimmed.endsWith(")")) return { text: trimmed, imageUrl: null };
  const parts = trimmed.split("![");
  if (parts.length < 2) return { text: trimmed, imageUrl: null };
  const last = parts[parts.length - 1];
  const halves = last.split("](");
  if (halves.length !== 2) return { text: trimmed, imageUrl: null };
  const url = Array.from(halves[1]).slice(0, -1).join("").trim();
  if (!url || url.includes(" ")) return { text: trimmed, imageUrl: null };
  return { text: parts.slice(0, -1).join("![").trim(), imageUrl: url };
}

// - item, * item, + item, 1. item, 1) item, optionally `[ ]` / `[x]`, indented at most three spaces.
const BULLET = /^ {0,3}([-*+]|\d{1,9}[.)])[ \t]+(\[[ xX]\][ \t]+)?/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+/;

function parseMarkdown(text: string): ImportedList {
  const lines = text.split("\n");
  let title: string | null = null;
  const description: string[] = [];
  const tags: string[] = [];
  const items: ImportedItem[] = [];
  let current: { lines: string[]; tier: TierKey | null; checked: boolean } | null = null;
  let tier: TierKey | null = null;
  let sawTaskBoxes = false;
  let sawBullets = false;

  const finish = () => {
    if (!current) return;
    while (current.lines.length > 0 && !current.lines[current.lines.length - 1].trim()) current.lines.pop();
    const { text: content, imageUrl } = splitTrailingImage(current.lines.join("\n"));
    if (content) items.push(item(content, { tier: current.tier, checked: current.checked, imageUrl }));
    current = null;
  };

  for (const line of lines) {
    const heading = line.match(HEADING);
    if (heading) {
      finish();
      const text = dropChars(line, heading[0].length).replaceAll("#", " ").trim();
      if (heading[1].length === 1 && title === null && items.length === 0) {
        title = text;
      } else {
        // `## S` starts a tier, `## Unranked` the toolbox, anything else ends the tier.
        tier = tierFrom(text);
      }
      continue;
    }
    const bullet = line.match(BULLET);
    if (bullet) {
      finish();
      sawBullets = true;
      const box = bullet[2]?.trim();
      if (box) sawTaskBoxes = true;
      current = { lines: [dropChars(line, bullet[0].length)], tier, checked: box === "[x]" || box === "[X]" };
      continue;
    }
    if (current && (line.trim() === "" || line.startsWith("  ") || line.startsWith("\t"))) {
      // Continuation line of the current item.
      const indent = line.startsWith("\t") ? 1 : Math.min(4, line.length - line.trimStart().length);
      current.lines.push(dropChars(line, indent));
      continue;
    }
    finish();
    if (items.length === 0 && line.trim()) {
      // Before the first item: the description, or the tag line export writes.
      const words = line.trim().split(" ").filter(Boolean);
      if (words.length > 0 && words.every((word) => word.startsWith("#") && word.length > 1)) {
        tags.push(...words.map((word) => dropChars(word, 1)));
      } else {
        description.push(line.trim());
      }
    }
  }
  finish();

  // No bullets: one item per line, or per paragraph if there are blank lines.
  if (!sawBullets) {
    const body = text.split("\n").filter((line) => !line.match(HEADING)).join("\n").trim();
    const blocks = body.includes("\n\n") ? body.split("\n\n") : body.split("\n");
    return {
      format: title === null && !body.includes("\n\n") ? "text" : "markdown",
      title,
      description: null,
      tags: [],
      suggestedType: "generic",
      items: blocks.map((block) => block.trim()).filter(Boolean).map((block) => item(block)),
    };
  }

  return {
    format: "markdown",
    title,
    description: description.length > 0 ? description.join("\n") : null,
    tags,
    suggestedType: suggestType(items, sawTaskBoxes),
    items,
  };
}

/** RFC 4180 CSV (quoted fields, doubled quotes, newlines inside quotes), over code points. */
function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (quoted) {
      if (ch === '"' && chars[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === "") {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const CONTENT_COLUMNS = ["content", "name", "title", "item", "film", "movie", "book", "show", "game", "song", "track", "album"];

function columnIndex(header: string[], names: string[]): number {
  const normalized = header.map((cell) => cell.trim().toLowerCase());
  for (const name of names) {
    const index = normalized.indexOf(name);
    if (index !== -1) return index;
  }
  return -1;
}

function delimiterFor(text: string): string {
  const firstLine = text.split("\n").find((line) => line.trim()) ?? "";
  if (firstLine.includes(",")) return ",";
  if (firstLine.includes("\t")) return "\t";
  if (firstLine.includes(";")) return ";";
  return ",";
}

/** True for CSV this importer recognises without being told: a known header, or a Letterboxd export. */
function looksLikeCsv(text: string): boolean {
  const firstLine = (text.split("\n").find((line) => line.trim()) ?? "").trim();
  if (firstLine.toLowerCase().startsWith("letterboxd")) return true;
  const delimiter = delimiterFor(text);
  const header = parseCsv(firstLine, delimiter)[0] ?? [];
  return header.length >= 2 && columnIndex(header, CONTENT_COLUMNS) !== -1;
}

function parseCsvList(text: string, delimiter = delimiterFor(text)): ImportedList {
  const rows = parseCsv(text, delimiter).filter((row) => row.some((cell) => cell.trim()));
  // Use the last header row: Letterboxd exports have two.
  let headerIndex = -1;
  for (let i = 0; i < rows.length; i++) {
    if (columnIndex(rows[i], CONTENT_COLUMNS) !== -1) headerIndex = i;
  }

  let title: string | null = null;
  let description: string | null = null;
  if (headerIndex > 0) {
    for (let i = 0; i < headerIndex - 1; i++) {
      const name = columnIndex(rows[i], ["name", "title"]);
      if (name === -1) continue;
      title = rows[i + 1][name]?.trim() || null;
      const about = columnIndex(rows[i], ["description"]);
      description = about === -1 ? null : rows[i + 1][about]?.trim() || null;
      break;
    }
  }

  const header = headerIndex === -1 ? [] : rows[headerIndex];
  const body = headerIndex === -1 ? rows : rows.slice(headerIndex + 1);
  const content = headerIndex === -1 ? 0 : columnIndex(header, CONTENT_COLUMNS);
  const year = columnIndex(header, ["year"]);
  const tier = columnIndex(header, ["tier"]);
  const done = columnIndex(header, ["done", "checked", "completed", "watched", "read", "status"]);
  const link = columnIndex(header, ["url", "link", "letterboxd uri", "uri"]);
  const image = columnIndex(header, ["image_url", "image", "picture"]);
  const cell = (row: string[], index: number) => index === -1 ? "" : (row[index] ?? "").trim();

  const items = body
    .map((row) => {
      const name = cell(row, content);
      const when = cell(row, year);
      return item(when && name ? `${name} (${when})` : name, {
        tier: tierFrom(cell(row, tier)),
        checked: truthy(cell(row, done)),
        link: cell(row, link) || null,
        imageUrl: cell(row, image) || null,
      });
    })
    .filter((entry) => entry.content);
  return {
    format: "csv",
    title,
    description,
    tags: [],
    suggestedType: suggestType(items, done !== -1),
    items,
  };
}

function parseJsonList(text: string): ImportedList {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw importError("bad_json");
  }
  const record = (value: unknown) => (value && typeof value === "object" ? value as Record<string, unknown> : {});
  const text_ = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const root = record(data);
  const entries = Array.isArray(data) ? data : Array.isArray(root.items) ? root.items : null;
  if (!entries) throw importError("json_shape");

  const items = entries
    .map((entry: unknown) => {
      if (typeof entry === "string") return item(entry.trim());
      const fields = record(entry);
      const done = fields.done ?? fields.checked ?? fields.completed;
      return item(text_(fields.content) || text_(fields.title) || text_(fields.name) || text_(fields.text), {
        tier: typeof fields.tier === "string" ? tierFrom(fields.tier) : null,
        checked: done === true || (typeof done === "string" && truthy(done)),
        link: text_(fields.url) || text_(fields.link) || null,
        imageUrl: text_(fields.image_url) || text_(fields.image) || null,
      });
    })
    .filter((entry: ImportedItem) => entry.content);
  const statedType = LIST_TYPES.find((type) => type === root.list_type);
  return {
    format: "json",
    title: text_(root.title) || null,
    description: text_(root.description) || null,
    tags: Array.isArray(root.tags) ? root.tags.filter((tag): tag is string => typeof tag === "string") : [],
    suggestedType: statedType ?? suggestType(items, false),
    items,
  };
}

/** Max import size, as a bound on parse work. */
export const MAX_IMPORT_CHARS = 1_000_000;

/** Reads a list out of `raw`. `hint` is the file extension, if any; otherwise the format is sniffed. */
export function parseImport(raw: string, hint = ""): ImportedList {
  const text = raw.replaceAll("﻿", "").replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  if (!text.trim()) throw importError("empty");
  if (text.length > MAX_IMPORT_CHARS) throw importError("too_big");
  const extension = hint.trim().toLowerCase();
  const start = text.trim();

  let list: ImportedList;
  if (extension === "json" || (!extension.match(/^(csv|tsv|md|markdown)$/) && (start.startsWith("{") || start.startsWith("[")))) {
    list = parseJsonList(text);
  } else if (extension === "tsv") {
    list = parseCsvList(text, "\t");
  } else if (extension === "csv" || (extension !== "md" && extension !== "markdown" && looksLikeCsv(text))) {
    list = parseCsvList(text);
  } else {
    list = parseMarkdown(text);
  }
  if (list.items.length === 0) throw importError("no_items");
  return list;
}
