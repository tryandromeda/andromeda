/** @jsxImportSource preact */
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { useState } from "preact/hooks";

interface Comment {
  id: number;
  user_id: number;
  username: string;
  body: string;
  /** Server-rendered markdown with mention links. */
  body_html?: string;
  /** Only on a just-posted comment's response. */
  avatar_html?: string;
  /** null for a top-level comment; the parent's id for a reply. One level only. */
  parent_id: number | null;
  created_at: string;
  like_count: number;
  viewer_has_liked: number;
}

export interface CommentBoxProps {
  listId: number;
  initialComments: Comment[];
  viewerId: number | null;
  /** Avatar markup by username, rendered server-side. */
  avatars: Record<string, string>;
}

// Copy of routes/index.tsx's helper, since islands are bundled one file at a time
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

// Copy of ListEditor.tsx's HTML warning. A fixed tag list so "5 < 7" doesn't trip it
const HTML_TAGS = new Set([
  "a", "abbr", "article", "aside", "b", "blockquote", "br", "button", "canvas",
  "code", "col", "div", "em", "embed", "figure", "footer", "form", "h1", "h2",
  "h3", "h4", "h5", "h6", "header", "hr", "i", "iframe", "img", "input",
  "label", "li", "link", "main", "mark", "meta", "nav", "object", "ol", "p",
  "pre", "s", "script", "section", "select", "small", "span", "strong",
  "style", "sub", "sup", "svg", "table", "tbody", "td", "textarea", "tfoot",
  "th", "thead", "tr", "u", "ul", "video",
]);

const WARNING_ICON =
  `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 256 256"><path fill="currentColor" d="M236.8 188.09L149.35 36.22a24.76 24.76 0 0 0-42.7 0L19.2 188.09a23.51 23.51 0 0 0 0 23.72A24.35 24.35 0 0 0 40.55 224h174.9a24.35 24.35 0 0 0 21.33-12.19a23.51 23.51 0 0 0 .02-23.72M120 104a8 8 0 0 1 16 0v40a8 8 0 0 1-16 0Zm8 88a12 12 0 1 1 12-12a12 12 0 0 1-12 12"/></svg>`;

function isAsciiAlnum(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") ||
    (ch >= "0" && ch <= "9");
}

/** True if `text` will render a literal tag. Scans code points since Nova regex indices are byte offsets. */
function looksLikeHtml(text: string): boolean {
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== "<") continue;
    // `<!-- ... -->` counts too
    if (chars[i + 1] === "!" && chars[i + 2] === "-" && chars[i + 3] === "-") {
      return true;
    }
    let j = chars[i + 1] === "/" ? i + 2 : i + 1;
    let name = "";
    while (j < chars.length && isAsciiAlnum(chars[j])) {
      name += chars[j];
      j++;
    }
    if (name === "" || !HTML_TAGS.has(name.toLowerCase())) continue;
    // A real tag name ends with `>`, whitespace or `/`
    const after = chars[j];
    if (after === ">" || after === "/" || after === " " || after === "\n" ||
      after === "\t") {
      return true;
    }
  }
  return false;
}

/** Warning shown under a comment editor whose draft contains HTML. */
function HtmlWarning() {
  return (
    <p className="editor-warning">
      <span
        className="icon"
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: WARNING_ICON }}
      >
      </span>
      {/* One span so the sentence wraps as prose */}
      <span>
        HTML isn't supported here — tags are shown as plain text. Use markdown
        instead: <code>**bold**</code> <code>*italic*</code>{" "}
        <code>[text](url)</code>
      </span>
    </p>
  );
}

/** A comment body as the server rendered it. Falls back to raw text if `body_html` is missing. */
function CommentBody({ comment }: { comment: Comment }) {
  if (comment.body_html === undefined) return <p>{comment.body}</p>;
  return (
    <div
      className="comment-body"
      dangerouslySetInnerHTML={{ __html: comment.body_html }}
    >
    </div>
  );
}

async function api<T = null>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers ?? {}) },
  });
  if (!res.ok) {
    const problem = await res.json().catch(() => ({}) as { error?: string });
    throw new Error((problem as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return (res.status === 204 ? null : await res.json()) as T;
}

export default function CommentBox(
  { listId, initialComments, viewerId, avatars: initialAvatars }: CommentBoxProps,
) {
  const [comments, setComments] = useState<Comment[]>(initialComments);
  const [avatars, setAvatars] = useState<Record<string, string>>(initialAvatars);
  const [newBody, setNewBody] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draftBody, setDraftBody] = useState("");
  const [pendingLikeId, setPendingLikeId] = useState<number | null>(null);
  const [replyingTo, setReplyingTo] = useState<number | null>(null);
  const [replyBody, setReplyBody] = useState("");
  const [error, setError] = useState("");

  const post = (body: string, parentId: number | null) =>
    api<Comment>(`/lists/${listId}/comments`, {
      method: "POST",
      body: JSON.stringify({ body, parentId }),
    })
      .then((comment) => {
        // Prefer the server's avatar in case the page didn't have one
        if (comment.avatar_html && !avatars[comment.username]) {
          setAvatars((map: Record<string, string>) => ({
            ...map,
            [comment.username]: comment.avatar_html!,
          }));
        }
        setComments((list: Comment[]) => [...list, comment]);
        setError("");
        return comment;
      });

  const submit = (event: { preventDefault(): void }) => {
    event.preventDefault();
    const body = newBody.trim();
    if (!body) return;
    post(body, null)
      .then(() => setNewBody(""))
      .catch((err: Error) => setError(err.message));
  };

  const startReply = (id: number) => {
    setReplyingTo(id);
    setReplyBody("");
  };

  const cancelReply = () => {
    setReplyingTo(null);
    setReplyBody("");
  };

  const submitReply = (parentId: number) => {
    const body = replyBody.trim();
    if (!body) return;
    post(body, parentId)
      .then(() => cancelReply())
      .catch((err: Error) => setError(err.message));
  };

  const startEdit = (comment: Comment) => {
    setEditingId(comment.id);
    setDraftBody(comment.body);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraftBody("");
  };

  const commitEdit = (id: number) => {
    const body = draftBody.trim();
    if (!body) return cancelEdit();

    api<Comment>(`/api/comments/${id}`, {
      method: "PUT",
      body: JSON.stringify({ body }),
    })
      .then((updated) => {
        setComments((list: Comment[]) =>
          // Update body_html too or the old markdown keeps rendering
          list.map((c) =>
            c.id === id ?
              { ...c, body: updated.body, body_html: updated.body_html } :
              c
          )
        );
        cancelEdit();
      })
      .catch((err: Error) => setError(err.message));
  };

  const removeComment = (id: number) => {
    // Deleting a parent also deletes its replies
    const replies = comments.filter((c) => c.parent_id === id).length;
    const warning = replies === 0 ?
      "Delete this comment? This can't be undone." :
      `Delete this comment and its ${replies} ${
        replies === 1 ? "reply" : "replies"
      }? This can't be undone.`;
    if (!confirm(warning)) return;

    api(`/api/comments/${id}`, { method: "DELETE" })
      .then(() =>
        setComments((list: Comment[]) =>
          list.filter((c) => c.id !== id && c.parent_id !== id)
        )
      )
      .catch((err: Error) => setError(err.message));
  };

  const toggleLike = (comment: Comment) => {
    if (pendingLikeId !== null) return;
    setPendingLikeId(comment.id);
    api<{ liked: boolean; count: number }>(`/api/comments/${comment.id}/like`, {
      method: comment.viewer_has_liked ? "DELETE" : "POST",
    })
      .then((next) => {
        setComments((list: Comment[]) =>
          list.map((c) =>
            c.id === comment.id
              ? { ...c, viewer_has_liked: next.liked ? 1 : 0, like_count: next.count }
              : c
          )
        );
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setPendingLikeId(null));
  };

  // Server sends a flat chronological list; threading is derived here
  const topLevel = comments.filter((c: Comment) => c.parent_id === null);
  const repliesOf = (id: number) =>
    comments.filter((c: Comment) => c.parent_id === id);

  // Shared by top-level comments and replies. Replies get no Reply button (one level only)
  const renderComment = (c: Comment) => (
    <div className="comment">
      {/* Decorative, the name beside it is the real link */}
      <a
        className="comment-avatar"
        href={`/u/${encodeURIComponent(c.username)}`}
        aria-hidden="true"
        tabIndex={-1}
        dangerouslySetInnerHTML={{ __html: avatars[c.username] ?? "" }}
      >
      </a>
      <div className="comment-main">
        <a className="comment-author" href={`/u/${encodeURIComponent(c.username)}`}>
          {c.username}
        </a>{" "}
        {/* Exact time on hover */}
        <span className="timestamp" title={c.created_at}>
          {timeAgo(c.created_at)}
        </span>
        {editingId === c.id ? (
          <div className="comment-edit">
            <textarea
              rows={2}
              value={draftBody}
              onInput={(e: { target: { value: string } }) => setDraftBody(e.target.value)}
              autofocus
            >
            </textarea>
            {looksLikeHtml(draftBody) ? <HtmlWarning /> : null}
            <div className="comment-edit-actions">
              <button type="button" onClick={() => commitEdit(c.id)}>Save</button>
              <button type="button" className="button-secondary" onClick={cancelEdit}>Cancel</button>
            </div>
          </div>
        ) : (
          <CommentBody comment={c} />
        )}
        <div className="comment-actions">
          <button
            type="button"
            className={c.viewer_has_liked ? "comment-like-button liked" : "comment-like-button"}
            disabled={viewerId === null || pendingLikeId === c.id}
            onClick={() => toggleLike(c)}
          >
            ♥ {c.like_count}
          </button>
          {viewerId !== null && c.parent_id === null && replyingTo !== c.id ? (
            <button
              type="button"
              className="button-secondary"
              onClick={() => startReply(c.id)}
            >
              Reply
            </button>
          ) : null}
          {viewerId === c.user_id && editingId !== c.id ? (
            <>
              <button type="button" className="button-secondary" onClick={() => startEdit(c)}>Edit</button>
              <button type="button" className="button-secondary" onClick={() => removeComment(c.id)}>Delete</button>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );

  return (
    <div className="comment-box">
      <h2>Comments ({comments.length})</h2>
      {error ? <p className="error">{error}</p> : null}
      <ul className="comment-list">
        {topLevel.map((c) => (
          <li key={c.id}>
            {renderComment(c)}
            {repliesOf(c.id).length > 0 ?
              (
                <ul className="comment-replies">
                  {repliesOf(c.id).map((r) => <li key={r.id}>{renderComment(r)}</li>)}
                </ul>
              ) :
              null}
            {replyingTo === c.id ?
              (
                <div className="comment-reply-form">
                  <textarea
                    rows={2}
                    placeholder={`Reply to ${c.username}...`}
                    value={replyBody}
                    onInput={(e: { target: { value: string } }) =>
                      setReplyBody(e.target.value)}
                    autofocus
                  >
                  </textarea>
                  {looksLikeHtml(replyBody) ? <HtmlWarning /> : null}
                  <div className="comment-edit-actions">
                    <button type="button" onClick={() => submitReply(c.id)}>
                      Reply
                    </button>
                    <button
                      type="button"
                      className="button-secondary"
                      onClick={cancelReply}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) :
              null}
          </li>
        ))}
      </ul>
      {viewerId !== null ? (
        <form className="comment-form" onSubmit={submit}>
          <textarea
            rows={2}
            placeholder="Write a comment... (markdown supported)"
            value={newBody}
            onInput={(e: { target: { value: string } }) => setNewBody(e.target.value)}
          >
          </textarea>
          {looksLikeHtml(newBody) ? <HtmlWarning /> : null}
          <button type="submit">Post comment</button>
        </form>
      ) : (
        <p className="empty">
          <a href="/login">Log in</a> to comment.
        </p>
      )}
    </div>
  );
}
