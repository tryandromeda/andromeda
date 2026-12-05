// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Renders one item's preview HTML for ListEditor when a cell leaves edit mode

import type { Context } from "@list-app/context.ts";
import { badRequest, notFound } from "persei";
import { getVisibleList } from "../../../db.ts";
import { currentUser, getDb, requireUser } from "../../../helpers.ts";
import { renderItemPreviewHtml } from "../../../render-item.ts";

export const handler = {
  async POST(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");

    requireUser(ctx); // any logged-in user may preview; saving is checked in the items routes
    const body = await ctx.req.json().catch(() => null) as
      | { content?: string; }
      | null;
    if (typeof body?.content !== "string") {
      throw badRequest("content is required");
    }

    const html = await renderItemPreviewHtml(db, list.list_type, body.content);
    return ctx.json({ html });
  },
};
