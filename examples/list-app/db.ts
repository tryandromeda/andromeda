// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// SQLite schema and query helpers for Lists. PR diffing and merge live in ./diff.ts.

export { SqliteRateLimitStore, SqliteSessionStore } from "persei/adapters/sqlite.ts";

import { queuePush } from "./push.ts";

export interface User {
  id: number;
  username: string;
  password_hash: string;
  salt: string;
  created_at: string;
  /** Optional friendlier name; falls back to `username` when empty. */
  display_name: string;
  bio: string;
  website: string;
  github: string;
}

/** The public subset of a user, without the password hash. */
export interface PublicProfile {
  id: number;
  username: string;
  display_name: string;
  bio: string;
  website: string;
  github: string;
  created_at: string;
}

export interface ProfileStats {
  list_count: number;
  likes_received: number;
  forks_received: number;
  comment_count: number;
  follower_count: number;
  following_count: number;
}

export type ListType =
  | "generic"
  | "github_repos"
  | "community_ranked"
  | "packages"
  | "tier_list"
  | "checklist";

/** Tier list tiers, best first. Items with a NULL `tier` sit in the toolbox. */
export const TIER_KEYS = ["S", "A", "B", "C", "D", "F"] as const;
export type TierKey = typeof TIER_KEYS[number];

export function isTierKey(value: unknown): value is TierKey {
  return typeof value === "string" && (TIER_KEYS as readonly string[]).includes(value);
}

/** Max items per tier list, which also bounds image data per list. */
export const MAX_TIER_ITEMS = 150;

/** `private` lists are visible only to their owners and 404 for everyone else. See {@link getVisibleList}. */
export type ListVisibility = "public" | "private";

export interface ListRow {
  id: number;
  owner_id: number;
  title: string;
  description: string;
  list_type: ListType;
  visibility: ListVisibility;
  forked_from_id: number | null;
  root_id: number;
  created_at: string;
  updated_at: string;
}

export interface ListItem {
  id: number;
  list_id: number;
  /** Markdown for most list types, the title on a tier list. */
  content: string;
  position: number;
  origin_item_id: number | null;
  /** Tier lists only: the uploaded image (see `images`), if the item has one. */
  image_id: string | null;
  /** Tier lists only: the item's tier, or NULL in the toolbox. */
  tier: TierKey | null;
  /** Checklists only: when the item was ticked off, or NULL. */
  checked_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ListItemWithLikes extends ListItem {
  like_count: number;
  viewer_has_liked: number;
}

export interface Comment {
  id: number;
  list_id: number;
  user_id: number;
  body: string;
  /** Top-level comments have `null`; a reply points at one. Replies never nest further. */
  parent_id: number | null;
  created_at: string;
}

export type PullRequestStatus = "open" | "merged" | "closed";

export interface PullRequest {
  id: number;
  source_list_id: number;
  target_list_id: number;
  author_id: number;
  title: string;
  description: string;
  status: PullRequestStatus;
  created_at: string;
  resolved_at: string | null;
}

/**
 * Adds any of `columns` the table is missing (SQLite has no ADD COLUMN IF NOT EXISTS).
 * Not safe against concurrent runs: openDb() must finish before listen() spawns workers.
 */
function addMissingColumns(
  db: DatabaseSync,
  table: string,
  columns: Record<string, string>,
): void {
  const existing = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[])
      .map((column) => column.name),
  );
  for (const [name, definition] of Object.entries(columns)) {
    if (existing.has(name)) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  }
}

export function openDb(path: string): DatabaseSync {
  const db = new Database(path);
  db.exec("PRAGMA foreign_keys = ON");
  // Each worker opens its own connection. WAL allows concurrent readers with one writer,
  // and busy_timeout retries on lock conflicts instead of failing with SQLITE_BUSY.
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");

  db.prepare(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      created_at TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      website TEXT NOT NULL DEFAULT '',
      github TEXT NOT NULL DEFAULT ''
    )
  `).run();

  // Profile columns, added after the first deploy.
  addMissingColumns(db, "users", {
    display_name: "TEXT NOT NULL DEFAULT ''",
    bio: "TEXT NOT NULL DEFAULT ''",
    website: "TEXT NOT NULL DEFAULT ''",
    github: "TEXT NOT NULL DEFAULT ''",
  });

  db.prepare(`
    CREATE TABLE IF NOT EXISTS follows (
      follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      following_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (follower_id, following_id)
    )
  `).run();

  db.prepare(`
    CREATE INDEX IF NOT EXISTS follows_following_idx
    ON follows (following_id)
  `).run();

  db.prepare(`
    CREATE TABLE IF NOT EXISTS lists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      list_type TEXT NOT NULL DEFAULT 'generic',
      visibility TEXT NOT NULL DEFAULT 'public',
      forked_from_id INTEGER REFERENCES lists(id),
      root_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `).run();

  // Default 'public' keeps pre-existing lists visible.
  addMissingColumns(db, "lists", {
    visibility: "TEXT NOT NULL DEFAULT 'public'",
  });

  db.prepare(`
    CREATE TABLE IF NOT EXISTS list_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      list_id INTEGER NOT NULL REFERENCES lists(id),
      content TEXT NOT NULL,
      position REAL NOT NULL,
      origin_item_id INTEGER REFERENCES list_items(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `).run();

  // Tier-list columns, NULL on other list types. Order within a tier is `position`.
  addMissingColumns(db, "list_items", {
    image_id: "TEXT",
    tier: "TEXT",
  });

  // Checklists: when the item was ticked off. NULL on other list types.
  addMissingColumns(db, "list_items", {
    checked_at: "TEXT",
  });

  // Image cleanup checks usage on every delete.
  db.prepare(`
    CREATE INDEX IF NOT EXISTS list_items_image_idx ON list_items (image_id)
  `).run();

  // Uploaded images, content-addressed by SHA-256 so copies share one row.
  // Stored as base64 in SQLite, which is backed up and shared by every worker.
  db.prepare(`
    CREATE TABLE IF NOT EXISTS images (
      id TEXT PRIMARY KEY,
      mime TEXT NOT NULL,
      data TEXT NOT NULL,
      byte_size INTEGER NOT NULL,
      uploader_id INTEGER REFERENCES users (id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    )
  `).run();

  db.prepare(`
    CREATE TABLE IF NOT EXISTS item_likes (
      item_id INTEGER NOT NULL REFERENCES list_items(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (item_id, user_id)
    )
  `).run();

  db.prepare(`
    CREATE INDEX IF NOT EXISTS item_likes_item_id_idx
    ON item_likes (item_id)
  `).run();

  db.prepare(`
    CREATE INDEX IF NOT EXISTS list_items_list_position_idx
    ON list_items (list_id, position)
  `).run();

  db.prepare(`
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      list_id INTEGER NOT NULL REFERENCES lists(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      body TEXT NOT NULL,
      parent_id INTEGER REFERENCES comments(id),
      created_at TEXT NOT NULL
    )
  `).run();

  // Replies are one level deep only.
  addMissingColumns(db, "comments", {
    parent_id: "INTEGER REFERENCES comments(id)",
  });

  db.prepare(`
    CREATE INDEX IF NOT EXISTS comments_list_created_idx
    ON comments (list_id, created_at)
  `).run();

  db.prepare(`
    CREATE INDEX IF NOT EXISTS comments_parent_idx
    ON comments (parent_id)
  `).run();

  db.prepare(`
    CREATE TABLE IF NOT EXISTS comment_likes (
      comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (comment_id, user_id)
    )
  `).run();

  db.prepare(`
    CREATE INDEX IF NOT EXISTS comment_likes_comment_id_idx
    ON comment_likes (comment_id)
  `).run();

  db.prepare(`
    CREATE TABLE IF NOT EXISTS likes (
      list_id INTEGER NOT NULL REFERENCES lists(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      PRIMARY KEY (list_id, user_id)
    )
  `).run();

  db.prepare(`
    CREATE TABLE IF NOT EXISTS pull_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_list_id INTEGER NOT NULL REFERENCES lists(id),
      target_list_id INTEGER NOT NULL REFERENCES lists(id),
      author_id INTEGER NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      resolved_at TEXT
    )
  `).run();

  db.prepare(`
    CREATE TABLE IF NOT EXISTS github_repo_cache (
      repo_slug TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    )
  `).run();

  db.prepare(`
    CREATE TABLE IF NOT EXISTS package_cache (
      identifier TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    )
  `).run();

  // The movies list type was removed, drop its table.
  db.exec("DROP TABLE IF EXISTS movie_cache");

  db.prepare(`
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      list_id INTEGER REFERENCES lists(id) ON DELETE CASCADE,
      comment_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
      read_at TEXT,
      created_at TEXT NOT NULL
    )
  `).run();

  // For the unread badge query on every page load.
  db.prepare(`
    CREATE INDEX IF NOT EXISTS notifications_user_idx
    ON notifications (user_id, read_at, created_at)
  `).run();

  // Co-owners. The creator stays in `lists.owner_id` only, and is the only one who can delete or manage owners.
  db.prepare(`
    CREATE TABLE IF NOT EXISTS list_owners (
      list_id INTEGER NOT NULL REFERENCES lists (id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      added_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (list_id, user_id)
    )
  `).run();

  // "Lists I co-own" for the My lists page.
  db.prepare(`
    CREATE INDEX IF NOT EXISTS list_owners_user_idx ON list_owners (user_id)
  `).run();

  // Tags are their own rows so "every list tagged rust" is an index lookup.
  db.prepare(`
    CREATE TABLE IF NOT EXISTS list_tags (
      list_id INTEGER NOT NULL REFERENCES lists (id) ON DELETE CASCADE,
      tag TEXT NOT NULL,
      PRIMARY KEY (list_id, tag)
    )
  `).run();

  db.prepare(`
    CREATE INDEX IF NOT EXISTS list_tags_tag_idx ON list_tags (tag)
  `).run();

  // One row per browser that turned on desktop notifications (see push.ts)
  db.prepare(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      origin TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `).run();

  db.prepare(`
    CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions (user_id)
  `).run();

  // Small app-wide values that must survive restarts, such as the VAPID key
  db.prepare(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `).run();

  return db;
}

function now(): string {
  return new Date().toISOString();
}

// --- Users -------------------------------------------------------------

export function createUser(
  db: DatabaseSync,
  username: string,
  passwordHash: string,
  salt: string,
): User {
  const created_at = now();
  const result = db
    .prepare(
      "INSERT INTO users (username, password_hash, salt, created_at) VALUES (?, ?, ?, ?)",
    )
    .run(username, passwordHash, salt, created_at);
  return {
    id: Number(result.lastInsertRowid),
    username,
    password_hash: passwordHash,
    salt,
    created_at,
    display_name: "",
    bio: "",
    website: "",
    github: "",
  };
}

/** Replaces a user's password hash after a rehash on login. Clears the legacy salt column. */
export function setPasswordHash(
  db: DatabaseSync,
  userId: number,
  passwordHash: string,
  salt: string,
): void {
  db.prepare("UPDATE users SET password_hash = ?, salt = ? WHERE id = ?")
    .run(passwordHash, salt, userId);
}

export function findUserByUsername(
  db: DatabaseSync,
  username: string,
): User | undefined {
  return db.prepare("SELECT * FROM users WHERE username = ?").get(username) as
    | User
    | undefined;
}

/**
 * Resolves typed text ("@james", " James ") to a user. Tries without the leading `@`, then as typed,
 * since some old usernames contain `@`. Falls back to a case-insensitive match only if unambiguous.
 */
export function findUserByHandle(db: DatabaseSync, typed: string): User | undefined {
  const asTyped = typed.trim();
  const stripped = asTyped.replace(/^@/, "").trim();
  const candidates = [...new Set([stripped, asTyped])].filter((name) => name !== "");
  for (const name of candidates) {
    const exact = findUserByUsername(db, name);
    if (exact) return exact;
  }
  for (const name of candidates) {
    const loose = db
      .prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE LIMIT 2")
      .all(name) as User[];
    if (loose.length === 1) return loose[0];
  }
  return undefined;
}

/** True if `username` is already registered, ignoring case. */
export function isUsernameTaken(db: DatabaseSync, username: string): boolean {
  return db
    .prepare("SELECT 1 AS taken FROM users WHERE username = ? COLLATE NOCASE LIMIT 1")
    .get(username) !== undefined;
}

export function findUserById(db: DatabaseSync, id: number): User | undefined {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(id) as
    | User
    | undefined;
}

// --- Profiles ------------------------------------------------------------

const PUBLIC_PROFILE_COLUMNS =
  "id, username, display_name, bio, website, github, created_at";

/** Resolves a batch of usernames to profiles, case-insensitively. Unknown names are skipped. */
export function findProfilesByUsernames(
  db: DatabaseSync,
  usernames: string[],
): PublicProfile[] {
  if (usernames.length === 0) return [];
  // Bounded so a comment full of mentions can't build a huge statement.
  const capped = usernames.slice(0, 20);
  const placeholders = capped.map(() => "?").join(", ");
  return db
    .prepare(
      `SELECT ${PUBLIC_PROFILE_COLUMNS} FROM users
       WHERE LOWER(username) IN (${placeholders})`,
    )
    .all(...capped.map((name) => name.toLowerCase())) as PublicProfile[];
}

export function findProfileByUsername(
  db: DatabaseSync,
  username: string,
): PublicProfile | undefined {
  return db
    .prepare(
      `SELECT ${PUBLIC_PROFILE_COLUMNS} FROM users WHERE username = ?`,
    )
    .get(username) as PublicProfile | undefined;
}

export interface ProfileEdits {
  display_name: string;
  bio: string;
  website: string;
  github: string;
}

export function updateProfile(
  db: DatabaseSync,
  userId: number,
  edits: ProfileEdits,
): void {
  db.prepare(
    `UPDATE users SET display_name = ?, bio = ?, website = ?, github = ?
     WHERE id = ?`,
  ).run(edits.display_name, edits.bio, edits.website, edits.github, userId);
}

/** Counts for a profile page, filtered by what `viewerId` can see so private lists aren't disclosed. */
export function getProfileStats(
  db: DatabaseSync,
  userId: number,
  viewerId?: number,
): ProfileStats {
  const viewer = viewerId ?? -1;
  const listCount = db
    .prepare(
      `SELECT COUNT(*) AS n FROM lists
       WHERE lists.owner_id = ? AND ${VISIBLE_TO_VIEWER}`,
    )
    .get(userId, viewer) as { n: number };
  const likes = db
    .prepare(
      `SELECT COUNT(*) AS n FROM likes
       JOIN lists ON lists.id = likes.list_id
       WHERE lists.owner_id = ? AND ${VISIBLE_TO_VIEWER}`,
    )
    .get(userId, viewer) as { n: number };
  // Both the forked list and the fork must be visible.
  const forks = db
    .prepare(
      `SELECT COUNT(*) AS n FROM lists AS forks
       JOIN lists ON lists.id = forks.forked_from_id
       WHERE lists.owner_id = ? AND ${VISIBLE_TO_VIEWER}
         AND ${visibleToViewer("forks")}`,
    )
    .get(userId, viewer, viewer) as { n: number };
  const comments = db
    .prepare(
      `SELECT COUNT(*) AS n FROM comments
       JOIN lists ON lists.id = comments.list_id
       WHERE comments.user_id = ? AND ${VISIBLE_TO_VIEWER}`,
    )
    .get(userId, viewer) as { n: number };
  const followers = db
    .prepare("SELECT COUNT(*) AS n FROM follows WHERE following_id = ?")
    .get(userId) as { n: number };
  const following = db
    .prepare("SELECT COUNT(*) AS n FROM follows WHERE follower_id = ?")
    .get(userId) as { n: number };

  return {
    list_count: listCount.n,
    likes_received: likes.n,
    forks_received: forks.n,
    comment_count: comments.n,
    follower_count: followers.n,
    following_count: following.n,
  };
}

// --- Notifications -------------------------------------------------------

/** Notification kind. Unknown kinds render with a generic sentence. */
export type NotificationKind =
  | "follow"
  | "list_like"
  | "comment"
  | "reply"
  | "comment_like"
  | "fork"
  | "pull_request"
  | "mention"
  | "owner_added";

export interface NotificationRow {
  id: number;
  user_id: number;
  actor_id: number;
  kind: NotificationKind;
  list_id: number | null;
  comment_id: number | null;
  read_at: string | null;
  created_at: string;
}

export interface NotificationWithContext extends NotificationRow {
  actor_username: string;
  list_title: string | null;
  /** Null when the list has since been deleted or is no longer visible. */
  list_visible: number;
  comment_body: string | null;
}

/** Records that `actorId` did something to `userId`. No-op when they're the same person. */
export function notify(
  db: DatabaseSync,
  userId: number,
  actorId: number,
  kind: NotificationKind,
  refs: { listId?: number | null; commentId?: number | null } = {},
): void {
  if (userId === actorId) return;
  const result = db.prepare(
    `INSERT INTO notifications (user_id, actor_id, kind, list_id, comment_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(userId, actorId, kind, refs.listId ?? null, refs.commentId ?? null, now());
  queuePush(db, Number(result.lastInsertRowid));
}

/** Undoes an unread {@link notify} after an unlike or unfollow. */
export function unnotify(
  db: DatabaseSync,
  userId: number,
  actorId: number,
  kind: NotificationKind,
  refs: { listId?: number | null; commentId?: number | null } = {},
): void {
  db.prepare(
    `DELETE FROM notifications
     WHERE user_id = ? AND actor_id = ? AND kind = ? AND read_at IS NULL
       AND list_id IS ? AND comment_id IS ?`,
  ).run(userId, actorId, kind, refs.listId ?? null, refs.commentId ?? null);
}

export function countUnreadNotifications(
  db: DatabaseSync,
  userId: number,
): number {
  const row = db
    .prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL",
    )
    .get(userId) as { n: number };
  return row.n;
}

export function listNotifications(
  db: DatabaseSync,
  userId: number,
  options: PageOptions = {},
): Paged<NotificationWithContext> {
  const { page: requested, pageSize } = normalizePage({
    pageSize: 30,
    ...options,
  });
  const total = db
    .prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?")
    .get(userId) as { n: number };
  const { page, totalPages, offset } = clampToTotal(requested, pageSize, total.n);

  // Join the list for its title and to check it's still visible to the recipient.
  const items = db
    .prepare(
      `SELECT notifications.*,
         actors.username AS actor_username,
         lists.title AS list_title,
         CASE WHEN lists.id IS NULL THEN 0
              WHEN ${VISIBLE_TO_VIEWER} THEN 1
              ELSE 0 END AS list_visible,
         comments.body AS comment_body
       FROM notifications
       JOIN users AS actors ON actors.id = notifications.actor_id
       LEFT JOIN lists ON lists.id = notifications.list_id
       LEFT JOIN comments ON comments.id = notifications.comment_id
       WHERE notifications.user_id = ?
       ORDER BY notifications.created_at DESC, notifications.id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(userId, userId, pageSize, offset) as NotificationWithContext[];

  return toPaged(items, total.n, page, pageSize, totalPages);
}

export function markNotificationsRead(db: DatabaseSync, userId: number): void {
  db.prepare(
    "UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL",
  ).run(now(), userId);
}

// --- Follows -------------------------------------------------------------

export function follow(
  db: DatabaseSync,
  followerId: number,
  followingId: number,
): void {
  if (followerId === followingId) return;
  db.prepare(
    "INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)",
  ).run(followerId, followingId, now());
}

export function unfollow(
  db: DatabaseSync,
  followerId: number,
  followingId: number,
): void {
  db.prepare("DELETE FROM follows WHERE follower_id = ? AND following_id = ?")
    .run(followerId, followingId);
}

/** A profile in a follower/following listing, plus whether the viewer follows them. */
export interface FollowListEntry extends PublicProfile {
  /** 1 when `viewerId` already follows this person. */
  viewer_follows: number;
}

/**
 * Shared query for both directions. `subject` is the column for the person whose list is read,
 * `other` the one resolved to a profile.
 */
function followList(
  db: DatabaseSync,
  userId: number,
  viewerId: number | undefined,
  subject: "follower_id" | "following_id",
  other: "follower_id" | "following_id",
  options: PageOptions,
): Paged<FollowListEntry> {
  const { page: requested, pageSize } = normalizePage({
    pageSize: 30,
    ...options,
  });
  const total = db
    .prepare(`SELECT COUNT(*) AS n FROM follows WHERE ${subject} = ?`)
    .get(userId) as { n: number };
  const { page, totalPages, offset } = clampToTotal(requested, pageSize, total.n);

  const items = db
    .prepare(
      `SELECT users.id, users.username, users.display_name, users.bio,
              users.website, users.github, users.created_at,
              CASE WHEN viewer.follower_id IS NULL THEN 0 ELSE 1 END AS viewer_follows
       FROM follows
       JOIN users ON users.id = follows.${other}
       LEFT JOIN follows AS viewer
         ON viewer.following_id = users.id AND viewer.follower_id = ?
       WHERE follows.${subject} = ?
       ORDER BY follows.created_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(viewerId ?? -1, userId, pageSize, offset) as FollowListEntry[];

  return toPaged(items, total.n, page, pageSize, totalPages);
}

/** People who follow `userId`, newest first. */
export function listFollowers(
  db: DatabaseSync,
  userId: number,
  viewerId?: number,
  options: PageOptions = {},
): Paged<FollowListEntry> {
  return followList(db, userId, viewerId, "following_id", "follower_id", options);
}

/** People `userId` follows, newest first. */
export function listFollowing(
  db: DatabaseSync,
  userId: number,
  viewerId?: number,
  options: PageOptions = {},
): Paged<FollowListEntry> {
  return followList(db, userId, viewerId, "follower_id", "following_id", options);
}

export function isFollowing(
  db: DatabaseSync,
  followerId: number,
  followingId: number,
): boolean {
  return db
    .prepare(
      "SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?",
    )
    .get(followerId, followingId) !== undefined;
}

// --- Lists ---------------------------------------------------------------

export interface ListSummary extends ListRow {
  owner_username: string;
  like_count: number;
  comment_count: number;
  item_count: number;
  /** Items ticked off (checklists only). */
  checked_count: number;
}

const LIST_SUMMARY_SELECT = `
  SELECT
    lists.*,
    users.username AS owner_username,
    (SELECT COUNT(*) FROM likes WHERE likes.list_id = lists.id) AS like_count,
    (SELECT COUNT(*) FROM comments WHERE comments.list_id = lists.id) AS comment_count,
    (SELECT COUNT(*) FROM list_items WHERE list_items.list_id = lists.id) AS item_count,
    (SELECT COUNT(*) FROM list_items
      WHERE list_items.list_id = lists.id AND list_items.checked_at IS NOT NULL) AS checked_count
  FROM lists
  JOIN users ON users.id = lists.owner_id
`;

/**
 * True when `?` (the viewer's id) is the list's creator or a co-owner.
 * Binds the viewer exactly once, so callers of {@link VISIBLE_TO_VIEWER} keep the same parameters.
 */
function ownedByViewer(alias: string): string {
  return `? IN (
    SELECT ${alias}.owner_id
    UNION ALL
    SELECT list_owners.user_id FROM list_owners WHERE list_owners.list_id = ${alias}.id
  )`;
}

/** {@link VISIBLE_TO_VIEWER} for a table alias other than `lists`. */
function visibleToViewer(alias: string): string {
  return `(${alias}.visibility = 'public' OR ${ownedByViewer(alias)})`;
}

// Every list-reading query uses this. `?` is the viewer's id, -1 when logged out.
const VISIBLE_TO_VIEWER = visibleToViewer("lists");

// --- Pagination ----------------------------------------------------------

export interface PageOptions {
  /** 1-based. Out-of-range values are clamped rather than erroring. */
  page?: number;
  pageSize?: number;
}

export interface Paged<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

const DEFAULT_PAGE_SIZE = 24;
// Page size is user-supplied, so cap it.
const MAX_PAGE_SIZE = 100;

function normalizePage(options: PageOptions) {
  const requestedSize = Math.floor(options.pageSize ?? DEFAULT_PAGE_SIZE);
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Number.isFinite(requestedSize) ? requestedSize : DEFAULT_PAGE_SIZE),
  );
  const requestedPage = Math.floor(options.page ?? 1);
  const page = Math.max(1, Number.isFinite(requestedPage) ? requestedPage : 1);
  return { page, pageSize, offset: (page - 1) * pageSize };
}

/** Clamps a requested page to the last real page, given the row count. */
function clampToTotal(page: number, pageSize: number, total: number) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const clamped = Math.min(page, totalPages);
  return { page: clamped, totalPages, offset: (clamped - 1) * pageSize };
}

function toPaged<T>(
  items: T[],
  total: number,
  page: number,
  pageSize: number,
  totalPages: number,
): Paged<T> {
  return { items, page, pageSize, total, totalPages };
}

/** Escapes `%` and `_` for `LIKE ... ESCAPE '\'`. */
function likeTerm(query: string): string {
  const escaped = query
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_");
  return `%${escaped}%`;
}

const FEED_SEARCH = `(
  lists.title LIKE ? ESCAPE '\\'
  OR lists.description LIKE ? ESCAPE '\\'
  OR users.username LIKE ? ESCAPE '\\'
)`;

export interface FeedOptions extends PageOptions {
  viewerId?: number;
  /** Empty/absent matches everything. */
  query?: string;
}

/** The public feed, filtered and paged in SQL. */
export function listFeed(
  db: DatabaseSync,
  options: FeedOptions = {},
): Paged<ListSummary> {
  const { page: requested, pageSize } = normalizePage(options);
  const viewer = options.viewerId ?? -1;
  const term = likeTerm((options.query ?? "").trim());
  const where = `WHERE ${VISIBLE_TO_VIEWER} AND ${FEED_SEARCH}`;
  const filterParams = [viewer, term, term, term];

  const total = db
    .prepare(
      `SELECT COUNT(*) AS n FROM lists
       JOIN users ON users.id = lists.owner_id ${where}`,
    )
    .get(...filterParams) as { n: number };
  const { page, totalPages, offset } = clampToTotal(requested, pageSize, total.n);
  const items = db
    .prepare(
      `${LIST_SUMMARY_SELECT} ${where}
       ORDER BY lists.updated_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...filterParams, pageSize, offset) as ListSummary[];

  return toPaged(items, total.n, page, pageSize, totalPages);
}

/** The most-liked visible list across all pages, for the feed's hero slot. */
export function mostLikedList(
  db: DatabaseSync,
  viewerId?: number,
): ListSummary | undefined {
  return db
    .prepare(
      `${LIST_SUMMARY_SELECT} WHERE ${VISIBLE_TO_VIEWER}
       ORDER BY like_count DESC, lists.updated_at DESC LIMIT 1`,
    )
    .get(viewerId ?? -1) as ListSummary | undefined;
}

export interface TrendingSummary extends ListSummary {
  /** Likes, comments and copies by other people in the last 7 days. */
  recent_activity: number;
}

/** How far back trending looks. */
const TRENDING_WINDOW_DAYS = 14;

/**
 * Every visible list, hottest first: recent copies, comments and likes (in that weight order),
 * each divided by `1 + age_in_days / 2`. Lists with no recent activity follow, newest first.
 * Hyperbolic decay since SQLite's `pow()` isn't always compiled in. Owners' own activity doesn't count.
 */
export function listTrending(
  db: DatabaseSync,
  options: { viewerId?: number } & PageOptions = {},
): Paged<TrendingSummary> {
  const { page: requested, pageSize } = normalizePage(options);
  const viewer = options.viewerId ?? -1;
  const since = new Date(Date.now() - TRENDING_WINDOW_DAYS * 86_400_000).toISOString();
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const notAnOwner = (userColumn: string, listColumn: string) =>
    `${userColumn} NOT IN (
       SELECT owner_id FROM lists AS owned WHERE owned.id = ${listColumn}
       UNION ALL
       SELECT user_id FROM list_owners WHERE list_owners.list_id = ${listColumn}
     )`;
  const scores = `
    WITH events AS (
      SELECT likes.list_id AS list_id, likes.created_at AS at, 1.0 AS weight
        FROM likes
        WHERE likes.created_at >= ? AND ${notAnOwner("likes.user_id", "likes.list_id")}
      UNION ALL
      SELECT comments.list_id, comments.created_at, 2.0
        FROM comments
        WHERE comments.created_at >= ? AND ${notAnOwner("comments.user_id", "comments.list_id")}
      UNION ALL
      SELECT copies.forked_from_id, copies.created_at, 3.0
        FROM lists AS copies
        WHERE copies.forked_from_id IS NOT NULL AND copies.created_at >= ?
          AND ${notAnOwner("copies.owner_id", "copies.forked_from_id")}
    ),
    scores AS (
      SELECT
        list_id,
        SUM(weight / (1.0 + (julianday('now') - julianday(at)) / 2.0)) AS score,
        SUM(CASE WHEN at >= ? THEN 1 ELSE 0 END) AS recent_activity
      FROM events
      GROUP BY list_id
    )`;
  const scoreParams = [since, since, since, weekAgo];

  const total = db
    .prepare(`SELECT COUNT(*) AS n FROM lists WHERE ${VISIBLE_TO_VIEWER}`)
    .get(viewer) as { n: number };
  const { page, totalPages, offset } = clampToTotal(requested, pageSize, total.n);
  const items = db
    .prepare(
      `${scores}
       SELECT summary.*, COALESCE(scores.recent_activity, 0) AS recent_activity
       FROM (${LIST_SUMMARY_SELECT} WHERE ${VISIBLE_TO_VIEWER}) AS summary
       LEFT JOIN scores ON scores.list_id = summary.id
       ORDER BY COALESCE(scores.score, 0) DESC, summary.updated_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...scoreParams, viewer, pageSize, offset) as TrendingSummary[];

  return toPaged(items, total.n, page, pageSize, totalPages);
}

/** The feed narrowed to lists owned by people `viewerId` follows. */
export function listFeedFromFollowing(
  db: DatabaseSync,
  viewerId: number,
  options: PageOptions = {},
): Paged<ListSummary> {
  const { page: requested, pageSize } = normalizePage(options);
  const where = `JOIN follows ON follows.following_id = lists.owner_id
     WHERE follows.follower_id = ? AND ${VISIBLE_TO_VIEWER}`;

  const total = db
    .prepare(
      `SELECT COUNT(*) AS n FROM lists
       JOIN users ON users.id = lists.owner_id ${where}`,
    )
    .get(viewerId, viewerId) as { n: number };
  const { page, totalPages, offset } = clampToTotal(requested, pageSize, total.n);
  const items = db
    .prepare(
      `${LIST_SUMMARY_SELECT} ${where}
       ORDER BY lists.updated_at DESC LIMIT ? OFFSET ?`,
    )
    .all(viewerId, viewerId, pageSize, offset) as ListSummary[];

  return toPaged(items, total.n, page, pageSize, totalPages);
}

export function listsByOwner(
  db: DatabaseSync,
  ownerId: number,
  viewerId?: number,
  options: PageOptions & {
    /** Also include co-owned lists (My lists page, not public profiles). */
    includeCoOwned?: boolean;
  } = {},
): Paged<ListSummary> {
  const { page: requested, pageSize } = normalizePage(options);
  const viewer = viewerId ?? -1;
  // Exactly one `?` for the owner in both modes.
  const owned = options.includeCoOwned ?
    `? IN (SELECT lists.owner_id UNION ALL
           SELECT list_owners.user_id FROM list_owners WHERE list_owners.list_id = lists.id)` :
    `lists.owner_id = ?`;
  const where = `WHERE ${owned} AND ${VISIBLE_TO_VIEWER}`;

  const total = db
    .prepare(
      `SELECT COUNT(*) AS n FROM lists
       JOIN users ON users.id = lists.owner_id ${where}`,
    )
    .get(ownerId, viewer) as { n: number };
  const { page, totalPages, offset } = clampToTotal(requested, pageSize, total.n);
  const items = db
    .prepare(
      `${LIST_SUMMARY_SELECT} ${where}
       ORDER BY lists.updated_at DESC LIMIT ? OFFSET ?`,
    )
    .all(ownerId, viewer, pageSize, offset) as ListSummary[];

  return toPaged(items, total.n, page, pageSize, totalPages);
}

// No unfiltered `getList`: routes read through getVisibleList.

/** The list, if `viewerId` may see it. */
export function getVisibleList(
  db: DatabaseSync,
  id: number,
  viewerId?: number,
): ListSummary | undefined {
  return db
    .prepare(`${LIST_SUMMARY_SELECT} WHERE lists.id = ? AND ${VISIBLE_TO_VIEWER}`)
    .get(id, viewerId ?? -1) as ListSummary | undefined;
}

// --- Owners --------------------------------------------------------------

/** Max co-owners per list, not counting the creator. */
export const MAX_CO_OWNERS = 20;

/**
 * A user's relationship to a list.
 * - `creator`: `lists.owner_id`. Can also delete, change visibility and manage co-owners.
 * - `owner`: a co-owner. Can see and edit the list directly, and leave.
 * - `null`: everyone else, who can propose changes via a fork.
 */
export type ListRole = "creator" | "owner" | null;

export function listRole(
  db: DatabaseSync,
  list: { id: number; owner_id: number },
  userId: number | undefined | null,
): ListRole {
  if (userId === undefined || userId === null) return null;
  if (userId === list.owner_id) return "creator";
  const row = db
    .prepare("SELECT 1 AS ok FROM list_owners WHERE list_id = ? AND user_id = ?")
    .get(list.id, userId) as { ok: number } | undefined;
  return row ? "owner" : null;
}

/** Whether `userId` may edit the list directly. Every write route checks this. */
export function canEditList(
  db: DatabaseSync,
  list: { id: number; owner_id: number },
  userId: number | undefined | null,
): boolean {
  return listRole(db, list, userId) !== null;
}

export interface CoOwner {
  user_id: number;
  username: string;
  display_name: string;
  created_at: string;
}

/** Co-owners of `listId` (not including the creator), oldest first. */
export function listCoOwners(db: DatabaseSync, listId: number): CoOwner[] {
  return db
    .prepare(
      `SELECT users.id AS user_id, users.username, users.display_name,
              list_owners.created_at
       FROM list_owners
       JOIN users ON users.id = list_owners.user_id
       WHERE list_owners.list_id = ?
       ORDER BY list_owners.created_at, users.username`,
    )
    .all(listId) as CoOwner[];
}

/** Everyone who owns the list, creator first, for notifications. */
export function listOwnerIds(
  db: DatabaseSync,
  list: { id: number; owner_id: number },
): number[] {
  const rows = db
    .prepare("SELECT user_id FROM list_owners WHERE list_id = ?")
    .all(list.id) as { user_id: number }[];
  return [list.owner_id, ...rows.map((row) => row.user_id)];
}

export type AddOwnerResult =
  | { ok: true; user: { id: number; username: string } }
  | { ok: false; error: string };

/** Adds `username` as a co-owner of `list`. Returns a reason for expected failures instead of throwing. */
export function addListOwner(
  db: DatabaseSync,
  list: { id: number; owner_id: number },
  username: string,
  addedBy: number,
): AddOwnerResult {
  const user = findUserByHandle(db, username);
  if (!user) {
    // Named without the "@" so it doesn't look like the "@" was the problem.
    const name = username.trim().replace(/^@/, "").trim();
    if (!name) return { ok: false, error: "Enter a username." };
    const sameExceptCase = db
      .prepare("SELECT COUNT(*) AS n FROM users WHERE username = ? COLLATE NOCASE")
      .get(name) as { n: number };
    return {
      ok: false,
      error: sameExceptCase.n > 1 ?
        `More than one account matches "${name}" — type the username with its exact capitalisation.` :
        `No one is signed up as "${name}". Check the spelling — they need an account before they can be added.`,
    };
  }
  if (user.id === list.owner_id) {
    return { ok: false, error: `${user.username} created this list.` };
  }
  if (listRole(db, list, user.id) === "owner") {
    return { ok: false, error: `${user.username} is already an owner.` };
  }
  const count = db
    .prepare("SELECT COUNT(*) AS n FROM list_owners WHERE list_id = ?")
    .get(list.id) as { n: number };
  if (count.n >= MAX_CO_OWNERS) {
    return { ok: false, error: `A list can have at most ${MAX_CO_OWNERS} co-owners.` };
  }
  db.prepare(
    `INSERT INTO list_owners (list_id, user_id, added_by, created_at)
     VALUES (?, ?, ?, ?)`,
  ).run(list.id, user.id, addedBy, now());
  return { ok: true, user: { id: user.id, username: user.username } };
}

/** Removes a co-owner. A no-op for the creator, who isn't stored here. */
export function removeListOwner(
  db: DatabaseSync,
  listId: number,
  userId: number,
): void {
  db.prepare("DELETE FROM list_owners WHERE list_id = ? AND user_id = ?")
    .run(listId, userId);
}

export function setListVisibility(
  db: DatabaseSync,
  id: number,
  visibility: ListVisibility,
): void {
  db.prepare("UPDATE lists SET visibility = ?, updated_at = ? WHERE id = ?")
    .run(visibility, now(), id);
}

export function forksOfList(
  db: DatabaseSync,
  listId: number,
  viewerId?: number,
): ListSummary[] {
  return db
    .prepare(
      `${LIST_SUMMARY_SELECT} WHERE lists.forked_from_id = ? AND ${VISIBLE_TO_VIEWER}
       ORDER BY lists.created_at DESC`,
    )
    .all(listId, viewerId ?? -1) as ListSummary[];
}

/** The fork of `sourceListId` owned by `ownerId`, if any. */
export function findUserForkOf(
  db: DatabaseSync,
  sourceListId: number,
  ownerId: number,
): ListRow | undefined {
  return db
    .prepare("SELECT * FROM lists WHERE forked_from_id = ? AND owner_id = ?")
    .get(sourceListId, ownerId) as ListRow | undefined;
}

/**
 * Deletes a list and everything scoped to it. Forks of it belong to other users,
 * so they are orphaned (lineage cleared) rather than deleted.
 */
export function deleteList(db: DatabaseSync, id: number): void {
  // One transaction, so a failed DELETE leaves everything in place.
  db.exec("BEGIN");
  try {
    db.prepare(
      "DELETE FROM pull_requests WHERE source_list_id = ? OR target_list_id = ?",
    ).run(id, id);
    db.prepare("DELETE FROM likes WHERE list_id = ?").run(id);
    db.prepare("DELETE FROM comments WHERE list_id = ?").run(id);
    // Orphan forks' item lineage too, or the foreign key blocks the delete.
    db.prepare(
      `UPDATE list_items SET origin_item_id = NULL
       WHERE origin_item_id IN (SELECT id FROM list_items WHERE list_id = ?)`,
    ).run(id);
    db.prepare("DELETE FROM list_items WHERE list_id = ?").run(id);
    db.prepare("UPDATE lists SET forked_from_id = NULL WHERE forked_from_id = ?")
      .run(id);
    db.prepare("DELETE FROM lists WHERE id = ?").run(id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// --- Tags ----------------------------------------------------------------

/** Max tag length. */
export const MAX_TAG_LENGTH = 24;

/** Max tags per list. */
export const MAX_TAGS_PER_LIST = 8;

/**
 * Canonical form of a user-typed tag, or null if nothing usable is left.
 * Lowercased, leading `#` stripped, whitespace to `-` so it round-trips through `/t/:tag`.
 */
export function normalizeTag(raw: string): string | null {
  let tag = raw.trim().toLowerCase();
  while (tag.startsWith("#")) tag = tag.slice(1).trim();
  // Anything but letters, digits, `-` and `_` collapses to `-`. Code-point loop since Nova's
  // regex replace has no capture refs and uses byte offsets.
  let out = "";
  for (const ch of Array.from(tag)) {
    const ok = (ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9") ||
      ch === "-" || ch === "_";
    if (ok) {
      out += ch;
    } else if (!out.endsWith("-")) {
      out += "-";
    }
  }
  while (out.startsWith("-")) out = out.slice(1);
  while (out.endsWith("-")) out = out.slice(0, -1);
  if (out === "") return null;
  return Array.from(out).slice(0, MAX_TAG_LENGTH).join("");
}

/**
 * Parses a form's tags field (commas, spaces or newlines) into canonical tags.
 * Deduplicated and capped at {@link MAX_TAGS_PER_LIST}; extras are dropped.
 */
export function parseTags(input: string): string[] {
  const tags: string[] = [];
  for (const piece of input.split(/[,\n]+/)) {
    for (const word of piece.trim().split(/\s+/)) {
      const tag = normalizeTag(word);
      if (tag === null || tags.includes(tag)) continue;
      tags.push(tag);
      if (tags.length >= MAX_TAGS_PER_LIST) return tags;
    }
  }
  return tags;
}

/** Every tag on `listId`, alphabetical. */
export function getListTags(db: DatabaseSync, listId: number): string[] {
  const rows = db
    .prepare("SELECT tag FROM list_tags WHERE list_id = ? ORDER BY tag")
    .all(listId) as { tag: string }[];
  return rows.map((row) => row.tag);
}

/** Replaces `listId`'s tags with `tags`, in one transaction. */
export function setListTags(
  db: DatabaseSync,
  listId: number,
  tags: string[],
): void {
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM list_tags WHERE list_id = ?").run(listId);
    const insert = db.prepare(
      "INSERT OR IGNORE INTO list_tags (list_id, tag) VALUES (?, ?)",
    );
    for (const tag of tags.slice(0, MAX_TAGS_PER_LIST)) {
      insert.run(listId, tag);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Tags for many lists at once, keyed by list id. */
export function tagsForLists(
  db: DatabaseSync,
  listIds: number[],
): Map<number, string[]> {
  const byList = new Map<number, string[]>();
  if (listIds.length === 0) return byList;
  const placeholders = listIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT list_id, tag FROM list_tags
       WHERE list_id IN (${placeholders}) ORDER BY tag`,
    )
    .all(...listIds) as { list_id: number; tag: string }[];
  for (const row of rows) {
    const existing = byList.get(row.list_id);
    if (existing === undefined) {
      byList.set(row.list_id, [row.tag]);
    } else {
      existing.push(row.tag);
    }
  }
  return byList;
}

/** Visible lists carrying `tag`, paged. */
export function listsByTag(
  db: DatabaseSync,
  tag: string,
  options: PageOptions & { viewerId?: number } = {},
): Paged<ListSummary> {
  const { page: requested, pageSize } = normalizePage(options);
  const viewer = options.viewerId ?? -1;
  const where = `WHERE ${VISIBLE_TO_VIEWER}
    AND EXISTS (SELECT 1 FROM list_tags WHERE list_tags.list_id = lists.id AND list_tags.tag = ?)`;
  const params = [viewer, tag];

  const total = db
    .prepare(
      `SELECT COUNT(*) AS n FROM lists
       JOIN users ON users.id = lists.owner_id ${where}`,
    )
    .get(...params) as { n: number };
  const { page, totalPages, offset } = clampToTotal(requested, pageSize, total.n);
  const items = db
    .prepare(
      `${LIST_SUMMARY_SELECT} ${where}
       ORDER BY lists.updated_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, offset) as ListSummary[];

  return toPaged(items, total.n, page, pageSize, totalPages);
}

export interface TagCount {
  tag: string;
  list_count: number;
}

/** The most-used tags on lists the viewer can see, for a browse rail. */
export function popularTags(
  db: DatabaseSync,
  viewerId?: number,
  limit = 20,
): TagCount[] {
  return db
    .prepare(
      `SELECT list_tags.tag AS tag, COUNT(*) AS list_count
       FROM list_tags
       JOIN lists ON lists.id = list_tags.list_id
       WHERE ${VISIBLE_TO_VIEWER}
       GROUP BY list_tags.tag
       ORDER BY list_count DESC, tag ASC
       LIMIT ?`,
    )
    .all(viewerId ?? -1, limit) as TagCount[];
}

export function createList(
  db: DatabaseSync,
  ownerId: number,
  title: string,
  description: string,
  listType: ListType,
  visibility: ListVisibility = "public",
): ListRow {
  const timestamp = now();
  const result = db
    .prepare(
      `INSERT INTO lists (owner_id, title, description, list_type, visibility, forked_from_id, root_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, 0, ?, ?)`,
    )
    .run(ownerId, title, description, listType, visibility, timestamp, timestamp);
  const id = Number(result.lastInsertRowid);
  // root_id points at itself for an original (non-forked) list.
  db.prepare("UPDATE lists SET root_id = ? WHERE id = ?").run(id, id);
  return {
    id,
    owner_id: ownerId,
    title,
    description,
    list_type: listType,
    visibility,
    forked_from_id: null,
    root_id: id,
    created_at: timestamp,
    updated_at: timestamp,
  };
}

/**
 * Forks `sourceListId` for `newOwnerId`, copying every item with `origin_item_id`
 * pointing at its source. That lineage is what diff.ts matches on.
 */
export function forkList(
  db: DatabaseSync,
  sourceListId: number,
  newOwnerId: number,
): ListRow {
  const source = db.prepare("SELECT * FROM lists WHERE id = ?").get(
    sourceListId,
  ) as ListRow | undefined;
  if (!source) throw new Error(`List ${sourceListId} not found`);

  const timestamp = now();
  db.exec("BEGIN");
  try {
    const result = db
      .prepare(
        `INSERT INTO lists (owner_id, title, description, list_type, visibility, forked_from_id, root_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        newOwnerId,
        source.title,
        source.description,
        source.list_type,
        // Inherit visibility so forking a private list doesn't publish it.
        source.visibility,
        source.id,
        source.root_id,
        timestamp,
        timestamp,
      );
    const newListId = Number(result.lastInsertRowid);

    // A tier list copy ("Make yours") gets every item unranked, in creation order,
    // since `position` encodes the original's ranking.
    const tierList = source.list_type === "tier_list";
    const items = db
      .prepare(
        tierList ?
          "SELECT * FROM list_items WHERE list_id = ? ORDER BY id ASC" :
          "SELECT * FROM list_items WHERE list_id = ? ORDER BY position ASC",
      )
      .all(sourceListId) as ListItem[];
    // A checklist copy starts with nothing ticked.
    const insertItem = db.prepare(
      `INSERT INTO list_items (list_id, content, position, origin_item_id, image_id, tier, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    items.forEach((item, index) => {
      insertItem.run(
        newListId,
        item.content,
        tierList ? index : item.position,
        item.id,
        item.image_id,
        tierList ? null : item.tier,
        timestamp,
        timestamp,
      );
    });

    db.exec("COMMIT");
    return {
      id: newListId,
      owner_id: newOwnerId,
      title: source.title,
      description: source.description,
      list_type: source.list_type,
      visibility: source.visibility,
      forked_from_id: source.id,
      root_id: source.root_id,
      created_at: timestamp,
      updated_at: timestamp,
    };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function touchList(db: DatabaseSync, listId: number): void {
  db.prepare("UPDATE lists SET updated_at = ? WHERE id = ?").run(now(), listId);
}

// --- List items ------------------------------------------------------------

export function listItems(
  db: DatabaseSync,
  listId: number,
  viewerUserId?: number,
): ListItemWithLikes[] {
  return db
    .prepare(
      `SELECT
         list_items.*,
         COUNT(item_likes.user_id) AS like_count,
         MAX(CASE WHEN item_likes.user_id = ? THEN 1 ELSE 0 END) AS viewer_has_liked
       FROM list_items
       JOIN lists ON lists.id = list_items.list_id
       LEFT JOIN item_likes ON item_likes.item_id = list_items.id
       WHERE list_items.list_id = ?
       GROUP BY list_items.id
       ORDER BY
         CASE WHEN lists.list_type = 'community_ranked' THEN COUNT(item_likes.user_id) END DESC,
         list_items.position ASC,
         list_items.id ASC`,
    )
    .all(viewerUserId ?? -1, listId) as ListItemWithLikes[];
}

export function getItem(db: DatabaseSync, id: number): ListItem | undefined {
  return db.prepare("SELECT * FROM list_items WHERE id = ?").get(id) as
    | ListItem
    | undefined;
}

/** Position for a new item at the end of `listId`. */
export function nextAppendPosition(db: DatabaseSync, listId: number): number {
  const row = db
    .prepare(
      "SELECT MAX(position) AS max_position FROM list_items WHERE list_id = ?",
    )
    .get(listId) as { max_position: number | null; };
  return (row.max_position ?? -1) + 1;
}

export function createItem(
  db: DatabaseSync,
  listId: number,
  content: string,
  position: number,
  /** Tier lists: image and starting tier (null = toolbox). Checklists: whether it starts ticked. */
  tierFields: { imageId?: string | null; tier?: TierKey | null; checked?: boolean } = {},
): ListItem {
  const timestamp = now();
  const imageId = tierFields.imageId ?? null;
  const tier = tierFields.tier ?? null;
  const checkedAt = tierFields.checked ? timestamp : null;
  const result = db
    .prepare(
      `INSERT INTO list_items (list_id, content, position, origin_item_id, image_id, tier, checked_at, created_at, updated_at)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
    )
    .run(listId, content, position, imageId, tier, checkedAt, timestamp, timestamp);
  touchList(db, listId);
  return {
    id: Number(result.lastInsertRowid),
    list_id: listId,
    content,
    position,
    origin_item_id: null,
    image_id: imageId,
    tier,
    checked_at: checkedAt,
    created_at: timestamp,
    updated_at: timestamp,
  };
}

// --- Images --------------------------------------------------------------

export interface ImageRow {
  id: string;
  mime: string;
  /** base64 of the image bytes. */
  data: string;
  byte_size: number;
}

/**
 * Stores an image under its content hash. Re-uploads bump `created_at`, which cleanup
 * treats as "last uploaded" so an image isn't swept before its item exists.
 */
export function saveImage(
  db: DatabaseSync,
  image: { id: string; mime: string; data: string; byteSize: number; uploaderId: number },
): void {
  db.prepare(
    `INSERT INTO images (id, mime, data, byte_size, uploader_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET created_at = excluded.created_at`,
  ).run(image.id, image.mime, image.data, image.byteSize, image.uploaderId, now());
}

/** How long an unreferenced new image is safe from cleanup. */
export const IMAGE_CLEANUP_GRACE_MS = 15 * 60_000;

/**
 * Deletes images no item references any more, and returns how many went.
 * Images are shared across items, and anything uploaded within `graceMs` is kept.
 */
export function deleteUnusedImages(
  db: DatabaseSync,
  graceMs = IMAGE_CLEANUP_GRACE_MS,
): number {
  const cutoff = new Date(Date.now() - graceMs).toISOString();
  const result = db
    .prepare(
      `DELETE FROM images
       WHERE created_at < ?
         AND NOT EXISTS (SELECT 1 FROM list_items WHERE list_items.image_id = images.id)`,
    )
    .run(cutoff);
  return Number(result.changes);
}

export function getImage(db: DatabaseSync, id: string): ImageRow | undefined {
  return db
    .prepare("SELECT id, mime, data, byte_size FROM images WHERE id = ?")
    .get(id) as ImageRow | undefined;
}

/** Up to `limit` image ids per tier list, best-ranked first, for feed-card thumbnails. */
export function tierListThumbnails(
  db: DatabaseSync,
  listIds: number[],
  limit = 5,
): Map<number, string[]> {
  const byList = new Map<number, string[]>();
  if (listIds.length === 0) return byList;
  const rank = `CASE tier ${TIER_KEYS.map((key, i) => `WHEN '${key}' THEN ${i}`).join(" ")} ELSE ${TIER_KEYS.length} END`;
  const rows = db
    .prepare(
      `SELECT list_id, image_id FROM list_items
       WHERE list_id IN (${listIds.map(() => "?").join(", ")}) AND image_id IS NOT NULL
       ORDER BY list_id, ${rank}, position, id`,
    )
    .all(...listIds) as { list_id: number; image_id: string }[];
  for (const row of rows) {
    const thumbs = byList.get(row.list_id) ?? [];
    if (thumbs.length >= limit) continue;
    thumbs.push(row.image_id);
    byList.set(row.list_id, thumbs);
  }
  return byList;
}

/** How many items a list has, for {@link MAX_TIER_ITEMS}. */
export function countItems(db: DatabaseSync, listId: number): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM list_items WHERE list_id = ?")
    .get(listId) as { n: number };
  return row.n;
}

export function updateItem(
  db: DatabaseSync,
  listId: number,
  itemId: number,
  /**
   * `tier`: undefined leaves it, null moves it to the toolbox.
   * `checked`: undefined leaves it. Re-ticking keeps the original time.
   */
  fields: { content?: string; position?: number; tier?: TierKey | null; checked?: boolean },
): ListItem | undefined {
  const existing = db
    .prepare("SELECT * FROM list_items WHERE id = ? AND list_id = ?")
    .get(itemId, listId) as ListItem | undefined;
  if (!existing) return undefined;

  const content = fields.content ?? existing.content;
  const position = fields.position ?? existing.position;
  const tier = fields.tier === undefined ? existing.tier : fields.tier;
  const timestamp = now();
  const checkedAt = fields.checked === undefined ?
    existing.checked_at :
    fields.checked ?
    existing.checked_at ?? timestamp :
    null;
  db.prepare(
    "UPDATE list_items SET content = ?, position = ?, tier = ?, checked_at = ?, updated_at = ? WHERE id = ?",
  )
    .run(content, position, tier, checkedAt, timestamp, itemId);
  touchList(db, listId);
  return { ...existing, content, position, tier, checked_at: checkedAt, updated_at: timestamp };
}

/** Clears `origin_item_id` on every fork's copy of `itemId`, so the foreign key allows deleting it. */
export function detachItemCopies(db: DatabaseSync, itemId: number): void {
  db.prepare("UPDATE list_items SET origin_item_id = NULL WHERE origin_item_id = ?")
    .run(itemId);
}

export function deleteItem(
  db: DatabaseSync,
  listId: number,
  itemId: number,
): boolean {
  // The id comes from the URL, so only touch an item that's on this list.
  const owned = db
    .prepare("SELECT 1 AS ok FROM list_items WHERE id = ? AND list_id = ?")
    .get(itemId, listId) as { ok: number } | undefined;
  if (!owned) return false;
  detachItemCopies(db, itemId);
  const result = db.prepare(
    "DELETE FROM list_items WHERE id = ? AND list_id = ?",
  ).run(itemId, listId);
  if (result.changes > 0) touchList(db, listId);
  return result.changes > 0;
}

// --- Comments --------------------------------------------------------------

export interface CommentWithAuthor extends Comment {
  username: string;
  /** Display HTML for {@link Comment.body}, filled in by callers via comment-body.ts. */
  body_html?: string;
  like_count: number;
  viewer_has_liked: number;
}

export function listComments(
  db: DatabaseSync,
  listId: number,
  viewerId?: number,
): CommentWithAuthor[] {
  return db
    .prepare(
      `SELECT comments.*, users.username AS username,
         COUNT(comment_likes.user_id) AS like_count,
         MAX(CASE WHEN comment_likes.user_id = ? THEN 1 ELSE 0 END) AS viewer_has_liked
       FROM comments
       JOIN users ON users.id = comments.user_id
       LEFT JOIN comment_likes ON comment_likes.comment_id = comments.id
       WHERE comments.list_id = ?
       GROUP BY comments.id
       ORDER BY comments.created_at ASC`,
    )
    .all(viewerId ?? -1, listId) as CommentWithAuthor[];
}

export function getComment(db: DatabaseSync, id: number): Comment | undefined {
  return db.prepare("SELECT * FROM comments WHERE id = ?").get(id) as
    | Comment
    | undefined;
}

export function addComment(
  db: DatabaseSync,
  listId: number,
  userId: number,
  body: string,
  parentId: number | null = null,
): Comment {
  const created_at = now();
  const result = db
    .prepare(
      "INSERT INTO comments (list_id, user_id, body, parent_id, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(listId, userId, body, parentId, created_at);
  return {
    id: Number(result.lastInsertRowid),
    list_id: listId,
    user_id: userId,
    body,
    parent_id: parentId,
    created_at,
  };
}

export function updateComment(db: DatabaseSync, id: number, body: string): void {
  db.prepare("UPDATE comments SET body = ? WHERE id = ?").run(body, id);
}

/**
 * Deletes a comment and, if top-level, its replies.
 * The replies' likes are cleared explicitly since ON DELETE CASCADE doesn't cover them.
 */
export function deleteComment(db: DatabaseSync, id: number): void {
  db.prepare(
    `DELETE FROM comment_likes
     WHERE comment_id IN (SELECT id FROM comments WHERE parent_id = ?)`,
  ).run(id);
  db.prepare("DELETE FROM comments WHERE parent_id = ?").run(id);
  db.prepare("DELETE FROM comments WHERE id = ?").run(id);
}

/** How many replies hang off `id`, to warn before a cascading delete. */
export function countReplies(db: DatabaseSync, id: number): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM comments WHERE parent_id = ?")
    .get(id) as { n: number };
  return row.n;
}

export function hasLikedComment(
  db: DatabaseSync,
  commentId: number,
  userId: number,
): boolean {
  return db.prepare(
    "SELECT 1 FROM comment_likes WHERE comment_id = ? AND user_id = ?",
  ).get(commentId, userId) !== undefined;
}

export function countCommentLikes(db: DatabaseSync, commentId: number): number {
  const row = db.prepare(
    "SELECT COUNT(*) AS count FROM comment_likes WHERE comment_id = ?",
  ).get(commentId) as { count: number };
  return row.count;
}

export function likeComment(
  db: DatabaseSync,
  commentId: number,
  userId: number,
): void {
  db.prepare(
    "INSERT OR IGNORE INTO comment_likes (comment_id, user_id, created_at) VALUES (?, ?, ?)",
  ).run(commentId, userId, now());
}

export function unlikeComment(
  db: DatabaseSync,
  commentId: number,
  userId: number,
): void {
  db.prepare("DELETE FROM comment_likes WHERE comment_id = ? AND user_id = ?").run(
    commentId,
    userId,
  );
}

// --- Likes -------------------------------------------------------------

export function hasLiked(
  db: DatabaseSync,
  listId: number,
  userId: number,
): boolean {
  return db.prepare("SELECT 1 FROM likes WHERE list_id = ? AND user_id = ?")
    .get(listId, userId) !== undefined;
}

export function countLikes(db: DatabaseSync, listId: number): number {
  const row = db.prepare(
    "SELECT COUNT(*) AS count FROM likes WHERE list_id = ?",
  ).get(listId) as { count: number; };
  return row.count;
}

export function like(db: DatabaseSync, listId: number, userId: number): void {
  db.prepare(
    "INSERT OR IGNORE INTO likes (list_id, user_id, created_at) VALUES (?, ?, ?)",
  ).run(listId, userId, now());
}

export function unlike(db: DatabaseSync, listId: number, userId: number): void {
  db.prepare("DELETE FROM likes WHERE list_id = ? AND user_id = ?").run(
    listId,
    userId,
  );
}

// --- Item likes --------------------------------------------------------

export function hasLikedItem(
  db: DatabaseSync,
  itemId: number,
  userId: number,
): boolean {
  return db.prepare(
    "SELECT 1 FROM item_likes WHERE item_id = ? AND user_id = ?",
  ).get(itemId, userId) !== undefined;
}

export function countItemLikes(db: DatabaseSync, itemId: number): number {
  const row = db.prepare(
    "SELECT COUNT(*) AS count FROM item_likes WHERE item_id = ?",
  ).get(itemId) as {
    count: number;
  };
  return row.count;
}

export function likeItem(
  db: DatabaseSync,
  itemId: number,
  userId: number,
): void {
  db.prepare(
    "INSERT OR IGNORE INTO item_likes (item_id, user_id, created_at) VALUES (?, ?, ?)",
  )
    .run(itemId, userId, now());
}

export function unlikeItem(
  db: DatabaseSync,
  itemId: number,
  userId: number,
): void {
  db.prepare("DELETE FROM item_likes WHERE item_id = ? AND user_id = ?").run(
    itemId,
    userId,
  );
}

// --- Pull requests -----------------------------------------------------

export function createPullRequest(
  db: DatabaseSync,
  sourceListId: number,
  targetListId: number,
  authorId: number,
  title: string,
  description: string,
): PullRequest {
  const created_at = now();
  const result = db
    .prepare(
      `INSERT INTO pull_requests (source_list_id, target_list_id, author_id, title, description, status, created_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?, NULL)`,
    )
    .run(sourceListId, targetListId, authorId, title, description, created_at);
  return {
    id: Number(result.lastInsertRowid),
    source_list_id: sourceListId,
    target_list_id: targetListId,
    author_id: authorId,
    title,
    description,
    status: "open",
    created_at,
    resolved_at: null,
  };
}

export function getPullRequest(
  db: DatabaseSync,
  id: number,
): PullRequest | undefined {
  return db.prepare("SELECT * FROM pull_requests WHERE id = ?").get(id) as
    | PullRequest
    | undefined;
}

export interface PullRequestWithAuthor extends PullRequest {
  author_username: string;
}

export function listPullRequests(
  db: DatabaseSync,
  targetListId: number,
): PullRequestWithAuthor[] {
  return db
    .prepare(
      `SELECT pull_requests.*, users.username AS author_username
       FROM pull_requests JOIN users ON users.id = pull_requests.author_id
       WHERE pull_requests.target_list_id = ? ORDER BY pull_requests.created_at DESC`,
    )
    .all(targetListId) as PullRequestWithAuthor[];
}

export function countOpenPullRequests(
  db: DatabaseSync,
  targetListId: number,
): number {
  const row = db.prepare(
    "SELECT COUNT(*) AS count FROM pull_requests WHERE target_list_id = ? AND status = 'open'",
  ).get(targetListId) as { count: number; };
  return row.count;
}

export function setPullRequestStatus(
  db: DatabaseSync,
  id: number,
  status: PullRequestStatus,
): void {
  db.prepare(
    "UPDATE pull_requests SET status = ?, resolved_at = ? WHERE id = ?",
  ).run(status, now(), id);
}

// --- GitHub repo cache ---------------------------------------------------

export interface GithubRepoCacheRow {
  repo_slug: string;
  data: string;
  fetched_at: string;
}

export function getCachedRepo(
  db: DatabaseSync,
  repoSlug: string,
): GithubRepoCacheRow | undefined {
  return db.prepare("SELECT * FROM github_repo_cache WHERE repo_slug = ?").get(
    repoSlug,
  ) as
    | GithubRepoCacheRow
    | undefined;
}

export function setCachedRepo(
  db: DatabaseSync,
  repoSlug: string,
  data: string,
): void {
  db.prepare(
    `INSERT INTO github_repo_cache (repo_slug, data, fetched_at) VALUES (?, ?, ?)
     ON CONFLICT (repo_slug) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at`,
  ).run(repoSlug, data, now());
}

// --- Package (npm/crates) cache -------------------------------------------

export interface PackageCacheRow {
  identifier: string;
  data: string;
  fetched_at: string;
}

export function getCachedPackage(
  db: DatabaseSync,
  identifier: string,
): PackageCacheRow | undefined {
  return db.prepare("SELECT * FROM package_cache WHERE identifier = ?").get(
    identifier,
  ) as PackageCacheRow | undefined;
}

export function setCachedPackage(
  db: DatabaseSync,
  identifier: string,
  data: string,
): void {
  db.prepare(
    `INSERT INTO package_cache (identifier, data, fetched_at) VALUES (?, ?, ?)
     ON CONFLICT (identifier) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at`,
  ).run(identifier, data, now());
}
