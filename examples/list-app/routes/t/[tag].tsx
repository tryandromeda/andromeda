// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Every visible list carrying one tag. Counts are viewer-relative.

import type { Context } from "@list-app/context.ts";
import { Icon } from "@list-app/icons.ts";
import {
  type ListSummary,
  listsByTag,
  normalizeTag,
  popularTags,
  type TagCount,
  tagsForLists,
} from "../../db.ts";
import { currentUser, getDb, unreadCount } from "../../helpers.ts";
import { avatarHtml } from "../../avatar.ts";
import { Page, page, Pagination, publicPageUrl } from "../../layout.tsx";

// Local copy, since routes are bundled per file
function timeAgo(iso: string): string {
  const sec = Math.floor((Date.now() - Date.parse(iso)) / 1000);
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  const week = Math.floor(day / 7);
  if (week < 5) return `${week}w ago`;
  return `${Math.floor(day / 30)}mo ago`;
}

function TagPage(
  { tag, lists, tags, related, url, paging, user, unread }: {
    tag: string;
    lists: ListSummary[];
    tags: Map<number, string[]>;
    related: TagCount[];
    url: URL;
    paging: { page: number; totalPages: number; total: number };
    user: { username: string } | null;
    unread: number;
  },
) {
  return (
    <Page
      title={`#${tag}`}
      user={user}
      url={url}
      unread={unread}
      meta={{
        canonicalPath: `/t/${encodeURIComponent(tag)}`,
        description: `Lists tagged ${tag}.`,
      }}
    >
      <h1 className="tag-heading">
        <Icon name="tag" /> {tag}
      </h1>
      <p className="eyebrow">
        {paging.total} {paging.total === 1 ? "list" : "lists"}
      </p>

      {lists.length === 0 ?
        (
          <p className="empty">
            No lists are tagged <strong>{tag}</strong> yet.{" "}
            <a href="/lists">Create one</a> and give it this tag.
          </p>
        ) :
        (
          <div className="feed-grid">
            {lists.map((list) => (
              <article className="feed-card" key={list.id}>
                <div className="feed-card-top">
                  <a
                    className="feed-card-owner"
                    href={`/u/${encodeURIComponent(list.owner_username)}`}
                  >
                    <span
                      className="avatar"
                      dangerouslySetInnerHTML={{
                        __html: avatarHtml(list.owner_username, 22),
                      }}
                    >
                    </span>
                    {list.owner_username}
                  </a>
                  <span className="ago">{timeAgo(list.updated_at)}</span>
                </div>
                <h3>
                  <a className="feed-card-link" href={`/lists/${list.id}`}>
                    {list.title}
                  </a>
                </h3>
                <p className="desc">{list.description}</p>
                {/* The browsed tag is marked `current`, not hidden */}
                <div className="tag-row">
                  {(tags.get(list.id) ?? []).map((other) => (
                    <a
                      key={other}
                      className={other === tag ? "tag current" : "tag"}
                      href={`/t/${encodeURIComponent(other)}`}
                    >
                      {other}
                    </a>
                  ))}
                </div>
                <div className="feed-card-foot">
                  <span>
                    {list.item_count} {list.item_count === 1 ? "item" : "items"}
                  </span>
                  <span className="stat">
                    <Icon name="heart" /> {list.like_count}
                  </span>
                  <span className="stat">
                    <Icon name="chat-circle" /> {list.comment_count}
                  </span>
                </div>
              </article>
            ))}
          </div>
        )}

      <Pagination
        url={url}
        page={paging.page}
        totalPages={paging.totalPages}
        total={paging.total}
        unit="lists"
      />

      {related.length > 0 ?
        (
          <div className="tag-rail">
            <span className="eyebrow">Other tags</span>
            <div className="tag-row">
              {related.map((entry) => (
                <a
                  key={entry.tag}
                  className="tag"
                  href={`/t/${encodeURIComponent(entry.tag)}`}
                >
                  {entry.tag}
                  <span className="tag-count">{entry.list_count}</span>
                </a>
              ))}
            </div>
          </div>
        ) :
        null}
    </Page>
  );
}

export const handler = {
  GET(ctx: Context) {
    const db = getDb(ctx);
    const user = currentUser(ctx);
    const raw = decodeURIComponent(ctx.params.tag ?? "");
    const tag = normalizeTag(raw);

    // Redirect `/t/Rust` and `/t/%23rust` to `/t/rust`
    if (tag === null) return ctx.redirect("/");
    if (tag !== raw) {
      return ctx.redirect(`/t/${encodeURIComponent(tag)}`, 301);
    }

    const result = listsByTag(db, tag, {
      viewerId: user?.id,
      page: Number(ctx.query.get("page") ?? "1"),
    });
    // Popular other tags, not related ones
    const related = popularTags(db, user?.id, 13)
      .filter((entry) => entry.tag !== tag)
      .slice(0, 12);

    return page(
      ctx,
      <TagPage
        tag={tag}
        lists={result.items}
        tags={tagsForLists(db, result.items.map((list) => list.id))}
        related={related}
        url={publicPageUrl(ctx)}
        paging={result}
        user={user}
        unread={unreadCount(ctx)}
      />,
    );
  },
};
