// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Creates a new list from an imported file or pasted text, with the same limits as adding by hand.
// The file arrives as text in a plain form field (public/import.js reads it in the browser).

import type { Context } from "@list-app/context.ts";
import {
  createItem,
  createList,
  getImage,
  type ListType,
  MAX_TIER_ITEMS,
  parseTags,
  setListTags,
} from "../../db.ts";
import { currentUser, getDb } from "../../helpers.ts";
import { type ImportedItem, isImportError, parseImport } from "../../list-format.ts";

/** Most items one import creates, except on tier lists (smaller cap). */
const MAX_IMPORTED_ITEMS = 500;
/** Longest single item kept; longer ones are cut. */
const MAX_ITEM_CHARS = 4000;
const MAX_TIER_TITLE_CHARS = 80;

const LIST_TYPES: ListType[] = [
  "generic",
  "github_repos",
  "community_ranked",
  "packages",
  "tier_list",
  "checklist",
];

function cut(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join("").trim() : text;
}

/** Maps a picture link back to an image this site stores. External images are dropped, never fetched. */
function knownImageId(db: ReturnType<typeof getDb>, url: string | null): string | null {
  if (!url) return null;
  const parts = url.split("/images/");
  if (parts.length < 2) return null;
  const id = parts[parts.length - 1].split("?")[0].split("#")[0];
  if (!/^[0-9a-f]{64}$/.test(id)) return null;
  return getImage(db, id) ? id : null;
}

/** What an imported entry becomes on a list of `listType`. */
function itemContent(entry: ImportedItem, listType: ListType): string {
  if (listType === "tier_list") return cut(entry.content.split("\n")[0].trim(), MAX_TIER_TITLE_CHARS);
  // A separate link column makes the entry a link, unless the type wants bare identifiers
  const linkable = listType === "generic" || listType === "checklist" || listType === "community_ranked";
  const content = linkable && entry.link && /^https?:\/\//.test(entry.link) && !entry.content.includes("](") ?
    `[${entry.content.replaceAll("[", "\\[").replaceAll("]", "\\]")}](${entry.link})` :
    entry.content;
  return cut(content, MAX_ITEM_CHARS);
}

export const handler = {
  async POST(ctx: Context) {
    const user = currentUser(ctx);
    if (!user) return ctx.redirect("/login");
    const db = getDb(ctx);

    const form = await ctx.req.formData();
    const text = String(form.get("import_text") ?? "");
    const hint = String(form.get("import_hint") ?? "");
    const fileName = String(form.get("import_filename") ?? "").trim();
    const fail = (code: string) => ctx.redirect(`/lists?import_error=${code}#import`);

    let parsed;
    try {
      parsed = parseImport(text, hint);
    } catch (error) {
      if (isImportError(error)) return fail(error.code);
      throw error;
    }

    const requestedType = String(form.get("list_type") ?? "auto");
    const listType: ListType = (LIST_TYPES as string[]).includes(requestedType) ?
      requestedType as ListType :
      parsed.suggestedType;

    const title = cut(
      String(form.get("title") ?? "").trim() || parsed.title?.trim() ||
        fileName.split(".").slice(0, -1).join(".").trim() || fileName || "Imported list",
      200,
    );
    const limit = listType === "tier_list" ? MAX_TIER_ITEMS : MAX_IMPORTED_ITEMS;
    const items = parsed.items.slice(0, limit);
    const dropped = parsed.items.length - items.length;

    db.exec("BEGIN");
    let listId: number;
    try {
      const list = createList(
        db,
        user.id,
        title,
        cut(parsed.description ?? "", 2000),
        listType,
        form.get("private") ? "private" : "public",
      );
      listId = list.id;
      items.forEach((entry, position) => {
        const content = itemContent(entry, listType);
        if (!content) return;
        createItem(db, list.id, content, position, {
          imageId: listType === "tier_list" ? knownImageId(db, entry.imageUrl) : null,
          tier: listType === "tier_list" ? entry.tier : null,
          checked: listType === "checklist" && entry.checked,
        });
      });
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    // After the commit, since SQLite doesn't nest transactions
    const tags = parseTags(parsed.tags.join(","));
    if (tags.length > 0) setListTags(db, listId, tags);

    return ctx.redirect(
      `/lists/${listId}?imported=${items.length}${dropped > 0 ? `&dropped=${dropped}` : ""}`,
    );
  },
};
