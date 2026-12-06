// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Per-request accessors for state set by the middleware in server.tsx.
// Shared state lives on `ctx.state` because Andromeda's dynamic-import cache doesn't reliably dedupe singletons across route modules.

import type { Context } from "@list-app/context.ts";
import { forbidden } from "persei";
import type { User } from "./db.ts";
import type { IslandsMap } from "./context.ts";
export type { IslandsMap } from "./context.ts";

export function getDb(ctx: Context): DatabaseSync {
  return ctx.state.db;
}

export function getIslands(ctx: Context): IslandsMap {
  return ctx.state.islands;
}

export function currentUser(ctx: Context): User | null {
  return ctx.state.user;
}

/** Unread notification count for the signed-in user, 0 when logged out. Computed once per request in server.tsx. */
export function unreadCount(ctx: Context): number {
  return ctx.state.unreadCount;
}

/** For JSON/API routes: throws a 403 if not logged in. */
export function requireUser(ctx: Context): User {
  const user = currentUser(ctx);
  if (!user) throw forbidden("Not logged in");
  return user;
}
