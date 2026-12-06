// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { notFound } from "persei";
import {
  countLikes,
  getVisibleList,
  hasLiked,
  like,
  notify,
  unlike,
  unnotify,
} from "../../../db.ts";
import { currentUser, getDb, requireUser } from "../../../helpers.ts";

export const handler = {
  POST(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");
    const user = requireUser(ctx);
    like(db, listId, user.id);
    notify(db, list.owner_id, user.id, "list_like", { listId });
    return ctx.json({ liked: true, count: countLikes(db, listId) });
  },

  DELETE(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");
    const user = requireUser(ctx);
    unlike(db, listId, user.id);
    unnotify(db, list.owner_id, user.id, "list_like", { listId });
    return ctx.json({ liked: false, count: countLikes(db, listId) });
  },

  GET(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    if (!getVisibleList(db, listId, currentUser(ctx)?.id)) throw notFound("List not found");
    const user = requireUser(ctx);
    return ctx.json({
      liked: hasLiked(db, listId, user.id),
      count: countLikes(db, listId),
    });
  },
};
