// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { badRequest, forbidden, notFound } from "persei";
import { Icon } from "@list-app/icons.ts";
import {
  canEditList,
  getVisibleList,
  getPullRequest,
  listItems,
  type PullRequestStatus,
  setPullRequestStatus,
} from "../../../../db.ts";
import {
  applyDiffSelection,
  computeDiff,
  diffEntryKey,
  pullRequestEntries,
} from "../../../../diff.ts";
import { currentUser, getDb, getIslands, unreadCount } from "../../../../helpers.ts";
import { Page, page, publicPageUrl } from "../../../../layout.tsx";

const STATUS_ICON: Record<
  PullRequestStatus,
  "check-circle" | "x-circle" | "circle-dashed"
> = {
  merged: "check-circle",
  closed: "x-circle",
  open: "circle-dashed",
};

export const handler = {
  GET(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    const prId = Number(ctx.params.prId);
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");
    const pr = getPullRequest(db, prId);
    if (!pr || pr.target_list_id !== listId) {
      throw notFound("Pull request not found");
    }

    // The diff shows the source list's items, so require seeing it (target owners always can)
    const viewerId = currentUser(ctx)?.id;
    const isListOwner = canEditList(db, list, viewerId);
    const sourceVisible = getVisibleList(db, pr.source_list_id, viewerId) !==
        undefined || isListOwner;
    if (!sourceVisible) throw notFound("Pull request not found");

    const diff = pullRequestEntries(
      computeDiff(listItems(db, pr.source_list_id), listItems(db, listId)),
      list.list_type,
    );
    const actionable = diff.filter((entry) =>
      entry.kind !== "matched" || entry.contentChanged || entry.reordered
    );
    const entries = actionable.map((entry) => ({
      key: diffEntryKey(entry),
      kind: entry.kind,
      contentChanged: entry.contentChanged,
      reordered: entry.reordered,
      sourceContent: entry.sourceItem?.content ?? null,
      targetContent: entry.targetItem?.content ?? null,
      // Tier-list items show their picture
      imageId: entry.sourceItem?.image_id ?? entry.targetItem?.image_id ?? null,
    }));

    const user = currentUser(ctx);
    // Any owner can merge
    const canReview = isListOwner && pr.status === "open";
    const { PullRequestReview } = getIslands(ctx);

    return page(
      ctx,
      <Page
        title={`PR: ${pr.title}`}
        user={user}
        url={publicPageUrl(ctx)}
        unread={unreadCount(ctx)}
        meta={{ noIndex: true }}
      >
        <p>
          <a href={`/lists/${listId}/pulls`}>&larr; back to pull requests</a>
        </p>
        <h1>
          {pr.title}{" "}
          <span className="pr-status">
            <Icon name={STATUS_ICON[pr.status]} /> {pr.status}
          </span>
        </h1>
        {pr.description ? <p>{pr.description}</p> : null}
        <p className="list-meta">
          into <a href={`/lists/${listId}`}>list #{listId}</a> from{" "}
          <a href={`/lists/${pr.source_list_id}`}>list #{pr.source_list_id}</a>
        </p>

        {entries.length === 0 ?
          (
            <p className="empty">
              No differences between the fork and this list.
            </p>
          ) :
          (
            <PullRequestReview
              listId={listId}
              prId={prId}
              entries={entries}
              canReview={canReview}
            />
          )}

        {canReview ?
          (
            <form
              method="POST"
              action={`/lists/${listId}/pulls/${prId}`}
              className="inline-form"
            >
              <input type="hidden" name="action" value="close" />
              <button type="submit" className="button-secondary">
                Close without merging
              </button>
            </form>
          ) :
          null}
      </Page>,
    );
  },

  async POST(ctx: Context) {
    const db = getDb(ctx);
    const listId = Number(ctx.params.id);
    const prId = Number(ctx.params.prId);
    const list = getVisibleList(db, listId, currentUser(ctx)?.id);
    if (!list) throw notFound("List not found");
    const pr = getPullRequest(db, prId);
    if (!pr || pr.target_list_id !== listId) {
      throw notFound("Pull request not found");
    }

    const user = currentUser(ctx);
    if (!canEditList(db, list, user?.id)) {
      throw forbidden("Only the list's owners can review pull requests");
    }
    if (pr.status !== "open") {
      throw badRequest("This pull request has already been resolved");
    }

    const form = await ctx.req.formData();
    const action = String(form.get("action") ?? "merge");

    if (action === "close") {
      setPullRequestStatus(db, prId, "closed");
    } else {
      const selectedKeys = new Set(form.getAll("selected").map(String));
      // Same filter as the review page, so a crafted form can't merge tier rankings
      const diff = pullRequestEntries(
        computeDiff(listItems(db, pr.source_list_id), listItems(db, listId)),
        list.list_type,
      );
      applyDiffSelection(db, listId, diff, selectedKeys);
      setPullRequestStatus(db, prId, "merged");
    }

    return ctx.redirect(`/lists/${listId}/pulls/${prId}`);
  },
};
