// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** Username characters, matching what signup accepts plus the usual handle set. */
function isNameChar(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") ||
    (ch >= "0" && ch <= "9") || ch === "_" || ch === "-";
}

/** A `@` only opens a mention at a word boundary (so not in `foo@bar.com`). */
function isBoundary(ch: string | undefined): boolean {
  return ch === undefined || !isNameChar(ch);
}

export interface MentionSpan {
  /** Index into the code-point array where the `@` sits. */
  start: number;
  /** Index just past the last name character. */
  end: number;
  /** The name without the `@`. */
  name: string;
}

/** Every `@name` span in `text`, in order. Skips code spans and markdown escapes. */
export function findMentionSpans(text: string): MentionSpan[] {
  const chars = Array.from(text);
  const spans: MentionSpan[] = [];
  let i = 0;
  while (i < chars.length) {
    // A backtick run opens a code span; skip to the matching run.
    if (chars[i] === "`") {
      let fence = "";
      while (i < chars.length && chars[i] === "`") {
        fence += chars[i];
        i++;
      }
      while (i < chars.length) {
        if (chars[i] === "`" && chars.slice(i, i + fence.length).join("") === fence) {
          i += fence.length;
          break;
        }
        i++;
      }
      continue;
    }
    // `\@` keeps the next character literal.
    if (chars[i] === "\\" && chars[i + 1] !== undefined) {
      i += 2;
      continue;
    }
    if (chars[i] !== "@" || !isBoundary(chars[i - 1])) {
      i++;
      continue;
    }
    let end = i + 1;
    while (end < chars.length && isNameChar(chars[end])) end++;
    // A bare "@" with no name isn't a mention.
    if (end === i + 1) {
      i++;
      continue;
    }
    spans.push({ start: i, end, name: chars.slice(i + 1, end).join("") });
    i = end;
  }
  return spans;
}

/** Rewrites every mention into a markdown link for renderMarkdown. */
export function linkifyMentions(text: string): string {
  const chars = Array.from(text);
  const spans = findMentionSpans(text);
  if (spans.length === 0) return text;
  let out = "";
  let cursor = 0;
  for (const span of spans) {
    out += chars.slice(cursor, span.start).join("");
    out += `[@${span.name}](/u/${encodeURIComponent(span.name)})`;
    cursor = span.end;
  }
  return out + chars.slice(cursor).join("");
}

/** The distinct names mentioned in `text`, lowercased. */
export function findMentions(text: string): string[] {
  const seen = new Set<string>();
  for (const span of findMentionSpans(text)) {
    seen.add(span.name.toLowerCase());
  }
  return [...seen];
}

export type MentionPart =
  | { kind: "text"; value: string }
  | { kind: "mention"; name: string };

/** Splits `text` into literal runs and mention tokens, so a renderer can emit real elements. */
export function splitMentions(text: string): MentionPart[] {
  const chars = Array.from(text);
  const spans = findMentionSpans(text);
  if (spans.length === 0) return [{ kind: "text", value: text }];

  const parts: MentionPart[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) {
      parts.push({ kind: "text", value: chars.slice(cursor, span.start).join("") });
    }
    parts.push({ kind: "mention", name: span.name });
    cursor = span.end;
  }
  if (cursor < chars.length) {
    parts.push({ kind: "text", value: chars.slice(cursor).join("") });
  }
  return parts;
}
