// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { hashPassword, needsRehash, verifyPassword } from "../auth.ts";
import { findUserByUsername, setPasswordHash } from "../db.ts";
import { currentUser, getDb } from "../helpers.ts";
import { Page, page, publicPageUrl } from "../layout.tsx";

function LoginForm({ url, error }: { url: URL; error?: string; }) {
  return (
    <Page title="Log in" user={null} url={url} meta={{ noIndex: true }}>
      <h1>Log in</h1>
      {error ? <p className="error">{error}</p> : null}
      <form method="POST" action="/login" className="form">
        <label>
          Username
          <input type="text" name="username" required autofocus />
        </label>
        <label>
          Password
          <input type="password" name="password" required />
        </label>
        <button type="submit">Log in</button>
      </form>
      <p>
        No account? <a href="/signup">Sign up</a>
      </p>
    </Page>
  );
}

export const handler = {
  GET(ctx: Context) {
    if (currentUser(ctx)) return ctx.redirect("/");
    const error = ctx.query.get("error");
    return page(
      ctx,
      <LoginForm url={publicPageUrl(ctx)} error={error ?? undefined} />,
    );
  },

  async POST(ctx: Context) {
    const db = getDb(ctx);
    const form = await ctx.req.formData();
    const username = String(form.get("username") ?? "").trim();
    const password = String(form.get("password") ?? "");

    const user = findUserByUsername(db, username);
    const valid = user ?
      await verifyPassword(password, user.salt, user.password_hash) :
      false;
    if (!user || !valid) {
      return page(
        ctx,
        <LoginForm
          url={publicPageUrl(ctx)}
          error="Invalid username or password."
        />,
      );
    }

    // Upgrade an old hash while we have the password. A failed re-hash doesn't fail the login
    if (needsRehash(user.password_hash)) {
      try {
        const upgraded = await hashPassword(password);
        setPasswordHash(db, user.id, upgraded.hash, upgraded.salt);
      } catch {
        // Next login tries again
      }
    }

    const session = ctx.state.session;
    await session.regenerate();
    session.set("userId", user.id);
    return ctx.redirect("/");
  },
};
