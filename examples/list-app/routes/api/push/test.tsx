// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Sends a test notification to every browser the signed-in user turned notifications on in.

import type { Context } from "@list-app/context.ts";
import { getDb, requireUser } from "../../../helpers.ts";
import { pushToUser } from "../../../push.ts";

export const handler = {
  async POST(ctx: Context) {
    const user = requireUser(ctx);
    const db = getDb(ctx);
    const unread = (db.prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL",
    ).get(user.id) as { n: number }).n;
    const results = await pushToUser(db, user.id, {
      title: "Notifications are on",
      body: "This is what a new follower, comment or like will look like.",
      url: "/notifications",
      tag: "test",
      unread,
    });
    return ctx.json({
      sent: results.filter((result) => result === "sent").length,
      failed: results.filter((result) => result !== "sent").length,
    });
  },
};
