// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { badRequest, notFound } from "persei";
import { Icon } from "@list-app/icons.ts";
import {
  createPullRequest,
  findUserForkOf,
  getVisibleList,
  listOwnerIds,
  listPullRequests,
  notify,
  type PullRequestStatus,
  type PullRequestWithAuthor,
} from "../../../../db.ts";
import { currentUser, getDb, unreadCount } from "../../../../helpers.ts";
import { Page, page, publicPageUrl } from "../../../../layout.tsx";

const STATUS_ICON: Record<
  PullRequestStatus,
  "check-circle" | "x-circle" | "circle-dashed"
> = {
  merged: "check-circle",
  closed: "x-circle",
  open: "circle-dashed",
};

function StatusBadge({ status }: { status: PullRequestStatus; }) {
  return (
    <span className="pr-status">
      <Icon name={STATUS_ICON[status]} /> {status}
    </span>
  );
}

function PullsPage(
  { listId, listTitle, tierList, user, prs, canOpenPr, url, unread }: {
    listId: number;
    listTitle: string;
    /** On a tier list a PR can only suggest new items. */
    tierList: boolean;
    user: { username: string; } | null;
    prs: PullRequestWithAuthor[];
    canOpenPr: boolean;
    url: URL;
    unread: number;
  },
) {
  return (
    <Page
      title={`Pull requests — ${listTitle}`}
      user={user}
      url={url}
      unread={unread}
      meta={{ noIndex: true }}
    >
      <p>
        <a href={`/lists/${listId}`}>&larr; back to {listTitle}</a>
      </p>
      <h1>Pull requests</h1>

      {canOpenPr ?
        (
          <details className="new-list">
            <summary>
              {tierList ?
                "Suggest the items you've added to your copy" :
                "Open a pull request from your fork"}
            </summary>
            {tierList ?
              (
                <p className="field-hint">
                  Only new items are suggested — your rankings stay yours.
                  If they're accepted, the list's owners decide where they go.
                </p>
              ) :
              null}
            <form
              method="POST"
              action={`/lists/${listId}/pulls`}
              className="form"
            >
              <label>
                Title
                <input type="text" name="title" required autofocus />
              </label>
              <label>
                Description
                <textarea name="description" rows={3}></textarea>
              </label>
              <button type="submit">Open pull request</button>
            </form>
          </details>
        ) :
        null}

      {prs.length === 0 ?
        <p className="empty">No pull requests yet.</p> :
        (
          <ul className="pr-list">
            {prs.map((pr) => (
              <li key={pr.id}>
                <a href={`/lists/${listId}/pulls/${pr.id}`}>{pr.title}</a>
                <StatusBadge status={pr.status} />
                <span className="list-card-meta">
                  by {pr.author_username} · {pr.created_at}
                </span>
              </li>
            ))}
          </ul>
        )}
    </Page>
  );
}

export const handler = {
  GET(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");

    const user = currentUser(ctx);
    const userFork = user ? findUserForkOf(db, listId, user.id) : undefined;
    const prs = listPullRequests(db, listId);

    return page(
      ctx,
      <PullsPage
        listId={listId}
        listTitle={list.title}
        tierList={list.list_type === "tier_list"}
        user={user}
        prs={prs}
        canOpenPr={!!userFork}
        url={publicPageUrl(ctx)}
        unread={unreadCount(ctx)}
      />,
    );
  },

  async POST(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");

    const user = currentUser(ctx);
    if (!user) return ctx.redirect("/login");

    const fork = findUserForkOf(db, listId, user.id);
    if (!fork) {
      throw badRequest(
        list.list_type === "tier_list" ?
          "Make your own copy of this tier list before suggesting items" :
          "You need to fork this list before opening a pull request",
      );
    }
    // A PR shows the fork's items, so a private fork can't open one
    if (fork.visibility === "private") {
      throw badRequest(
        "This fork is private — make it public before opening a pull request",
      );
    }

    const form = await ctx.req.formData();
    const title = String(form.get("title") ?? "").trim();
    const description = String(form.get("description") ?? "").trim();
    if (!title) throw badRequest("Title is required");

    const pr = createPullRequest(
      db,
      fork.id,
      listId,
      user.id,
      title,
      description,
    );
    // Any owner can merge, so every owner is told there's something to review.
    for (const ownerId of listOwnerIds(db, list)) {
      notify(db, ownerId, user.id, "pull_request", { listId });
    }
    return ctx.redirect(`/lists/${listId}/pulls/${pr.id}`);
  },
};
