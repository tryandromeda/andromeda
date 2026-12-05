// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Turns desktop notifications on (POST) or off (DELETE) for the browser making the request.

import type { Context } from "@list-app/context.ts";
import { badRequest } from "persei";
import { getDb, requireUser } from "../../../helpers.ts";
import { publicPageUrl } from "../../../layout.tsx";
import { base64UrlDecode, deletePushSubscription, isPushServiceEndpoint, savePushSubscription } from "../../../push.ts";

function decodedLength(value: unknown): number {
  if (typeof value !== "string" || value.length > 200) return -1;
  try {
    return base64UrlDecode(value).length;
  } catch {
    return -1;
  }
}

export const handler = {
  async POST(ctx: Context) {
    const user = requireUser(ctx);
    const body = await ctx.req.json().catch(() => null) as
      | { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
      | null;
    const endpoint = body?.endpoint;
    if (typeof endpoint !== "string" || endpoint.length > 2000 || !isPushServiceEndpoint(endpoint)) {
      throw badRequest("endpoint must be a browser push service URL");
    }
    // An uncompressed P-256 point and a 16-byte secret, as PushSubscription.toJSON() gives them
    if (decodedLength(body?.keys?.p256dh) !== 65 || decodedLength(body?.keys?.auth) !== 16) {
      throw badRequest("keys.p256dh and keys.auth are required");
    }
    savePushSubscription(
      getDb(ctx),
      user.id,
      { endpoint, p256dh: body!.keys!.p256dh as string, auth: body!.keys!.auth as string },
      publicPageUrl(ctx).origin,
    );
    return ctx.status(201).json({ ok: true });
  },

  async DELETE(ctx: Context) {
    const user = requireUser(ctx);
    const body = await ctx.req.json().catch(() => null) as { endpoint?: unknown } | null;
    if (typeof body?.endpoint !== "string") throw badRequest("endpoint is required");
    deletePushSubscription(getDb(ctx), user.id, body.endpoint);
    return ctx.noContent();
  },
};
