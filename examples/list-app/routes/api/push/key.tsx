// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The VAPID public key browsers need before they can subscribe to pushes from this server.

import type { Context } from "@list-app/context.ts";
import { getDb } from "../../../helpers.ts";
import { base64UrlEncode, vapidKeys } from "../../../push.ts";

export const handler = {
  async GET(ctx: Context) {
    const keys = await vapidKeys(getDb(ctx));
    return ctx.json({ publicKey: base64UrlEncode(keys.publicKey) });
  },
};
