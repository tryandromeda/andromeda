// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { badRequest, notFound } from "persei";
import {
  findProfileByUsername,
  follow,
  notify,
  unfollow,
  unnotify,
} from "../../../db.ts";
import { getDb, requireUser } from "../../../helpers.ts";

// Plain form POST + redirect
export const handler = {
  async POST(ctx: Context) {
    const db = getDb(ctx);
    const username = String(ctx.params.username ?? "");
    const target = findProfileByUsername(db, username);
    if (!target) throw notFound("User not found");

    const user = requireUser(ctx);
    if (user.id === target.id) throw badRequest("You can't follow yourself");

    const form = await ctx.req.formData();
    const action = String(form.get("action") ?? "");
    if (action === "follow") {
      follow(db, user.id, target.id);
      notify(db, target.id, user.id, "follow");
    } else if (action === "unfollow") {
      unfollow(db, user.id, target.id);
      // Retract the unread notification so follow/unfollow can't spam
      unnotify(db, target.id, user.id, "follow");
    } else throw badRequest("action must be 'follow' or 'unfollow'");

    return ctx.redirect(`/u/${encodeURIComponent(target.username)}`);
  },
};
