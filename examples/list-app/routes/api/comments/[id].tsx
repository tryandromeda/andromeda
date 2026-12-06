// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { badRequest, forbidden, notFound } from "persei";
import {
  deleteComment,
  getComment,
  getVisibleList,
  updateComment,
} from "../../../db.ts";
import { renderCommentBodyHtml } from "../../../comment-body.ts";
import { currentUser, getDb, requireUser } from "../../../helpers.ts";

function ownedComment(ctx: Context) {
  const db = getDb(ctx);
  const commentId = Number(ctx.params.id);
  const comment = getComment(db, commentId);
  if (!comment) throw notFound("Comment not found");
  // Re-check the parent list's visibility so a comment id can't reach a private list
  if (!getVisibleList(db, comment.list_id, currentUser(ctx)?.id)) {
    throw notFound("Comment not found");
  }
  const user = requireUser(ctx);
  if (comment.user_id !== user.id) {
    throw forbidden("Only the comment's author can do that");
  }
  return { db, comment };
}

export const handler = {
  async PUT(ctx: Context) {
    const { db, comment } = ownedComment(ctx);
    const body = await ctx.req.json().catch(() => null) as
      | { body?: string }
      | null;
    const text = body?.body?.trim();
    if (!text) throw badRequest("Comment body is required");
    updateComment(db, comment.id, text);
    return ctx.json({ ...comment, body: text, body_html: renderCommentBodyHtml(text) });
  },

  DELETE(ctx: Context) {
    const { db, comment } = ownedComment(ctx);
    deleteComment(db, comment.id);
    return ctx.noContent();
  },
};
