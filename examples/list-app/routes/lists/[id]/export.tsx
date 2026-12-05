// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Downloads a list as Markdown, JSON or CSV. Anyone who can see the list can export it.

import type { Context } from "@list-app/context.ts";
import { badRequest, notFound } from "persei";
import { getListTags, getVisibleList, listItems } from "../../../db.ts";
import { currentUser, getDb } from "../../../helpers.ts";
import { publicPageUrl } from "../../../layout.tsx";
import {
  EXPORT_TYPES,
  type ExportFormat,
  exportFileName,
  exportList,
} from "../../../list-format.ts";

export const handler = {
  GET(ctx: Context) {
    const db = getDb(ctx);
    const id = Number(ctx.params.id);
    const list = getVisibleList(db, id, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");

    const format = (ctx.query.get("format") ?? "md") as ExportFormat;
    if (!(format in EXPORT_TYPES)) throw badRequest("format must be md, json or csv");

    const origin = publicPageUrl(ctx).origin;
    const body = exportList(
      {
        title: list.title,
        description: list.description,
        list_type: list.list_type,
        tags: getListTags(db, id),
        url: `${origin}/lists/${id}`,
        items: listItems(db, id),
        origin,
      },
      format,
    );
    const fileName = `${exportFileName(list.title, `list-${id}`)}.${format}`;
    return new Response(body, {
      headers: {
        "content-type": EXPORT_TYPES[format],
        "content-disposition": `attachment; filename="${fileName}"`,
        // Private lists stay private
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  },
};
