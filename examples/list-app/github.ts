// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Repo metadata from api.github.com for "github_repos" lists, cached in SQLite
// to stay under the 60 requests/hour unauthenticated limit.

import { type DatabaseSync, getCachedRepo, setCachedRepo } from "./db.ts";

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
// fetch() can hang indefinitely in Andromeda, so bound it.
const FETCH_TIMEOUT_MS = 8000;

export interface RepoMetadata {
  slug: string;
  description: string | null;
  stars: number;
  forks: number;
  language: string | null;
  url: string;
  /** True after a failed fetch: render a degraded card, not an error page. */
  stale: boolean;
}

function fallback(slug: string): RepoMetadata {
  return { slug, description: null, stars: 0, forks: 0, language: null, url: `https://github.com/${slug}`, stale: true };
}

/** Whatever is cached for `slug`, ignoring the TTL and without hitting the network. */
export function cachedRepoMetadata(
  db: DatabaseSync,
  slug: string,
): { metadata: RepoMetadata; fresh: boolean } | null {
  const cached = getCachedRepo(db, slug);
  if (!cached) return null;
  return {
    metadata: JSON.parse(cached.data) as RepoMetadata,
    fresh: Date.now() - Date.parse(cached.fetched_at) < CACHE_TTL_MS,
  };
}

/** A card for a repo we haven't looked up yet: slug and link, no stats. */
export function pendingRepoMetadata(slug: string): RepoMetadata {
  return { ...fallback(slug), stale: false };
}

/** Cached metadata for `slug` ("owner/repo") if fresh, otherwise fetched. Falls back to a bare-slug card. */
export async function fetchRepoMetadata(db: DatabaseSync, slug: string): Promise<RepoMetadata> {
  const cached = getCachedRepo(db, slug);
  if (cached && Date.now() - Date.parse(cached.fetched_at) < CACHE_TTL_MS) {
    return JSON.parse(cached.data) as RepoMetadata;
  }

  try {
    const res = await fetch(`https://api.github.com/repos/${slug}`, {
      headers: {
        "User-Agent": "andromeda-list-app-example",
        "Accept": "application/vnd.github+json",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`GitHub API responded ${res.status}`);
    const json = await res.json() as {
      description: string | null;
      stargazers_count: number;
      forks_count: number;
      language: string | null;
      html_url: string;
    };
    const metadata: RepoMetadata = {
      slug,
      description: json.description,
      stars: json.stargazers_count,
      forks: json.forks_count,
      language: json.language,
      url: json.html_url,
      stale: false,
    };
    setCachedRepo(db, slug, JSON.stringify(metadata));
    return metadata;
  } catch (err) {
    console.error(`fetchRepoMetadata(${slug}): fetch failed, falling back`, err);
    if (cached) return JSON.parse(cached.data) as RepoMetadata;
    return fallback(slug);
  }
}
