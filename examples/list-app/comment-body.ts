// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.


import { renderMarkdown } from "persei/markdown.ts";
import { linkifyMentions } from "./mentions.ts";

/** Display HTML for a comment body. Safe for `dangerouslySetInnerHTML`. */
export function renderCommentBodyHtml(body: string): string {
  return renderMarkdown(linkifyMentions(body));
}
