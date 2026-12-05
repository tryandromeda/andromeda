// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { badRequest, forbidden, notFound } from "persei";
import {
  canEditList,
  deleteItem,
  deleteUnusedImages,
  getVisibleList,
  isTierKey,
  type TierKey,
  updateItem,
} from "../../../../../db.ts";
import { currentUser, getDb, requireUser } from "../../../../../helpers.ts";
import { renderItemPreviewHtml } from "../../../../../render-item.ts";

export const handler = {
  async PUT(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    const itemId = Number(ctx.params.itemId);
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");

    const user = requireUser(ctx);
    if (!canEditList(db, list, user.id)) {
      throw forbidden("Only the list's owners can edit items");
    }

    const body = await ctx.req.json().catch(() => null) as {
      content?: string;
      position?: number;
      tier?: unknown;
      checked?: unknown;
    } | null;
    if (
      !body ||
      (body.content === undefined && body.position === undefined &&
        body.tier === undefined && body.checked === undefined)
    ) {
      throw badRequest("content, position, tier and/or checked is required");
    }
    if (body.position !== undefined && !Number.isFinite(body.position)) {
      throw badRequest("position must be a number");
    }

    // Tier lists only. null moves the item back to the toolbox
    let tier: TierKey | null | undefined = undefined;
    if (body.tier !== undefined) {
      if (list.list_type !== "tier_list") {
        throw badRequest("Only tier lists have tiers");
      }
      if (body.tier !== null && !isTierKey(body.tier)) {
        throw badRequest("tier must be one of S, A, B, C, D, F, or null");
      }
      tier = body.tier as TierKey | null;
    }
    // Checklists only
    if (body.checked !== undefined) {
      if (list.list_type !== "checklist") {
        throw badRequest("Only checklists have items to tick off");
      }
      if (typeof body.checked !== "boolean") {
        throw badRequest("checked must be true or false");
      }
    }
    if (list.list_type === "tier_list" && body.content !== undefined) {
      const title = body.content.trim();
      if (!title || Array.from(title).length > 80) {
        throw badRequest("Titles must be 1–80 characters");
      }
      body.content = title;
    }
    if (list.list_type === "community_ranked" && body.position !== undefined) {
      throw badRequest("Community-ranked lists are ordered by item likes");
    }

    const item = updateItem(db, listId, itemId, {
      content: body.content,
      position: body.position,
      tier,
      checked: body.checked as boolean | undefined,
    });
    if (!item) throw notFound("Item not found");

    // No preview for tier lists, and a tick doesn't change the text
    if (
      list.list_type === "tier_list" ||
      (body.content === undefined && body.position === undefined)
    ) {
      return ctx.json(item);
    }

    const html = await renderItemPreviewHtml(db, list.list_type, item.content);
    return ctx.json({ ...item, previewHtml: html });
  },

  DELETE(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    const itemId = Number(ctx.params.itemId);
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");

    const user = requireUser(ctx);
    if (!canEditList(db, list, user.id)) {
      throw forbidden("Only the list's owners can delete items");
    }

    if (!deleteItem(db, listId, itemId)) throw notFound("Item not found");
    // Also delete its image unless another item still uses it
    deleteUnusedImages(db);
    return ctx.noContent();
  },
};
