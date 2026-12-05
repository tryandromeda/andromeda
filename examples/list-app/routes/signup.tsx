// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { hashPassword } from "../auth.ts";
import { createUser, isUsernameTaken } from "../db.ts";
import { currentUser, getDb } from "../helpers.ts";
import { Page, page, publicPageUrl } from "../layout.tsx";

function SignupForm({ url, error }: { url: URL; error?: string; }) {
  return (
    <Page title="Sign up" user={null} url={url} meta={{ noIndex: true }}>
      <h1>Sign up</h1>
      {error ? <p className="error">{error}</p> : null}
      <form method="POST" action="/signup" className="form">
        <label>
          Username
          <input
            type="text"
            name="username"
            required
            minlength="3"
            pattern="[A-Za-z0-9_\-]{3,}"
            title="Letters, numbers, - and _ only"
            autocomplete="username"
            autofocus
          />
          <span className="field-hint">Letters, numbers, - and _</span>
        </label>
        <label>
          Password
          <input type="password" name="password" required minlength="6" />
        </label>
        <button type="submit">Sign up</button>
      </form>
      <p>
        Already have an account? <a href="/login">Log in</a>
      </p>
    </Page>
  );
}

export const handler = {
  GET(ctx: Context) {
    if (currentUser(ctx)) return ctx.redirect("/");
    return page(ctx, <SignupForm url={publicPageUrl(ctx)} />);
  },

  async POST(ctx: Context) {
    const db = getDb(ctx);
    const form = await ctx.req.formData();
    const username = String(form.get("username") ?? "").trim();
    const password = String(form.get("password") ?? "");

    if (username.length < 3 || password.length < 6) {
      return page(
        ctx,
        <SignupForm
          url={publicPageUrl(ctx)}
          error="Username must be 3+ chars, password 6+ chars."
        />,
      );
    }
    // Same characters an @mention can contain, so every new name is addressable
    if (!/^[A-Za-z0-9_-]+$/.test(username)) {
      return page(
        ctx,
        <SignupForm
          url={publicPageUrl(ctx)}
          error="Usernames can only use letters, numbers, - and _."
        />,
      );
    }
    // Case-insensitive, so "James" can't sit beside "james"
    if (isUsernameTaken(db, username)) {
      return page(
        ctx,
        <SignupForm url={publicPageUrl(ctx)} error="That username is taken." />,
      );
    }

    const { salt, hash } = await hashPassword(password);
    // Two signups can race past the check while hashing; the UNIQUE constraint is the real guard
    let user;
    try {
      user = createUser(db, username, hash, salt);
    } catch (error) {
      if (!String((error as Error).message).includes("UNIQUE")) throw error;
      return page(
        ctx,
        <SignupForm url={publicPageUrl(ctx)} error="That username is taken." />,
      );
    }
    const session = ctx.state.session;
    await session.regenerate();
    session.set("userId", user.id);
    return ctx.redirect("/");
  },
};
