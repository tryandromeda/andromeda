// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A list page: sticky top bar plus an outline rail beside the cells.
// Owners get the ListEditor island; everyone else gets plain server-rendered markup.

import type { Context } from "@list-app/context.ts";
import { notFound } from "persei";
import { Icon } from "@list-app/icons.ts";
import {
  type CoOwner,
  countOpenPullRequests,
  findUserForkOf,
  getListTags,
  getVisibleList,
  hasLiked,
  listCoOwners,
  listComments,
  type ListItem,
  listItems,
  listRole,
  type ListRole,
  MAX_CO_OWNERS,
  MAX_TAGS_PER_LIST,
} from "../../db.ts";
import { renderCommentBodyHtml } from "../../comment-body.ts";
import { currentUser, getDb, getIslands, unreadCount } from "../../helpers.ts";
import { NotificationBell, page, publicPageUrl, Shell } from "../../layout.tsx";
import { avatarHtml } from "../../avatar.ts";
import { crowdRanking } from "../../crowd.ts";
import { TierBoard } from "../../tier-board.tsx";
import {
  renderCachedItemPreviewHtml,
  renderItemPreviewHtml,
  renderPendingItemPreviewHtml,
} from "../../render-item.ts";

/** First non-empty line of a cell, without heading markers, for the outline. Mirrors ListEditor.tsx. */
function outlineLabel(content: string): string {
  const line = content.split("\n").find((l) => l.trim().length > 0) ?? "";
  const stripped = line.replace(/^#{1,6}\s*/, "").trim();
  const text = stripped || "(empty)";
  return text.length > 34 ? `${text.slice(0, 34)}…` : text;
}

function ReadOnlyOutline({ items }: { items: ListItem[]; }) {
  return (
    <aside className="notebook-rail">
      <div className="notebook-rail-label">Outline</div>
      <ReadOnlyOutlineLinks items={items} />
    </aside>
  );
}

function ReadOnlyOutlineLinks({ items }: { items: ListItem[]; }) {
  return (
    <nav className="notebook-outline" aria-label="List outline">
      {items.map((item, i) => (
        <a key={item.id} href={`#cell-${item.id}`}>
          <span className="idx">{String(i + 1).padStart(2, "0")}</span>
          <span className="label">{outlineLabel(item.content)}</span>
        </a>
      ))}
      {items.length === 0 ?
        <p className="notebook-outline-empty">No cells yet</p> :
        null}
    </nav>
  );
}

function ReadOnlyMobileOutline({ items }: { items: ListItem[]; }) {
  return (
    <details className="notebook-mobile-outline">
      <summary>
        <span>Outline</span>
        <span className="notebook-outline-count">
          {items.length} {items.length === 1 ? "cell" : "cells"}
        </span>
      </summary>
      <ReadOnlyOutlineLinks items={items} />
    </details>
  );
}

/** Links to switch a tier list between its owner's ranking and the crowd's. */
function RankingToggle(
  { listId, ownLabel, showingCrowd, rankingCount }: {
    listId: number;
    ownLabel: string;
    showingCrowd: boolean;
    rankingCount: number;
  },
) {
  return (
    <div className="ranking-toggle-row">
      <nav className="ranking-toggle" aria-label="Which ranking to show">
        <a
          href={`/lists/${listId}`}
          className={showingCrowd ? "" : "current"}
          aria-current={showingCrowd ? undefined : "page"}
        >
          {ownLabel}
        </a>
        <a
          href={`/lists/${listId}?ranking=crowd`}
          className={showingCrowd ? "current" : ""}
          aria-current={showingCrowd ? "page" : undefined}
        >
          <Icon name="users-three" /> Crowd
        </a>
      </nav>
      <span className="ranking-toggle-note">
        {showingCrowd ?
          `Each item placed by the average of ${rankingCount} ${rankingCount === 1 ? "ranking" : "rankings"}` :
          `${rankingCount} ${rankingCount === 1 ? "person has" : "people have"} ranked these items`}
      </span>
    </div>
  );
}

/** The trigger + floating panel shell shared by the header's dropdowns. */
function Dropdown(
  { label, title, className, open, children }: {
    label: unknown;
    title: string;
    className?: string;
    open?: boolean;
    children: unknown;
  },
) {
  return (
    <details className={className ? `dropdown ${className}` : "dropdown"} open={open}>
      <summary className="dropdown-trigger" title={title}>
        {label}
        <Icon name="caret-down" />
      </summary>
      <div className="dropdown-panel">{children}</div>
    </details>
  );
}

/** The list's tags as a header dropdown, with the editor for owners. */
function TagsDropdown(
  { listId, tags, canEdit }: { listId: number; tags: string[]; canEdit: boolean },
) {
  if (tags.length === 0 && !canEdit) return null;
  return (
    <Dropdown
      className="tags-dropdown"
      title={canEdit ? "Tags — view or edit" : "Tags"}
      label={
        <>
          <Icon name="tag" />
          {tags.length === 0 ?
            <span>Add tags</span> :
            (
              <>
                <span>Tags</span>
                <span className="dropdown-count">{tags.length}</span>
              </>
            )}
        </>
      }
    >
      {tags.length > 0 ?
        (
          <div className="tag-row">
            {tags.map((tag) => (
              <a key={tag} className="tag" href={`/t/${encodeURIComponent(tag)}`}>{tag}</a>
            ))}
          </div>
        ) :
        null}
      {canEdit ?
        (
          <form method="POST" action={`/lists/${listId}/tags`} className="dropdown-form">
            {/* Pre-filled; clearing it removes all tags */}
            <input
              type="text"
              name="tags"
              value={tags.join(", ")}
              placeholder="rust, cli, learning"
              autocomplete="off"
              aria-label="Tags, comma separated"
            />
            <button type="submit">Save</button>
          </form>
        ) :
        null}
      {canEdit ?
        (
          <p className="field-hint">
            Comma separated, up to {MAX_TAGS_PER_LIST}. Leave empty to remove all tags.
          </p>
        ) :
        null}
    </Dropdown>
  );
}

/** The list's owners, plus controls for the creator. More than two collapse into an "N owners" dropdown. */
function OwnersControl(
  { listId, creator, coOwners, role, viewerId, error }: {
    listId: number;
    creator: string;
    coOwners: CoOwner[];
    role: ListRole;
    viewerId: number | undefined;
    error: string | null;
  },
) {
  if (coOwners.length === 0 && role !== "creator") return null;
  const total = 1 + coOwners.length;
  const collapsed = total > 2;

  const avatar = (username: string, size: number) => (
    <span
      className="avatar"
      dangerouslySetInnerHTML={{ __html: avatarHtml(username, size) }}
    >
    </span>
  );

  // The creator can remove anyone; a co-owner can only leave
  const removeControl = (owner: CoOwner) => {
    if (role !== "creator" && owner.user_id !== viewerId) return null;
    const leaving = owner.user_id === viewerId;
    return (
      <form
        method="POST"
        action={`/lists/${listId}/owners`}
        className="inline-form"
        onSubmit={`return confirm(${
          JSON.stringify(
            leaving ?
              "Leave this list? You'll lose edit access, and if it's private you won't be able to see it." :
              `Remove ${owner.username} as an owner?`,
          )
        })`}
      >
        <input type="hidden" name="action" value="remove" />
        <input type="hidden" name="user_id" value={String(owner.user_id)} />
        <button
          type="submit"
          className="owner-remove"
          title={leaving ? "Leave this list" : `Remove ${owner.username}`}
          aria-label={leaving ? "Leave this list" : `Remove ${owner.username}`}
        >
          {leaving ? "Leave" : collapsed ? "Remove" : "×"}
        </button>
      </form>
    );
  };

  const addForm = (
    <>
      <form method="POST" action={`/lists/${listId}/owners`} className="dropdown-form">
        <input type="hidden" name="action" value="add" />
        <input
          type="text"
          name="username"
          placeholder="username"
          autocomplete="off"
          aria-label="Username to add as an owner"
          required
        />
        <button type="submit">Add</button>
      </form>
      {error ? <p className="error">{error}</p> : null}
      <p className="field-hint">
        Owners can see this list even when it's private, and edit it directly
        without a pull request. Only you can delete it, change who can see it,
        or manage owners. Up to {MAX_CO_OWNERS}.
      </p>
    </>
  );

  if (collapsed) {
    const everyone = [creator, ...coOwners.map((owner) => owner.username)];
    return (
      <div className="notebook-owners" id="owners">
        <Dropdown
          className="owners-dropdown"
          title="Owners"
          open={error !== null}
          label={
            <>
              <span className="avatar-stack" aria-hidden="true">
                {everyone.slice(0, 3).map((name) => (
                  <span key={name}>{avatar(name, 18)}</span>
                ))}
              </span>
              <span>{total} owners</span>
            </>
          }
        >
          <p className="dropdown-heading">Owners</p>
          <ul className="owner-menu">
            <li>
              <a className="owner-menu-name" href={`/u/${encodeURIComponent(creator)}`}>
                {avatar(creator, 22)}
                {creator}
              </a>
              <span className="owner-chip-label">creator</span>
            </li>
            {coOwners.map((owner) => (
              <li key={owner.user_id}>
                <a
                  className="owner-menu-name"
                  href={`/u/${encodeURIComponent(owner.username)}`}
                >
                  {avatar(owner.username, 22)}
                  {owner.username}
                </a>
                {removeControl(owner)}
              </li>
            ))}
          </ul>
          {role === "creator" ?
            (
              <div className="dropdown-section">
                <p className="dropdown-heading">Add an owner</p>
                {addForm}
              </div>
            ) :
            null}
        </Dropdown>
      </div>
    );
  }

  const chip = (username: string, label?: string) => (
    <a className="owner-chip" href={`/u/${encodeURIComponent(username)}`}>
      {avatar(username, 18)}
      {username}
      {label ? <span className="owner-chip-label">{label}</span> : null}
    </a>
  );

  return (
    <div className="notebook-owners" id="owners">
      <span className="owners-label">Owners</span>
      {chip(creator, "creator")}
      {coOwners.map((owner) => (
        <span className="owner-entry" key={owner.user_id}>
          {chip(owner.username)}
          {removeControl(owner)}
        </span>
      ))}
      {role === "creator" ?
        (
          <Dropdown
            className="add-owner-dropdown"
            title="Add an owner"
            open={error !== null}
            label={
              <>
                <Icon name="plus" />
                <span>Add owner</span>
              </>
            }
          >
            {addForm}
          </Dropdown>
        ) :
        null}
    </div>
  );
}

/** Links to download the list via /lists/:id/export. */
function ExportDropdown({ listId }: { listId: number }) {
  const formats = [
    ["md", "Markdown", "Readable anywhere, and imports back in"],
    ["json", "JSON", "Everything, for scripts and backups"],
    ["csv", "CSV", "Opens in a spreadsheet"],
  ] as const;
  return (
    <Dropdown
      className="export-dropdown"
      title="Download this list"
      label={
        <>
          <Icon name="download-simple" />
          <span>Export</span>
        </>
      }
    >
      <ul className="export-menu">
        {formats.map(([format, name, hint]) => (
          <li key={format}>
            <a href={`/lists/${listId}/export?format=${format}`} download>
              <b>{name}</b>
              <span>{hint}</span>
            </a>
          </li>
        ))}
      </ul>
    </Dropdown>
  );
}

/** A read-only checklist's progress. Owners get a live one from ListEditor. */
function ChecklistProgress(
  { done, total, owner }: { done: number; total: number; owner: string },
) {
  return (
    <div className="checklist-progress">
      <div
        className="checklist-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        aria-label={`${owner}'s progress`}
      >
        <span style={`width: ${total === 0 ? 0 : (done / total) * 100}%`}></span>
      </div>
      <span className="checklist-count">
        {owner} has done {done} of {total}
      </span>
    </div>
  );
}

export const handler = {
  async GET(ctx: Context) {
    const db = getDb(ctx);
    const id = Number(ctx.params.id);
    const user = currentUser(ctx);
    // 404, not 403, so a private list's existence isn't confirmed
    const list = getVisibleList(db, id, user?.id);
    if (!list) throw notFound("List not found");

    // `canEdit`: creator and co-owners. `isCreator`: delete, visibility, managing owners
    const role = listRole(db, list, user?.id);
    const canEdit = role !== null;
    const isCreator = role === "creator";
    const coOwners = listCoOwners(db, id);
    const ownerError = ctx.query.get("owner_error");
    const items = listItems(db, id, user?.id);
    // Comments render markdown server-side, like list items
    const comments = listComments(db, id, user?.id).map((comment) => ({
      ...comment,
      body_html: renderCommentBodyHtml(comment.body),
    }));
    // One avatar per person in the thread, plus the viewer's
    const commentAvatars: Record<string, string> = {};
    for (const name of new Set([
      ...comments.map((comment) => comment.username),
      ...(user ? [user.username] : []),
    ])) {
      commentAvatars[name] = avatarHtml(name, 32);
    }
    const tags = getListTags(db, id);
    const liked = user ? hasLiked(db, id, user.id) : false;
    const openPrCount = countOpenPullRequests(db, id);
    // Tier lists have no previews and copy as "Make yours"
    const isTierList = list.list_type === "tier_list";
    // Checklists copy as "Start tracking"
    const isChecklist = list.list_type === "checklist";
    // Set by the import route's redirect
    const imported = Number(ctx.query.get("imported") ?? "NaN");
    const importDropped = Number(ctx.query.get("dropped") ?? "0");
    const userFork = user && !canEdit ?
      findUserForkOf(db, id, user.id) :
      undefined;

    // Cap network fetches per view for github_repos/packages previews. Cached items
    // always render, so a long list fills in over a few visits.
    const NETWORK_PREVIEW_BUDGET = 40;

    const previewEntries: [number, string][] = [];
    const unseen: ListItem[] = [];
    const stale: ListItem[] = [];
    for (const item of isTierList ? [] : items) {
      const cached = renderCachedItemPreviewHtml(db, list.list_type, item.content);
      if (cached === null) {
        unseen.push(item);
        continue;
      }
      // Stale entries only refresh if budget is left after never-seen ones
      previewEntries.push([item.id, cached.html]);
      if (!cached.fresh) stale.push(item);
    }

    // Never-seen items first
    const toFetch = [...unseen, ...stale].slice(0, NETWORK_PREVIEW_BUDGET);
    for (let offset = 0; offset < toFetch.length; offset += 4) {
      previewEntries.push(
        ...await Promise.all(
          toFetch.slice(offset, offset + 4).map(async (item) =>
            [
              item.id,
              await renderItemPreviewHtml(db, list.list_type, item.content),
            ] as [number, string]
          ),
        ),
      );
    }
    // Over budget: show the card shell, a later view fetches these
    const fetched = new Set(toFetch.map((item) => item.id));
    for (const item of unseen) {
      if (fetched.has(item.id)) continue;
      previewEntries.push([
        item.id,
        renderPendingItemPreviewHtml(db, list.list_type, item.content),
      ]);
    }
    const previewByItemId = Object.fromEntries(previewEntries) as Record<
      number,
      string
    >;

    const {
      LikeButton,
      ListEditor,
      CommunityRankedList,
      CommentBox,
      TierListEditor,
    } = getIslands(ctx);
    const tierItems = items.map((item) => ({
      id: item.id,
      content: item.content,
      image_id: item.image_id,
      tier: item.tier,
      position: item.position,
    }));
    // Crowd view only once someone else has ranked these items
    const crowd = isTierList ? crowdRanking(db, list, tierItems) : null;
    const showingCrowd = crowd !== null && crowd.hasOtherRankings &&
      ctx.query.get("ranking") === "crowd";

    return page(
      ctx,
      <Shell
        title={list.title}
        url={publicPageUrl(ctx)}
        meta={{
          canonicalPath: `/lists/${id}`,
          description: list.description ||
            `${list.title}, ${list.owner_username}.`,
          type: "article",
        }}
      >
        <header className="notebook-topbar">
          <a className="brand" href="/" title="Home">
            <Icon name="list-bullets" />
          </a>
          <div className="notebook-crumbs">
            <a href="/">Lists</a>
            <Icon name="caret-right" />
            <a
              className="notebook-owner-crumb"
              href={`/u/${encodeURIComponent(list.owner_username)}`}
            >
              {list.owner_username}
            </a>
            <Icon name="caret-right" />
            <b>{list.title}</b>
            {list.list_type === "github_repos" ?
              <span className="badge">gh repos</span> :
              null}
            {list.list_type === "community_ranked" ?
              <span className="badge badge-ranked">community ranked</span> :
              null}
            {list.list_type === "packages" ?
              <span className="badge">packages</span> :
              null}
            {list.list_type === "tier_list" ?
              <span className="badge">tier list</span> :
              null}
            {list.list_type === "checklist" ?
              <span className="badge">checklist</span> :
              null}
            {list.visibility === "private" ?
              (
                <span className="badge badge-private" title="Only this list's owners can see it">
                  <Icon name="lock" /> private
                </span>
              ) :
              null}
          </div>
          {list.forked_from_id ?
            (
              <div className="notebook-lineage">
                <Icon name="git-fork" />{" "}
                {isTierList ? "made from" : isChecklist ? "tracking" : "forked from"}{" "}
                <a href={`/lists/${list.forked_from_id}`}>
                  list #{list.forked_from_id}
                </a>
              </div>
            ) :
            null}
          {/* One row, or on phones loose items fall into the logo column */}
          <div className="notebook-meta">
            {/* Tags are links, so they sit with the title rather than the action buttons */}
            <TagsDropdown listId={id} tags={tags} canEdit={canEdit} />
            <OwnersControl
              listId={id}
              creator={list.owner_username}
              coOwners={coOwners}
              role={role}
              viewerId={user?.id}
              error={isCreator ? ownerError : null}
            />
            <ExportDropdown listId={id} />
          </div>
          <div className="notebook-actions">
            <a className="pr-status" href={`/lists/${id}/pulls`}>
              <Icon name="git-pull-request" /> {openPrCount} open
            </a>
            <LikeButton
              listId={id}
              initialLiked={liked}
              initialCount={list.like_count}
            />
            {user && !canEdit ?
              (
                userFork ?
                  (
                    <a className="button" href={`/lists/${userFork.id}`}>
                      {isTierList ?
                        "View yours" :
                        isChecklist ?
                        "Your progress" :
                        "View your fork"}
                    </a>
                  ) :
                  (
                    <form
                      method="POST"
                      action={`/lists/${id}/fork`}
                      className="inline-form"
                    >
                      {/* Same route as Fork, but a tier list copy gets only the toolbox, no rankings */}
                      {isTierList ?
                        (
                          <button
                            type="submit"
                            className="button"
                            title="Rank these items yourself — starts with every item unranked"
                          >
                            <Icon name="plus" /> Make yours
                          </button>
                        ) :
                        isChecklist ?
                        (
                          <button
                            type="submit"
                            className="button"
                            title="Your own copy to tick off — starts with nothing done"
                          >
                            <Icon name="list-checks" /> Start tracking
                          </button>
                        ) :
                        (
                          <button type="submit" className="button">
                            <Icon name="git-fork" /> Fork
                          </button>
                        )}
                    </form>
                  )
              ) :
              null}
            {list.forked_from_id && canEdit ?
              (
                <a
                  className="button"
                  href={`/lists/${list.forked_from_id}/pulls`}
                >
                  <Icon name="arrow-up" /> {isTierList ? "Suggest items" : "Propose changes"}
                </a>
              ) :
              null}
            {user ?
              (
                <div className="notebook-session">
                  <NotificationBell unread={unreadCount(ctx)} />
                  {isCreator ?
                    (
                      <form
                        method="POST"
                        action={`/lists/${id}/visibility`}
                        className="inline-form"
                      >
                        <input
                          type="hidden"
                          name="visibility"
                          value={list.visibility === "private" ?
                            "public" :
                            "private"}
                        />
                        <button
                          type="submit"
                          className="icon-button"
                          title={list.visibility === "private" ?
                            "Make this list public" :
                            "Make this list private"}
                        >
                          <Icon
                            name={list.visibility === "private" ?
                              "lock" :
                              "globe"}
                          />
                        </button>
                      </form>
                    ) :
                    null}
                  {isCreator ?
                    (
                      <form
                        method="POST"
                        action={`/lists/${id}/delete`}
                        className="inline-form"
                        onSubmit={`return confirm(${
                          JSON.stringify(
                            `Delete "${list.title}"? This can't be undone.`,
                          )
                        })`}
                      >
                        <button
                          type="submit"
                          className="icon-button danger"
                          title="Delete list"
                        >
                          <Icon name="trash" />
                        </button>
                      </form>
                    ) :
                    null}
                  <a
                    className="avatar"
                    href={`/u/${encodeURIComponent(user.username)}`}
                    title={user.username}
                    dangerouslySetInnerHTML={{
                      __html: avatarHtml(user.username, 26),
                    }}
                  >
                  </a>
                  <form method="POST" action="/logout" className="inline-form">
                    <button
                      type="submit"
                      className="icon-button"
                      title="Log out"
                    >
                      <Icon name="sign-out" />
                    </button>
                  </form>
                </div>
              ) :
              null}
          </div>
        </header>

        {/* Tier boards skip the notebook's two-column grid */}
        {Number.isFinite(imported) && canEdit ?
          (
            <p className="import-notice" role="status">
              <Icon name="check-circle" /> Imported {imported}{" "}
              {imported === 1 ? "item" : "items"}.
              {importDropped > 0 ?
                ` ${importDropped} more ${
                  importDropped === 1 ? "was" : "were"
                } left out: that's more than one ${
                  isTierList ? "tier list" : "list"
                } can hold.` :
                ""}
            </p>
          ) :
          null}
        <div className={isTierList ? "notebook-shell tier-shell" : "notebook-shell"}>
          {isTierList ?
            (
              <>
                {crowd && crowd.hasOtherRankings ?
                  (
                    <RankingToggle
                      listId={id}
                      ownLabel={isCreator ? "Your ranking" : `${list.owner_username}'s ranking`}
                      showingCrowd={showingCrowd}
                      rankingCount={crowd.rankingCount}
                    />
                  ) :
                  null}
                {showingCrowd ?
                  <TierBoard items={crowd!.items} /> :
                  canEdit ?
                  <TierListEditor listId={id} items={tierItems} /> :
                  <TierBoard items={tierItems} />}
              </>
            ) :
            canEdit ?
            (
              <ListEditor
                listId={id}
                listType={list.list_type}
                items={items}
                previewByItemId={previewByItemId}
              />
            ) :
            list.list_type === "community_ranked" ?
            (
              <CommunityRankedList
                listId={id}
                items={items}
                previewByItemId={previewByItemId}
                canLike={!!user}
              />
            ) :
            (
              <>
                <ReadOnlyMobileOutline items={items} />
                <ReadOnlyOutline items={items} />
                <main className="notebook-canvas">
                  {isChecklist ?
                    (
                      <ChecklistProgress
                        done={items.filter((item) => item.checked_at).length}
                        total={items.length}
                        owner={list.owner_username}
                      />
                    ) :
                    null}
                  {items.length === 0 ?
                    <p className="empty">This list has no items yet.</p> :
                    items.map((item: ListItem) => (
                      <div
                        key={item.id}
                        id={`cell-${item.id}`}
                        className={isChecklist && item.checked_at ? "cell checked" : "cell"}
                      >
                        {isChecklist ?
                          (
                            <span
                              className="cell-check"
                              role="img"
                              aria-label={item.checked_at ? "Done" : "Not done yet"}
                              title={item.checked_at ? "Done" : "Not done yet"}
                            >
                              <Icon name={item.checked_at ? "check-square" : "square"} />
                            </span>
                          ) :
                          null}
                        <div
                          className="cell-body"
                          dangerouslySetInnerHTML={{
                            __html: previewByItemId[item.id],
                          }}
                        >
                        </div>
                      </div>
                    ))}
                </main>
              </>
            )}
        </div>
        <div className="notebook-comments">
          <section className="comments">
            <CommentBox
              listId={id}
              initialComments={comments}
              viewerId={user?.id ?? null}
              avatars={commentAvatars}
            />
          </section>
        </div>
      </Shell>,
    );
  },
};
