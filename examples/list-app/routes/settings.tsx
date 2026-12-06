// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Edit your own profile with a plain form POST

import type { Context } from "@list-app/context.ts";
import { Icon } from "@list-app/icons.ts";
import { findUserById, updateProfile } from "../db.ts";
import { currentUser, getDb, unreadCount } from "../helpers.ts";
import { avatarHtml } from "../avatar.ts";
import { Page, page, publicPageUrl } from "../layout.tsx";

// Bounds what a single row can cost
const MAX_DISPLAY_NAME = 60;
const MAX_BIO = 280;
const MAX_URL = 200;
const MAX_GITHUB = 39; // GitHub's own username limit

/** Trims and hard-caps, so oversized input is clipped rather than rejected. */
function clip(value: FormDataEntryValue | null, max: number): string {
  const text = String(value ?? "").trim();
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max).join("");
}

export const handler = {
  GET(ctx: Context) {
    const user = currentUser(ctx);
    if (!user) return ctx.redirect("/login");

    return page(
      ctx,
      <Page
        title="Profile settings"
        user={user}
        url={publicPageUrl(ctx)}
        unread={unreadCount(ctx)}
        meta={{ noIndex: true }}
      >
        <h1>Profile settings</h1>
        <div className="settings-preview">
          <div
            className="profile-avatar"
            dangerouslySetInnerHTML={{
              __html: avatarHtml(user.username, 64),
            }}
          >
          </div>
          <p className="settings-preview-note">
            Your avatar is generated from your username, so it's always the
            same wherever you appear — nothing to upload.
          </p>
        </div>
        <form method="POST" action="/settings" className="form">
          <label>
            Display name
            <input
              type="text"
              name="display_name"
              maxlength={MAX_DISPLAY_NAME}
              value={user.display_name || undefined}
              placeholder={user.username}
            />
          </label>
          <label>
            Bio
            <textarea name="bio" rows={3} maxlength={MAX_BIO}>
              {user.bio}
            </textarea>
          </label>
          <label>
            Website
            <input
              type="text"
              name="website"
              maxlength={MAX_URL}
              value={user.website || undefined}
              placeholder="example.com"
            />
          </label>
          <label>
            GitHub username
            <input
              type="text"
              name="github"
              maxlength={MAX_GITHUB}
              value={user.github || undefined}
              placeholder="octocat"
            />
          </label>
          <button type="submit" className="btn-primary">Save profile</button>
        </form>
        <p className="settings-view-link">
          <a href={`/u/${encodeURIComponent(user.username)}`}>
            <Icon name="arrow-square-out" /> View your public profile
          </a>
        </p>
      </Page>,
    );
  },

  async POST(ctx: Context) {
    const user = currentUser(ctx);
    if (!user) return ctx.redirect("/login");

    const db = getDb(ctx);
    const form = await ctx.req.formData();
    updateProfile(db, user.id, {
      display_name: clip(form.get("display_name"), MAX_DISPLAY_NAME),
      bio: clip(form.get("bio"), MAX_BIO),
      website: clip(form.get("website"), MAX_URL),
      github: clip(form.get("github"), MAX_GITHUB),
    });

    // Re-read rather than use the cached session user
    const updated = findUserById(db, user.id);
    return ctx.redirect(`/u/${encodeURIComponent(updated?.username ?? "")}`);
  },
};
