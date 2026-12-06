// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { badRequest, notFound } from "persei";
import {
  addComment,
  findProfilesByUsernames,
  getComment,
  getVisibleList,
  listOwnerIds,
  notify,
} from "../../../db.ts";
import { avatarHtml } from "../../../avatar.ts";
import { renderCommentBodyHtml } from "../../../comment-body.ts";
import { currentUser, getDb, requireUser } from "../../../helpers.ts";
import { findMentions } from "../../../mentions.ts";

export const handler = {
  async POST(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");

    const user = requireUser(ctx);
    const body = await ctx.req.json().catch(() => null) as
      | { body?: string; parentId?: number | null; }
      | null;
    const text = body?.body?.trim();
    if (!text) throw badRequest("Comment body is required");

    // Replies must target a top-level comment on this list (one level deep)
    let parentId: number | null = null;
    if (body?.parentId != null) {
      const parent = getComment(db, Number(body.parentId));
      if (!parent || parent.list_id !== listId) {
        throw badRequest("Parent comment not found on this list");
      }
      if (parent.parent_id !== null) {
        throw badRequest("Replies can't be nested further");
      }
      parentId = parent.id;
    }

    const comment = addComment(db, listId, user.id, text, parentId);

    // At most one notification per person for this comment
    const notified = new Set<number>([user.id]);
    const tell = (userId: number, kind: "comment" | "reply" | "mention") => {
      if (notified.has(userId)) return;
      notified.add(userId);
      notify(db, userId, user.id, kind, { listId, commentId: comment.id });
    };

    // Notify every owner, not just the creator
    const owners = listOwnerIds(db, list);
    if (parentId === null) {
      for (const ownerId of owners) tell(ownerId, "comment");
    } else {
      // Reply notification first so it wins over "commented on"
      const parent = getComment(db, parentId)!;
      tell(parent.user_id, "reply");
      for (const ownerId of owners) tell(ownerId, "comment");
    }

    // Mentions last, and only for users who can see the list
    const mentioned = findMentions(text);
    if (mentioned.length > 0) {
      for (const profile of findProfilesByUsernames(db, mentioned)) {
        if (!getVisibleList(db, listId, profile.id)) continue;
        tell(profile.id, "mention");
      }
    }

    return ctx.status(201).json({
      ...comment,
      body_html: renderCommentBodyHtml(comment.body),
      avatar_html: avatarHtml(user.username, 32),
      username: user.username,
      like_count: 0,
      viewer_has_liked: 0,
    });
  },
};
