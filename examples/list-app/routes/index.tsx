// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The home feed: a featured list on top of a grid of list cards

import type { Context } from "@list-app/context.ts";
import { Icon } from "@list-app/icons.ts";
import {
  listFeed,
  listFeedFromFollowing,
  listItems,
  type ListSummary,
  listTrending,
  mostLikedList,
  popularTags,
  type TagCount,
  tagsForLists,
  tierListThumbnails,
} from "../db.ts";
import { fetchRepoMetadata } from "../github.ts";
import { currentUser, getDb, unreadCount } from "../helpers.ts";
import { avatarHtml } from "../avatar.ts";
import {
  NotificationBell,
  page,
  Pagination,
  publicPageUrl,
  Shell,
} from "../layout.tsx";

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

/** An item's text for the hero preview, links reduced to text. Cut by code point since Nova panics slicing past an emoji. */
function previewText(content: string): string {
  let text = content;
  for (let guard = 0; guard < 20 && text.includes("]("); guard++) {
    const open = text.split("[");
    const close = text.split("](");
    if (open.length < 2 || close.length < 2) break;
    // "before [label](url) after" to "before label after"
    const before = close[0];
    const label = before.split("[").pop() ?? "";
    const prefix = before.split("[").slice(0, -1).join("[");
    const rest = close.slice(1).join("](");
    const afterUrl = rest.split(")").slice(1).join(")");
    text = `${prefix}${label}${afterUrl}`;
  }
  const chars = Array.from(text.replaceAll("\n", " ").trim());
  return chars.length > 72 ? `${chars.slice(0, 72).join("")}…` : chars.join("");
}

interface RepoChipData {
  slug: string;
  stars: number;
}

function RepoChip({ repo }: { repo: RepoChipData; }) {
  return (
    <div className="repo-chip">
      <span>{repo.slug}</span>
      <span className="stars">
        <Icon name="star" /> {repo.stars.toLocaleString()}
      </span>
    </div>
  );
}

// The title link's ::after covers the card, so the owner link can sit above it without nesting anchors
function FeedCard(
  { list, repoChips, tags, thumbs, activity }: {
    list: ListSummary;
    repoChips: RepoChipData[];
    tags: string[];
    /** Tier lists: image ids of the best-ranked items. */
    thumbs: string[];
    /** Trending tab: activity from others this week. */
    activity?: number;
  },
) {
  return (
    <article className="feed-card">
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
        {list.forked_from_id ?
          (
            <span className="badge badge-fork">
              <Icon name="git-fork" /> fork
            </span>
          ) :
          null}
      </h3>
      <p className="desc">{list.description}</p>
      {thumbs.length > 0 ?
        (
          <div className="tier-thumbs">
            {thumbs.map((id) => <img key={id} src={`/images/${id}`} alt="" loading="lazy" />)}
          </div>
        ) :
        null}
      {repoChips.length > 0 ?
        (
          <div className="repo-chip-list">
            {repoChips.map((r) => <RepoChip key={r.slug} repo={r} />)}
          </div>
        ) :
        null}
      {/* .tag-row sits above the card's stretched title link */}
      {tags.length > 0 ?
        (
          <div className="tag-row">
            {tags.map((tag) => (
              <a
                key={tag}
                className="tag"
                href={`/t/${encodeURIComponent(tag)}`}
              >
                {tag}
              </a>
            ))}
          </div>
        ) :
        null}
      <div className="feed-card-foot">
        <span
          className={list.list_type === "community_ranked" ?
            "badge badge-ranked" :
            "badge"}
        >
          {list.list_type === "github_repos" ?
            "gh repos" :
            list.list_type === "community_ranked" ?
            "community ranked" :
            list.list_type === "packages" ?
            "packages" :
            list.list_type === "tier_list" ?
            "tier list" :
            list.list_type === "checklist" ?
            `checklist · ${list.checked_count}/${list.item_count}` :
            "generic"}
        </span>
        {activity ?
          (
            <span
              className="stat stat-trending"
              title={`${activity} ${activity === 1 ? "like, comment or copy" : "likes, comments and copies"} this week`}
            >
              <Icon name="fire" /> {activity}
            </span>
          ) :
          null}
        <span className="stat">
          <Icon name="heart" /> {list.like_count}
        </span>
        <span className="stat">
          <Icon name="chat-circle" /> {list.comment_count}
        </span>
      </div>
    </article>
  );
}

/** The most-used tags, as a browse rail above the grid. */
function TagRail({ tags }: { tags: TagCount[] }) {
  if (tags.length === 0) return null;
  return (
    <div className="tag-rail">
      <span className="eyebrow">Browse by tag</span>
      <div className="tag-row">
        {tags.map((entry) => (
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
  );
}

export const handler = {
  async GET(ctx: Context) {
    const db = getDb(ctx);
    const user = currentUser(ctx);
    const query = (ctx.query.get("q") ?? "").trim();
    const pageNumber = Number(ctx.query.get("page") ?? "1");
    // Trending by default. Following falls back to Trending when logged out; search sorts by recency
    const tabParam = ctx.query.get("tab");
    const following = user !== null && tabParam === "following";
    const newest = !following && tabParam === "new";
    const trending = !query && !following && !newest;

    // Filtering and paging happen in SQL
    const trendingResult = trending ?
      listTrending(db, { viewerId: user?.id, page: pageNumber }) :
      null;
    const result = trendingResult ??
      (following ?
        listFeedFromFollowing(db, user.id, { page: pageNumber }) :
        listFeed(db, { viewerId: user?.id, query, page: pageNumber }));
    const lists = result.items;
    const activity = new Map(
      (trendingResult?.items ?? []).map((list) => [list.id, list.recent_activity]),
    );

    // Hero only on Trending's first page: this week's hottest, else the all-time most liked
    const hottest = trendingResult && trendingResult.page === 1 &&
        (trendingResult.items[0]?.recent_activity ?? 0) > 0 ?
      trendingResult.items[0] :
      null;
    const featured = trendingResult && trendingResult.page === 1 ?
      hottest ?? mostLikedList(db, user?.id) ?? null :
      null;
    const gridLists = lists.filter((l) => l.id !== featured?.id);

    async function repoChipsFor(
      list: ListSummary,
      limit: number,
    ): Promise<RepoChipData[]> {
      if (list.list_type !== "github_repos") return [];
      const items = listItems(db, list.id).slice(0, limit);
      return await Promise.all(
        items.map(async (item) => {
          const meta = await fetchRepoMetadata(db, item.content.trim());
          return { slug: meta.slug, stars: meta.stars };
        }),
      );
    }

    const featuredItems = featured ?
      listItems(db, featured.id).slice(0, 3) :
      [];
    const githubPreviewLists = gridLists
      .filter((list) => list.list_type === "github_repos")
      .slice(0, 4);
    const gridChips = new Map<number, RepoChipData[]>(
      await Promise.all(
        githubPreviewLists.map(async (list) =>
          [list.id, await repoChipsFor(list, 2)] as const
        ),
      ),
    );

    // One query for the whole grid
    const gridTags = tagsForLists(db, gridLists.map((list) => list.id));
    // Tier list cards show their top-ranked pictures
    const gridThumbs = tierListThumbnails(
      db,
      gridLists.filter((list) => list.list_type === "tier_list").map((list) => list.id),
    );
    // Tag rail only on the unfiltered first page
    const tagRail = trending && result.page === 1 ?
      popularTags(db, user?.id, 12) :
      [];

    return page(
      ctx,
      <Shell
        title="Home"
        url={publicPageUrl(ctx)}
        meta={{
          canonicalPath: "/",
          description:
            "Discover, fork, and collaboratively rank the best lists.",
        }}
      >
        <header className="feed-topbar">
          <a className="brand" href="/">
            <Icon name="list-bullets" /> Lists
          </a>
          <form method="GET" action="/" className="feed-search">
            <Icon name="magnifying-glass" />
            <input
              type="text"
              name="q"
              placeholder="Search lists, owners…"
              value={query || undefined}
            />
          </form>
          <div className="feed-topbar-right">
            {user ?
              (
                <>
                  {/* Icon-only to keep the row narrow */}
                  <a className="icon-button" href="/lists" title="New list">
                    <Icon name="plus" />
                  </a>
                  <NotificationBell unread={unreadCount(ctx)} />
                  <a
                    className="avatar"
                    href={`/u/${encodeURIComponent(user.username)}`}
                    title={user.username}
                    dangerouslySetInnerHTML={{
                      __html: avatarHtml(user.username, 26),
                    }}
                  >
                  </a>
                </>
              ) :
              (
                <>
                  <a href="/login">
                    <Icon name="sign-in" /> Log in
                  </a>
                  <a className="button" href="/signup">Sign up</a>
                </>
              )}
          </div>
        </header>

        <div className="feed-body">
          {!query ?
            (
              <nav className="feed-tabs" aria-label="Feed">
                <a
                  className={trending ? "current" : ""}
                  aria-current={trending ? "page" : undefined}
                  href="/"
                >
                  <Icon name="trend-up" /> Trending
                </a>
                <a
                  className={newest ? "current" : ""}
                  aria-current={newest ? "page" : undefined}
                  href="/?tab=new"
                >
                  New
                </a>
                {user ?
                  (
                    <a
                      className={following ? "current" : ""}
                      aria-current={following ? "page" : undefined}
                      href="/?tab=following"
                    >
                      Following
                    </a>
                  ) :
                  null}
              </nav>
            ) :
            null}
          {following && lists.length === 0 ?
            (
              <p className="empty">
                Nothing here yet — follow someone from their profile and their
                lists will show up in this tab.
              </p>
            ) :
            null}
          {query ?
            (
              <>
                <p className="eyebrow">Search results for "{query}"</p>
                {lists.length === 0 ?
                  <p className="empty">No lists match "{query}".</p> :
                  null}
              </>
            ) :
            (
              <>
                {featured ?
                  (
                    <>
                      <p className="eyebrow">
                        {hottest ? "Hottest this week" : "Most liked"}
                      </p>
                      <article className="feed-hero">
                        <div className="feed-hero-main">
                          <h2>
                            <a
                              className="feed-card-link"
                              href={`/lists/${featured.id}`}
                            >
                              {featured.title}
                            </a>
                          </h2>
                          <p className="desc">{featured.description}</p>
                          <div className="list-card-meta">
                            <a
                              className="feed-card-owner"
                              href={`/u/${
                                encodeURIComponent(featured.owner_username)
                              }`}
                            >
                              <span
                                className="avatar"
                                dangerouslySetInnerHTML={{
                                  __html: avatarHtml(
                                    featured.owner_username,
                                    22,
                                  ),
                                }}
                              >
                              </span>
                              {featured.owner_username}
                            </a>{" "}
                            · updated {timeAgo(featured.updated_at)}
                            <span className="stat">
                              <Icon name="heart" /> {featured.like_count}
                            </span>
                            <span className="stat">
                              <Icon name="chat-circle" />{" "}
                              {featured.comment_count}
                            </span>
                          </div>
                        </div>
                        <div className="feed-hero-side">
                          {featuredItems.length === 0 ?
                            (
                              <div className="feed-cell-preview">
                                No items yet
                              </div>
                            ) :
                            featuredItems.map((item) => (
                              <div className="feed-cell-preview" key={item.id}>
                                {previewText(item.content)}
                              </div>
                            ))}
                        </div>
                      </article>
                    </>
                  ) :
                  null}
                <TagRail tags={tagRail} />
                {lists.length > 0 ?
                  (
                    <p className="eyebrow">
                      {following ?
                        "From people you follow" :
                        newest ?
                        "Newest" :
                        "Trending"}
                    </p>
                  ) :
                  null}
              </>
            )}


          {lists.length === 0 && !query ?
            (
              <p className="empty">
                No lists yet — be the first to create one.
              </p>
            ) :
            (
              <div className="feed-grid">
                {(query ? lists : gridLists).map((list) => (
                  <FeedCard
                    key={list.id}
                    list={list}
                    repoChips={gridChips.get(list.id) ?? []}
                    tags={gridTags.get(list.id) ?? []}
                    thumbs={gridThumbs.get(list.id) ?? []}
                    activity={activity.get(list.id)}
                  />
                ))}
              </div>
            )}

          <Pagination
            url={publicPageUrl(ctx)}
            page={result.page}
            totalPages={result.totalPages}
            total={result.total}
            unit="lists"
          />
        </div>
      </Shell>,
    );
  },
};
