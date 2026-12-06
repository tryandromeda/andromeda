// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Notifications inbox. Rows are written by notify() as actions happen

import type { Context } from "@list-app/context.ts";
import { Icon } from "@list-app/icons.ts";
import {
  listNotifications,
  markNotificationsRead,
  type NotificationWithContext,
} from "../db.ts";
import { currentUser, getDb } from "../helpers.ts";
import { avatarHtml } from "../avatar.ts";
import { Page, page, Pagination, publicPageUrl } from "../layout.tsx";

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

const ICON_FOR: Record<string, string> = {
  follow: "heart",
  list_like: "heart-fill",
  comment: "chat-circle",
  reply: "chat-circle",
  comment_like: "heart-fill",
  fork: "git-fork",
  pull_request: "git-pull-request",
  mention: "chat-circle",
  // Pencil, since being made an owner means editing
  owner_added: "pencil-simple",
};

/** The sentence between the actor's name and the list link. */
function phraseFor(kind: string): string {
  switch (kind) {
    case "follow":
      return "followed you";
    case "list_like":
      return "liked your list";
    case "comment":
      return "commented on";
    case "reply":
      return "replied to you on";
    case "comment_like":
      return "liked your comment on";
    case "fork":
      return "forked";
    case "pull_request":
      return "opened a pull request on";
    case "mention":
      return "mentioned you on";
    case "owner_added":
      return "added you as an owner of";
    // Rows can outlive the code that wrote them
    default:
      return "did something on";
  }
}

/** Turns pushes on or off for this browser. public/pwa.js fills in the state. */
function DesktopNotifications() {
  return (
    <section className="push-card" data-push>
      <span className="push-card-icon" aria-hidden="true">
        <Icon name="bell" />
      </span>
      <div className="push-card-body">
        <h2>Desktop notifications</h2>
        <p className="push-card-status" data-push-status aria-live="polite">
          Checking this browser…
        </p>
      </div>
      <div className="push-card-actions">
        <button type="button" className="button-secondary" data-push-test hidden>Send a test</button>
        <button type="button" className="btn-primary" data-push-toggle hidden>Turn on</button>
      </div>
    </section>
  );
}

function NotificationRow({ n }: { n: NotificationWithContext }) {
  // The list may since be deleted or private, so show only the action
  const showList = n.list_id !== null && n.list_visible === 1 &&
    n.list_title !== null;
  return (
    <li className={n.read_at === null ? "notification unread" : "notification"}>
      <span
        className="avatar"
        dangerouslySetInnerHTML={{ __html: avatarHtml(n.actor_username, 28) }}
      >
      </span>
      <div className="notification-body">
        <p>
          <a href={`/u/${encodeURIComponent(n.actor_username)}`}>
            {n.actor_username}
          </a>{" "}
          {phraseFor(n.kind)}
          {showList ?
            (
              <>
                {" "}
                <a href={`/lists/${n.list_id}`}>{n.list_title}</a>
              </>
            ) :
            n.kind === "follow" ?
            null :
            <span className="notification-gone"> a list you can no longer see</span>}
        </p>
        {n.comment_body ?
          <p className="notification-quote">{n.comment_body}</p> :
          null}
        <span className="timestamp" title={n.created_at}>
          {timeAgo(n.created_at)}
        </span>
      </div>
      <span className="notification-kind" aria-hidden="true">
        <Icon name={(ICON_FOR[n.kind] ?? "chat-circle") as "heart"} />
      </span>
    </li>
  );
}

export const handler = {
  GET(ctx: Context) {
    const user = currentUser(ctx);
    if (!user) return ctx.redirect("/login");
    const db = getDb(ctx);

    const result = listNotifications(db, user.id, {
      page: Number(ctx.query.get("page") ?? "1"),
    });
    // Mark read after reading so the highlight shows once. Only the first page clears
    if (result.page === 1) markNotificationsRead(db, user.id);

    return page(
      ctx,
      <Page
        title="Notifications"
        user={user}
        url={publicPageUrl(ctx)}
        meta={{ noIndex: true }}
      >
        <h1>Notifications</h1>
        <DesktopNotifications />
        {result.items.length === 0 ?
          (
            <p className="empty">
              Nothing yet. When someone follows you, likes a list, comments, or
              forks your work, it'll show up here.
            </p>
          ) :
          (
            <ul className="notification-list">
              {result.items.map((n: NotificationWithContext) => (
                <NotificationRow key={n.id} n={n} />
              ))}
            </ul>
          )}
        <Pagination
          url={publicPageUrl(ctx)}
          page={result.page}
          totalPages={result.totalPages}
          total={result.total}
          unit="notifications"
        />
      </Page>,
    );
  },
};
