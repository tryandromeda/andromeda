// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { Icon } from "@list-app/icons.ts";
import {
  createList,
  listsByOwner,
  MAX_TAGS_PER_LIST,
  parseTags,
  setListTags,
  type ListSummary,
  type ListType,
  tagsForLists,
} from "../../db.ts";
import { currentUser, getDb, unreadCount } from "../../helpers.ts";
import { IMPORT_ERRORS, type ImportErrorCode } from "../../list-format.ts";
import { Page, page, Pagination, publicPageUrl } from "../../layout.tsx";

function importErrorMessage(code: string | null): string | null {
  if (code === null) return null;
  return IMPORT_ERRORS[code as ImportErrorCode] ?? IMPORT_ERRORS.no_items;
}

/** One <option> per list type, shared by the create and import forms. */
function ListTypeOptions() {
  return (
    <>
      <option value="generic">Generic</option>
      <option value="checklist">
        Checklist (tick items off as you go)
      </option>
      <option value="tier_list">
        Tier list (rank items with pictures from S to F)
      </option>
      <option value="community_ranked">
        Community ranked (most-liked items first)
      </option>
      <option value="github_repos">
        GitHub repos (owner/repo per item)
      </option>
      <option value="packages">
        Packages (npm/name or crates/name per item)
      </option>
    </>
  );
}

/** Form to start a list from a file or pasted text. */
function ImportForm({ error }: { error: string | null }) {
  return (
    <details className="new-list import-list" id="import" open={error !== null}>
      <summary>Import a list</summary>
      <form method="POST" action="/lists/import" className="form import-form">
        <div className="import-drop" data-import-drop>
          <Icon name="upload-simple" />
          <span className="import-drop-label">
            Drop a file here, or{" "}
            <label className="import-pick">
              choose one
              <input
                type="file"
                accept=".md,.markdown,.txt,.csv,.tsv,.json,text/plain,text/markdown,text/csv,application/json"
                data-import-file
                hidden
              />
            </label>
          </span>
          <span className="import-status" data-import-label aria-live="polite"></span>
          <span className="field-hint">
            Markdown, CSV (a Letterboxd export works), JSON, or plain text with
            one item per line. Lists exported from here import back with their
            tiers, ticks and pictures.
          </span>
        </div>
        <label>
          Or paste it
          <textarea
            name="import_text"
            rows={6}
            placeholder={"- First thing\n- Second thing\n- [x] Something already done"}
            data-import-text
          >
          </textarea>
        </label>
        <input type="hidden" name="import_hint" value="" data-import-hint />
        <input type="hidden" name="import_filename" value="" data-import-filename />
        <label>
          Title <span className="field-hint">optional — taken from the file if blank</span>
          <input type="text" name="title" autocomplete="off" />
        </label>
        <label>
          Type
          <select name="list_type">
            <option value="auto">Work it out from the file</option>
            <ListTypeOptions />
          </select>
        </label>
        <label className="checkbox-label">
          <input type="checkbox" name="private" value="1" />
          <span>Private — only you can see this list</span>
        </label>
        {error ? <p className="error" role="alert">{error}</p> : null}
        <button type="submit">
          <Icon name="upload-simple" /> Import list
        </button>
      </form>
      <script src="/public/import.js" defer></script>
    </details>
  );
}

function MyLists(
  { user, lists, tags, url, paging, unread, importError }: {
    user: { id: number; username: string; };
    lists: ListSummary[];
    /** Tags per list id, fetched for the whole page in one query. */
    tags: Map<number, string[]>;
    url: URL;
    paging: { page: number; totalPages: number; total: number };
    unread: number;
    importError: string | null;
  },
) {
  return (
    <Page
      title="My lists"
      user={user}
      url={url}
      unread={unread}
      meta={{ noIndex: true }}
    >
      <h1>My lists</h1>

      <details className="new-list" open={lists.length === 0}>
        <summary>Create a new list</summary>
        <form method="POST" action="/lists" className="form">
          <label>
            Title
            <input type="text" name="title" required autofocus />
          </label>
          <label>
            Description
            <textarea name="description" rows={2}></textarea>
          </label>
          <label>
            Type
            <select name="list_type">
              <ListTypeOptions />
            </select>
          </label>
          <label>
            Tags <span className="field-hint">optional, comma separated</span>
            <input
              type="text"
              name="tags"
              placeholder="rust, cli, learning"
              autocomplete="off"
            />
            <span className="field-hint">
              Up to {MAX_TAGS_PER_LIST}. Tags are lowercased, and spaces
              become dashes.
            </span>
          </label>
          <label className="checkbox-label">
            <input type="checkbox" name="private" value="1" />
            <span>
              Private — only you can see this list, and it stays out of the
              public feed
            </span>
          </label>
          <button type="submit">Create list</button>
        </form>
      </details>

      <ImportForm error={importError} />

      {lists.length === 0 ?
        <p className="empty">You haven't created or forked any lists yet.</p> :
        (
          <ul className="my-lists">
            {lists.map((list) => (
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
                {/* Co-owned lists show their creator and no delete button */}
                {list.owner_id !== user.id ?
                  (
                    <span className="badge" title={`Created by ${list.owner_username}`}>
                      co-owner · {list.owner_username}
                    </span>
                  ) :
                  null}
                {list.visibility === "private" ?
                  <span className="badge badge-private">
                    <Icon name="lock" /> Private
                  </span> :
                  null}
                {(tags.get(list.id) ?? []).length > 0 ?
                  (
                    <span className="tag-row">
                      {(tags.get(list.id) ?? []).map((tag) => (
                        <a
                          key={tag}
                          className="tag"
                          href={`/t/${encodeURIComponent(tag)}`}
                        >
                          {tag}
                        </a>
                      ))}
                    </span>
                  ) :
                  null}
                <span className="list-card-meta">
                  <span>
                    {list.item_count} {list.item_count === 1 ? "item" : "items"}
                  </span>
                  {/* .stat keeps icon and count together */}
                  <span className="stat">
                    <Icon name="heart" /> {list.like_count}
                  </span>
                </span>
                {list.owner_id === user.id ? (
                <form
                  method="POST"
                  action={`/lists/${list.id}/delete`}
                  className="inline-form my-lists-delete"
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
                ) : null}
              </li>
            ))}
          </ul>
        )}

      <Pagination
        url={url}
        page={paging.page}
        totalPages={paging.totalPages}
        total={paging.total}
        unit="lists"
      />
    </Page>
  );
}

export const handler = {
  GET(ctx: Context) {
    const db = getDb(ctx);
    const user = currentUser(ctx);
    const ownerParam = ctx.query.get("owner");

    // Redirect the old query-string profile URL
    if (ownerParam) {
      return ctx.redirect(`/u/${encodeURIComponent(ownerParam)}`, 301);
    }

    if (!user) return ctx.redirect("/login");
    const result = listsByOwner(db, user.id, user.id, {
      page: Number(ctx.query.get("page") ?? "1"),
      pageSize: 20,
      includeCoOwned: true,
    });
    return page(
      ctx,
      <MyLists
        user={user}
        lists={result.items}
        tags={tagsForLists(db, result.items.map((list) => list.id))}
        url={publicPageUrl(ctx)}
        paging={result}
        unread={unreadCount(ctx)}
        importError={importErrorMessage(ctx.query.get("import_error"))}
      />,
    );
  },

  async POST(ctx: Context) {
    const user = currentUser(ctx);
    if (!user) return ctx.redirect("/login");

    const form = await ctx.req.formData();
    const title = String(form.get("title") ?? "").trim();
    const description = String(form.get("description") ?? "").trim();
    const requestedType = String(form.get("list_type") ?? "generic");
    if (!title) return ctx.redirect("/lists");

    const validTypes: ListType[] = [
      "github_repos",
      "community_ranked",
      "packages",
      "tier_list",
      "checklist",
    ];
    const normalizedType: ListType =
      (validTypes as string[]).includes(requestedType)
        ? (requestedType as ListType)
        : "generic";
    const list = createList(
      getDb(ctx),
      user.id,
      title,
      description,
      normalizedType,
      form.get("private") ? "private" : "public",
    );
    // Tags are set after createList so the tag rules live in one place
    const tags = parseTags(String(form.get("tags") ?? ""));
    if (tags.length > 0) setListTags(getDb(ctx), list.id, tags);
    return ctx.redirect(`/lists/${list.id}`);
  },
};
