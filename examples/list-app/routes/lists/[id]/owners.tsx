// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Adding and removing a list's co-owners. Only the creator manages owners; a co-owner can only leave.

import type { Context } from "@list-app/context.ts";
import { badRequest, forbidden, notFound } from "persei";
import {
  addListOwner,
  getVisibleList,
  listRole,
  notify,
  removeListOwner,
} from "../../../db.ts";
import { currentUser, getDb, requireUser } from "../../../helpers.ts";

export const handler = {
  async POST(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");

    const user = requireUser(ctx);
    const role = listRole(db, list, user.id);
    const form = await ctx.req.formData();
    const action = String(form.get("action") ?? "");
    const back = `/lists/${listId}`;

    if (action === "add") {
      if (role !== "creator") {
        throw forbidden("Only the list's creator can add owners");
      }
      const result = addListOwner(db, list, String(form.get("username") ?? ""), user.id);
      if (!result.ok) {
        // Shown beside the form instead of an error page
        return ctx.redirect(
          `${back}?owner_error=${encodeURIComponent(result.error)}#owners`,
        );
      }
      notify(db, result.user.id, user.id, "owner_added", { listId });
      return ctx.redirect(`${back}#owners`);
    }

    if (action === "remove") {
      const targetId = Number(form.get("user_id"));
      if (!Number.isInteger(targetId)) throw badRequest("user_id is required");
      const leaving = targetId === user.id;
      if (role !== "creator" && !(role === "owner" && leaving)) {
        throw forbidden("Only the list's creator can remove other owners");
      }
      if (targetId === list.owner_id) {
        throw badRequest("The creator can't be removed from their own list");
      }
      removeListOwner(db, listId, targetId);
      // Leaving a private list means losing access to it
      return ctx.redirect(leaving ? "/lists" : `${back}#owners`);
    }

    throw badRequest("action must be 'add' or 'remove'");
  },
};
