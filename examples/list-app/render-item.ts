// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Renders one list item's preview HTML, for both SSR and the live preview endpoint.
// Markdown rendering stays server-side since markdown.ts can't be bundled into an island.

import { iconHtml } from "@list-app/icons.ts";
import { renderMarkdown } from "persei/markdown.ts";
import { type DatabaseSync, type ListType } from "./db.ts";
import {
  cachedRepoMetadata,
  fetchRepoMetadata,
  pendingRepoMetadata,
  type RepoMetadata,
} from "./github.ts";
import {
  cachedPackageMetadata,
  fetchPackageMetadata,
  type PackageMetadata,
  pendingPackageMetadata,
} from "./packages.ts";

/** True for list types whose previews need a network lookup on a cache miss. */
export function previewNeedsNetwork(listType: ListType): boolean {
  return listType === "github_repos" || listType === "packages";
}

// replaceAll with strings, not regex. Nova regex positions drift after multi-byte chars.
function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function escapeAttr(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
}

export function renderRepoCardHtml(meta: RepoMetadata): string {
  return `
    <a class="repo-card" href="${escapeAttr(meta.url)}" target="_blank" rel="noopener noreferrer">
      <div class="repo-card-slug">${iconHtml("arrow-square-out")} ${escapeHtml(meta.slug)}</div>
      ${meta.description ? `<p class="repo-card-desc">${escapeHtml(meta.description)}</p>` : ""}
      <div class="repo-card-meta">
        ${meta.language ? `<span>${escapeHtml(meta.language)}</span>` : ""}
        <span class="stat">${iconHtml("star")} ${meta.stars.toLocaleString()}</span>
        <span class="stat">${iconHtml("git-fork")} ${meta.forks.toLocaleString()}</span>
        ${meta.stale ? `<span class="stale">(cached — live data unavailable)</span>` : ""}
      </div>
    </a>`;
}

export function renderPackageCardHtml(meta: PackageMetadata): string {
  const downloadsLabel = meta.registry === "npm" ? "downloads/week" : "downloads";
  return `
    <a class="repo-card" href="${escapeAttr(meta.url)}" target="_blank" rel="noopener noreferrer">
      <div class="repo-card-slug">${iconHtml("package")} ${escapeHtml(meta.registry)}/${escapeHtml(meta.name)}</div>
      ${meta.description ? `<p class="repo-card-desc">${escapeHtml(meta.description)}</p>` : ""}
      <div class="repo-card-meta">
        ${meta.version ? `<span>v${escapeHtml(meta.version)}</span>` : ""}
        ${
    meta.downloads !== null
      ? `<span class="stat">${iconHtml("download-simple")} ${meta.downloads.toLocaleString()} ${downloadsLabel}</span>`
      : ""
  }
        ${meta.stale ? `<span class="stale">(cached — live data unavailable)</span>` : ""}
      </div>
    </a>`;
}

/** The preview for one item from cache only. `null` means nothing is cached. */
export function renderCachedItemPreviewHtml(
  db: DatabaseSync,
  listType: ListType,
  content: string,
): { html: string; fresh: boolean } | null {
  if (listType === "github_repos") {
    const hit = cachedRepoMetadata(db, content.trim());
    return hit ?
      { html: renderRepoCardHtml(hit.metadata), fresh: hit.fresh } :
      null;
  }
  if (listType === "packages") {
    const hit = cachedPackageMetadata(db, content.trim());
    return hit ?
      { html: renderPackageCardHtml(hit.metadata), fresh: hit.fresh } :
      null;
  }
  return { html: renderMarkdown(content), fresh: true };
}

/** Placeholder card for an item this request chose not to fetch: name and link, no stats. */
export function renderPendingItemPreviewHtml(
  db: DatabaseSync,
  listType: ListType,
  content: string,
): string {
  const trimmed = content.trim();
  if (listType === "github_repos") {
    return renderRepoCardHtml(pendingRepoMetadata(trimmed));
  }
  if (listType === "packages") {
    const meta = pendingPackageMetadata(trimmed);
    // Unparseable identifiers fall back to plain text.
    return meta ? renderPackageCardHtml(meta) : escapeHtml(trimmed);
  }
  return renderMarkdown(content);
}

export async function renderItemPreviewHtml(db: DatabaseSync, listType: ListType, content: string): Promise<string> {
  if (listType === "github_repos") {
    const meta = await fetchRepoMetadata(db, content.trim());
    return renderRepoCardHtml(meta);
  }
  if (listType === "packages") {
    const meta = await fetchPackageMetadata(db, content.trim());
    return renderPackageCardHtml(meta);
  }
  return renderMarkdown(content);
}
