// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Serves an uploaded tier-list image by its SHA-256, so it's cached forever.
// No visibility check: one image can back several lists, and the hash is unguessable.

import type { Context } from "@list-app/context.ts";
import { notFound } from "persei";
import { getImage } from "../../db.ts";
import { getDb } from "../../helpers.ts";
import { base64ToBytes } from "../../images.ts";

export const handler = {
  GET(ctx: Context) {
    const id = String(ctx.params.id ?? "");
    if (!/^[0-9a-f]{64}$/.test(id)) throw notFound("Image not found");
    const image = getImage(getDb(ctx), id);
    if (!image) throw notFound("Image not found");

    return new Response(base64ToBytes(image.data), {
      headers: {
        "content-type": image.mime,
        "content-length": String(image.byte_size),
        "cache-control": "public, max-age=31536000, immutable",
        // Defense in depth so a browser never treats an upload as a document
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      },
    });
  },
};
