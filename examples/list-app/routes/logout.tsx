// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";

export const handler = {
  async POST(ctx: Context) {
    const session = ctx.state.session;
    await session.destroy();
    return ctx.redirect("/login");
  },
};
