// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { badRequest, forbidden, notFound } from "persei";
import {
  canEditList,
  countItems,
  createItem,
  getVisibleList,
  isTierKey,
  listItems,
  MAX_TIER_ITEMS,
  nextAppendPosition,
} from "../../../../db.ts";
import { storeImageDataUrl } from "../../../../images.ts";
import { currentUser, getDb, requireUser } from "../../../../helpers.ts";
import { renderItemPreviewHtml } from "../../../../render-item.ts";

export const handler = {
  GET(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    if (!getVisibleList(db, listId, currentUser(ctx)?.id)) throw notFound("List not found");
    return ctx.json(listItems(db, listId, currentUser(ctx)?.id));
  },

  async POST(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");

    const user = requireUser(ctx);
    if (!canEditList(db, list, user.id)) {
      throw forbidden("Only the list's owners can add items");
    }

    const body = await ctx.req.json().catch(() => null) as
      | { content?: string; image?: unknown; tier?: unknown }
      | null;
    const content = body?.content?.trim();
    if (!content) throw badRequest("content is required");

    // Tier-list item: title plus optional image, no markdown preview
    if (list.list_type === "tier_list") {
      if (Array.from(content).length > 80) {
        throw badRequest("Titles must be 80 characters or fewer");
      }
      if (countItems(db, listId) >= MAX_TIER_ITEMS) {
        throw badRequest(`A tier list can hold at most ${MAX_TIER_ITEMS} items`);
      }
      let imageId: string | null = null;
      if (body?.image !== undefined && body.image !== null) {
        const stored = await storeImageDataUrl(db, body.image, user.id);
        if (!stored.ok) throw badRequest(stored.error);
        imageId = stored.id;
      }
      // Set when pictures are dropped straight onto a tier
      if (body?.tier !== undefined && body.tier !== null && !isTierKey(body.tier)) {
        throw badRequest("tier must be one of S, A, B, C, D, F, or null");
      }
      const item = createItem(db, listId, content, nextAppendPosition(db, listId), {
        imageId,
        tier: isTierKey(body?.tier) ? body.tier : null,
      });
      return ctx.status(201).json(item);
    }

    const item = createItem(
      db,
      listId,
      content,
      nextAppendPosition(db, listId),
    );
    const html = await renderItemPreviewHtml(db, list.list_type, content);
    return ctx.status(201).json({ ...item, previewHtml: html });
  },
};
