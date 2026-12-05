// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Shared rendering for /u/:username/followers and /u/:username/following.

import type { Context } from "@list-app/context.ts";
import { notFound } from "persei";
import { Icon } from "@list-app/icons.ts";
import {
  type FollowListEntry,
  findProfileByUsername,
  listFollowers,
  listFollowing,
} from "./db.ts";
import { currentUser, getDb, unreadCount } from "./helpers.ts";
import { avatarHtml } from "./avatar.ts";
import { Page, page, Pagination, publicPageUrl } from "./layout.tsx";

function FollowRow(
  { entry, viewerId }: { entry: FollowListEntry; viewerId: number | null },
) {
  const name = entry.display_name.trim() || entry.username;
  const isSelf = viewerId === entry.id;
  return (
    <li className="follow-row">
      <a
        className="follow-row-identity"
        href={`/u/${encodeURIComponent(entry.username)}`}
      >
        <span
          className="avatar"
          dangerouslySetInnerHTML={{ __html: avatarHtml(entry.username, 34) }}
        >
        </span>
        <span className="follow-row-names">
          <b>{name}</b>
          {entry.display_name.trim() ?
            <span className="follow-row-handle">@{entry.username}</span> :
            null}
          {entry.bio.trim() ?
            <span className="follow-row-bio">{entry.bio}</span> :
            null}
        </span>
      </a>
      {/* No button for yourself or when logged out. */}
      {viewerId !== null && !isSelf ?
        (
          <form
            method="POST"
            action={`/u/${encodeURIComponent(entry.username)}/follow`}
            className="inline-form follow-row-action"
          >
            <input
              type="hidden"
              name="action"
              value={entry.viewer_follows ? "unfollow" : "follow"}
            />
            <button
              type="submit"
              className={entry.viewer_follows ? "button" : "button btn-primary"}
            >
              {entry.viewer_follows ? "Following" : "Follow"}
            </button>
          </form>
        ) :
        null}
    </li>
  );
}

/** Builds the GET handler for one direction of the graph. */
export function followListHandler(direction: "followers" | "following") {
  return (ctx: Context) => {
    const db = getDb(ctx);
    const username = String(ctx.params.username ?? "");
    const profile = findProfileByUsername(db, username);
    if (!profile) throw notFound("User not found");

    const viewer = currentUser(ctx);
    const query = direction === "followers" ? listFollowers : listFollowing;
    const result = query(db, profile.id, viewer?.id, {
      page: Number(ctx.query.get("page") ?? "1"),
    });

    const name = profile.display_name.trim() || profile.username;
    const heading = direction === "followers" ? "Followers" : "Following";
    const isSelf = viewer?.id === profile.id;
    const empty = direction === "followers" ?
      (isSelf ?
        "Nobody follows you yet." :
        `Nobody follows ${name} yet.`) :
      (isSelf ?
        "You aren't following anyone yet — find someone from the feed." :
        `${name} isn't following anyone yet.`);

    return page(
      ctx,
      <Page
        title={`${heading} — ${name}`}
        user={viewer}
        url={publicPageUrl(ctx)}
        unread={unreadCount(ctx)}
        meta={{ noIndex: true }}
      >
        <p className="follow-list-back">
          <a href={`/u/${encodeURIComponent(profile.username)}`}>
            <Icon name="caret-right" /> back to {name}
          </a>
        </p>
        <h1>{heading}</h1>
        <nav className="follow-tabs" aria-label="Follow direction">
          <a
            className={direction === "followers" ? "current" : ""}
            href={`/u/${encodeURIComponent(profile.username)}/followers`}
          >
            Followers
          </a>
          <a
            className={direction === "following" ? "current" : ""}
            href={`/u/${encodeURIComponent(profile.username)}/following`}
          >
            Following
          </a>
        </nav>

        {result.items.length === 0 ?
          <p className="empty">{empty}</p> :
          (
            <ul className="follow-list">
              {result.items.map((entry: FollowListEntry) => (
                <FollowRow key={entry.id} entry={entry} viewerId={viewer?.id ?? null} />
              ))}
            </ul>
          )}

        <Pagination
          url={publicPageUrl(ctx)}
          page={result.page}
          totalPages={result.totalPages}
          total={result.total}
          unit="people"
        />
      </Page>,
    );
  };
}
