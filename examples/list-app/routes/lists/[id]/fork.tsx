// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { badRequest, notFound } from "persei";
import {
  canEditList,
  findUserForkOf,
  forkList,
  getVisibleList,
  notify,
} from "../../../db.ts";
import { currentUser, getDb, requireUser } from "../../../helpers.ts";

// Plain form POST + redirect
export const handler = {
  POST(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");

    const user = requireUser(ctx);
    // Co-owners included, they can edit directly
    if (canEditList(db, list, user.id)) {
      throw badRequest("You already own this list");
    }

    const existing = findUserForkOf(db, listId, user.id);
    if (existing) return ctx.redirect(`/lists/${existing.id}`);

    const fork = forkList(db, listId, user.id);
    // Link to the original, since the fork may be private
    notify(db, list.owner_id, user.id, "fork", { listId });
    return ctx.redirect(`/lists/${fork.id}`);
  },
};
