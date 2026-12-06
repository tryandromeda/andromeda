// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { badRequest, notFound } from "persei";
import {
  countItemLikes,
  getItem,
  getVisibleList,
  hasLikedItem,
  likeItem,
  unlikeItem,
} from "../../../../../../db.ts";
import { currentUser, getDb, requireUser } from "../../../../../../helpers.ts";

function rankedItem(ctx: Context) {
  const db = getDb(ctx);
  const listId = Number(ctx.params.id);
  const itemId = Number(ctx.params.itemId);
  const list = getVisibleList(db, listId, currentUser(ctx)?.id);
  if (!list) throw notFound("List not found");
  if (list.list_type !== "community_ranked") {
    throw badRequest("Item likes are only available on community-ranked lists");
  }
  const item = getItem(db, itemId);
  if (!item || item.list_id !== listId) throw notFound("Item not found");
  return { db, itemId };
}

export const handler = {
  POST(ctx: Context) {
    const { db, itemId } = rankedItem(ctx);
    const user = requireUser(ctx);
    likeItem(db, itemId, user.id);
    return ctx.json({ liked: true, count: countItemLikes(db, itemId) });
  },

  DELETE(ctx: Context) {
    const { db, itemId } = rankedItem(ctx);
    const user = requireUser(ctx);
    unlikeItem(db, itemId, user.id);
    return ctx.json({ liked: false, count: countItemLikes(db, itemId) });
  },

  GET(ctx: Context) {
    const { db, itemId } = rankedItem(ctx);
    const user = requireUser(ctx);
    return ctx.json({
      liked: hasLikedItem(db, itemId, user.id),
      count: countItemLikes(db, itemId),
    });
  },
};
