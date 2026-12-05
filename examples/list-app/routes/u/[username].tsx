// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A user's public profile. Lists and counts are viewer-relative, so private lists stay hidden

import type { Context } from "@list-app/context.ts";
import { notFound } from "persei";
import { Icon } from "@list-app/icons.ts";
import {
  findProfileByUsername,
  getProfileStats,
  isFollowing,
  type ListSummary,
  listsByOwner,
  type ProfileStats,
  type PublicProfile,
} from "../../db.ts";
import { currentUser, getDb, unreadCount } from "../../helpers.ts";
import { avatarHtml } from "../../avatar.ts";
import { Page, page, Pagination, publicPageUrl } from "../../layout.tsx";

function joinedLabel(iso: string): string {
  const date = new Date(iso);
  const months = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  return `${months[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** Strips the scheme and trailing slash. Uses code points since Nova panics slicing past non-BMP characters. */
function prettyUrl(url: string): string {
  const chars = Array.from(url);
  const lower = url.toLowerCase();
  let start = 0;
  if (lower.startsWith("https://")) start = 8;
  else if (lower.startsWith("http://")) start = 7;
  let end = chars.length;
  if (end > start && chars[end - 1] === "/") end--;
  return chars.slice(start, end).join("");
}

/** Only http(s) links are rendered. */
function safeExternal(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://")) {
    return trimmed;
  }
  // Assume https for bare domains
  if (lower.includes(":")) return null;
  return `https://${trimmed}`;
}

/** A stat is a link when there's a page behind it, plain text otherwise. */
function Stat(
  { label, value, href }: { label: string; value: number; href?: string },
) {
  const inner = (
    <>
      <b>{value.toLocaleString()}</b>
      <span>{label}</span>
    </>
  );
  return href ?
    <a className="profile-stat profile-stat-link" href={href}>{inner}</a> :
    <div className="profile-stat">{inner}</div>;
}

function ProfileHeader(
  { profile, stats, isSelf, viewerFollows, viewerLoggedIn }: {
    profile: PublicProfile;
    stats: ProfileStats;
    isSelf: boolean;
    viewerFollows: boolean;
    viewerLoggedIn: boolean;
  },
) {
  const website = safeExternal(profile.website);
  const github = profile.github.trim();
  return (
    <header className="profile-header">
      {/* data-eye-track opts into public/eye-tracking.js, profile only */}
      <div
        className="profile-avatar"
        data-eye-track=""
        dangerouslySetInnerHTML={{ __html: avatarHtml(profile.username, 96) }}
      >
      </div>
      <script src="/public/eye-tracking.js" defer></script>
      <div className="profile-identity">
        <h1>{profile.display_name.trim() || profile.username}</h1>
        {profile.display_name.trim() ?
          <p className="profile-handle">@{profile.username}</p> :
          null}
        {profile.bio.trim() ? <p className="profile-bio">{profile.bio}</p> : null}
        <div className="profile-meta">
          <span className="profile-joined">
            Joined {joinedLabel(profile.created_at)}
          </span>
          {website ?
            (
              <a href={website} target="_blank" rel="noopener noreferrer nofollow">
                <Icon name="globe" /> {prettyUrl(website)}
              </a>
            ) :
            null}
          {github ?
            (
              <a
                href={`https://github.com/${encodeURIComponent(github)}`}
                target="_blank"
                rel="noopener noreferrer nofollow"
              >
                <Icon name="git-fork" /> {github}
              </a>
            ) :
            null}
        </div>
        <div className="profile-stats">
          <Stat label="lists" value={stats.list_count} />
          <Stat label="likes" value={stats.likes_received} />
          <Stat label="forks" value={stats.forks_received} />
          <Stat label="comments" value={stats.comment_count} />
          <Stat
            label="followers"
            value={stats.follower_count}
            href={`/u/${encodeURIComponent(profile.username)}/followers`}
          />
          <Stat
            label="following"
            value={stats.following_count}
            href={`/u/${encodeURIComponent(profile.username)}/following`}
          />
        </div>
      </div>
      <div className="profile-actions">
        {isSelf ?
          <a className="button" href="/settings">Edit profile</a> :
          viewerLoggedIn ?
          (
            <form
              method="POST"
              action={`/u/${encodeURIComponent(profile.username)}/follow`}
              className="inline-form"
            >
              <input
                type="hidden"
                name="action"
                value={viewerFollows ? "unfollow" : "follow"}
              />
              <button
                type="submit"
                className={viewerFollows ? "button" : "button btn-primary"}
              >
                {viewerFollows ? "Following" : "Follow"}
              </button>
            </form>
          ) :
          <a className="button" href="/login">Log in to follow</a>}
      </div>
    </header>
  );
}

export const handler = {
  GET(ctx: Context) {
    const db = getDb(ctx);
    const username = String(ctx.params.username ?? "");
    const profile = findProfileByUsername(db, username);
    if (!profile) throw notFound("User not found");

    const viewer = currentUser(ctx);
    const isSelf = viewer?.id === profile.id;
    const stats = getProfileStats(db, profile.id, viewer?.id);
    const listPage = listsByOwner(db, profile.id, viewer?.id, {
      page: Number(ctx.query.get("page") ?? "1"),
      pageSize: 20,
    });
    const lists = listPage.items;
    const viewerFollows = viewer ?
      isFollowing(db, viewer.id, profile.id) :
      false;

    const name = profile.display_name.trim() || profile.username;
    return page(
      ctx,
      <Page
        title={`${name} (@${profile.username})`}
        user={viewer}
        url={publicPageUrl(ctx)}
        unread={unreadCount(ctx)}
        meta={{
          canonicalPath: `/u/${profile.username}`,
          description: profile.bio.trim() ||
            `${name}'s lists.`,
          type: "profile",
        }}
      >
        <ProfileHeader
          profile={profile}
          stats={stats}
          isSelf={isSelf}
          viewerFollows={viewerFollows}
          viewerLoggedIn={viewer !== null}
        />

        <h2 className="profile-section">
          {isSelf ? "Your lists" : "Lists"}
        </h2>
        {lists.length === 0 ?
          <p className="empty">No lists yet.</p> :
          (
            <ul className="my-lists">
              {lists.map((list: ListSummary) => (
                <li key={list.id}>
                  <a href={`/lists/${list.id}`}>{list.title}</a>
                  {list.forked_from_id ?
                    (
                      <span className="badge badge-fork">
                        <Icon name="git-fork" /> fork
                      </span>
                    ) :
                    null}
                  {list.list_type === "github_repos" ?
                    <span className="badge">GitHub repos</span> :
                    null}
                  {list.list_type === "community_ranked" ?
                    <span className="badge badge-ranked">Community ranked</span> :
                    null}
                  {list.list_type === "packages" ?
                    <span className="badge">Packages</span> :
                    null}
                  {list.list_type === "tier_list" ?
                    <span className="badge">Tier list</span> :
                    null}
                  {list.list_type === "checklist" ?
                    (
                      <span className="badge">
                        Checklist · {list.checked_count}/{list.item_count}
                      </span>
                    ) :
                    null}
                  {list.visibility === "private" ?
                    (
                      <span className="badge badge-private">
                        <Icon name="lock" /> Private
                      </span>
                    ) :
                    null}
                  <span className="list-card-meta">
                    <span>
                      {list.item_count} {list.item_count === 1 ? "item" : "items"}
                    </span>
                    <span className="stat">
                      <Icon name="heart" /> {list.like_count}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}

        <Pagination
          url={publicPageUrl(ctx)}
          page={listPage.page}
          totalPages={listPage.totalPages}
          total={listPage.total}
          unit="lists"
        />
      </Page>,
    );
  },
};
