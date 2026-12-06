// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { notFound } from "persei";
import {
  countCommentLikes,
  getComment,
  getVisibleList,
  hasLikedComment,
  likeComment,
  notify,
  unlikeComment,
  unnotify,
} from "../../../../db.ts";
import { currentUser, getDb, requireUser } from "../../../../helpers.ts";

function existingComment(ctx: Context) {
  const db = getDb(ctx);
  const commentId = Number(ctx.params.id);
  const comment = getComment(db, commentId);
  if (!comment) throw notFound("Comment not found");
  // Same private-list check as ../[id].tsx
  if (!getVisibleList(db, comment.list_id, currentUser(ctx)?.id)) {
    throw notFound("Comment not found");
  }
  return { db, commentId, comment };
}

export const handler = {
  POST(ctx: Context) {
    const { db, commentId, comment } = existingComment(ctx);
    const user = requireUser(ctx);
    likeComment(db, commentId, user.id);
    notify(db, comment.user_id, user.id, "comment_like", {
      listId: comment.list_id,
      commentId,
    });
    return ctx.json({ liked: true, count: countCommentLikes(db, commentId) });
  },

  DELETE(ctx: Context) {
    const { db, commentId, comment } = existingComment(ctx);
    const user = requireUser(ctx);
    unlikeComment(db, commentId, user.id);
    unnotify(db, comment.user_id, user.id, "comment_like", {
      listId: comment.list_id,
      commentId,
    });
    return ctx.json({ liked: false, count: countCommentLikes(db, commentId) });
  },

  GET(ctx: Context) {
    const { db, commentId } = existingComment(ctx);
    const user = requireUser(ctx);
    return ctx.json({
      liked: hasLikedComment(db, commentId, user.id),
      count: countCommentLikes(db, commentId),
    });
  },
};
