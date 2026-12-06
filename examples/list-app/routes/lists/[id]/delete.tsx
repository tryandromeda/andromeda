// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { forbidden, notFound } from "persei";
import { deleteList, deleteUnusedImages, getVisibleList } from "../../../db.ts";
import { currentUser, getDb, requireUser } from "../../../helpers.ts";

// Plain form POST + redirect
export const handler = {
  POST(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");

    const user = requireUser(ctx);
    if (user.id !== list.owner_id) {
      throw forbidden("Only the owner can delete this list");
    }

    deleteList(db, listId);
    // Also deletes images no other list still uses
    deleteUnusedImages(db);
    return ctx.redirect("/lists");
  },
};
