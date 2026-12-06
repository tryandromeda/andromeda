// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { forbidden, notFound } from "persei";
import {
  canEditList,
  getVisibleList,
  parseTags,
  setListTags,
} from "../../../db.ts";
import { currentUser, getDb, requireUser } from "../../../helpers.ts";

// Plain form POST + redirect
export const handler = {
  async POST(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    // Visibility first, so a private list gets 404 rather than 403
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");

    const user = requireUser(ctx);
    if (!canEditList(db, list, user.id)) {
      throw forbidden("Only the list's owners can change its tags");
    }

    const form = await ctx.req.formData();
    // An empty field clears the tags
    setListTags(db, listId, parseTags(String(form.get("tags") ?? "")));
    return ctx.redirect(`/lists/${listId}`);
  },
};
