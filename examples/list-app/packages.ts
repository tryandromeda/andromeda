// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import {
  type DatabaseSync,
  getCachedPackage,
  setCachedPackage,
} from "./db.ts";

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const FETCH_TIMEOUT_MS = 8000;

export type PackageRegistry = "npm" | "crates";

export interface PackageMetadata {
  identifier: string;
  registry: PackageRegistry;
  name: string;
  description: string | null;
  version: string | null;
  /** Weekly downloads for npm, all-time total for crates. */
  downloads: number | null;
  url: string;
  /** True after a failed fetch: render a degraded card, not an error page. */
  stale: boolean;
}

function fallback(
  identifier: string,
  registry: PackageRegistry,
  name: string,
): PackageMetadata {
  const url = registry === "npm" ?
    `https://www.npmjs.com/package/${name}` :
    `https://crates.io/crates/${name}`;
  return {
    identifier,
    registry,
    name,
    description: null,
    version: null,
    downloads: null,
    url,
    stale: true,
  };
}

/** Splits `"npm/express"` / `"crates/serde"` into registry and name. `null` for an unknown prefix. */
function parseIdentifier(
  identifier: string,
): { registry: PackageRegistry; name: string } | null {
  const slash = identifier.indexOf("/");
  if (slash === -1) return null;
  const prefix = identifier.slice(0, slash);
  const name = identifier.slice(slash + 1).trim();
  if (!name) return null;
  if (prefix === "npm") return { registry: "npm", name };
  if (prefix === "crates") return { registry: "crates", name };
  return null;
}

async function fetchNpm(name: string): Promise<Omit<PackageMetadata, "identifier" | "stale">> {
  const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}`, {
    headers: { "User-Agent": "andromeda-list-app-example" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`npm registry responded ${res.status}`);
  const json = await res.json() as {
    description?: string;
    "dist-tags"?: { latest?: string };
  };
  const version = json["dist-tags"]?.latest ?? null;

  let downloads: number | null = null;
  try {
    const dlRes = await fetch(`https://api.npmjs.org/downloads/point/last-week/${encodeURIComponent(name)}`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (dlRes.ok) {
      const dlJson = await dlRes.json() as { downloads?: number };
      downloads = dlJson.downloads ?? null;
    }
  } catch {
    // Downloads are a nice-to-have stat, not worth failing the whole card over.
  }

  return {
    registry: "npm",
    name,
    description: json.description ?? null,
    version,
    downloads,
    url: `https://www.npmjs.com/package/${name}`,
  };
}

async function fetchCrate(name: string): Promise<Omit<PackageMetadata, "identifier" | "stale">> {
  // Empty `?include=` drops the version history (432 KB to under 1 KB for serde).
  const res = await fetch(
    `https://crates.io/api/v1/crates/${encodeURIComponent(name)}?include=`,
    {
      headers: {
        // crates.io rejects requests without a descriptive User-Agent.
        "User-Agent": "andromeda-list-app-example (https://github.com/tryandromeda/andromeda)",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    },
  );
  if (!res.ok) throw new Error(`crates.io responded ${res.status}`);
  const json = await res.json() as {
    crate?: {
      description?: string;
      max_version?: string;
      default_version?: string;
      downloads?: number;
    };
  };
  const crate = json.crate ?? {};
  // Without the versions list `max_version` is "0.0.0", so use `default_version`.
  const version = crate.default_version ??
    (crate.max_version === "0.0.0" ? undefined : crate.max_version);

  return {
    registry: "crates",
    name,
    description: crate.description ?? null,
    version: version ?? null,
    downloads: crate.downloads ?? null,
    url: `https://crates.io/crates/${name}`,
  };
}

/** Whatever is cached for `identifier`, ignoring the TTL and without hitting the network. */
export function cachedPackageMetadata(
  db: DatabaseSync,
  identifier: string,
): { metadata: PackageMetadata; fresh: boolean } | null {
  const cached = getCachedPackage(db, identifier);
  if (!cached) return null;
  return {
    metadata: JSON.parse(cached.data) as PackageMetadata,
    fresh: Date.now() - Date.parse(cached.fetched_at) < CACHE_TTL_MS,
  };
}

/** A card for a package not fetched yet: name and link, no stats. */
export function pendingPackageMetadata(
  identifier: string,
): PackageMetadata | null {
  const parsed = parseIdentifier(identifier);
  if (!parsed) return null;
  return { ...fallback(identifier, parsed.registry, parsed.name), stale: false };
}

/** Cached metadata for `identifier` if fresh, otherwise fetched. Falls back to a bare-name card. */
export async function fetchPackageMetadata(
  db: DatabaseSync,
  identifier: string,
): Promise<PackageMetadata> {
  const cached = getCachedPackage(db, identifier);
  if (cached && Date.now() - Date.parse(cached.fetched_at) < CACHE_TTL_MS) {
    return JSON.parse(cached.data) as PackageMetadata;
  }

  const parsed = parseIdentifier(identifier);
  if (!parsed) {
    console.error(`fetchPackageMetadata(${identifier}): expected "npm/<name>" or "crates/<name>"`);
    return fallback(identifier, "npm", identifier);
  }

  try {
    const rest = parsed.registry === "npm" ? await fetchNpm(parsed.name) : await fetchCrate(parsed.name);
    const metadata: PackageMetadata = { identifier, stale: false, ...rest };
    setCachedPackage(db, identifier, JSON.stringify(metadata));
    return metadata;
  } catch (err) {
    console.error(`fetchPackageMetadata(${identifier}): fetch failed, falling back`, err);
    if (cached) return JSON.parse(cached.data) as PackageMetadata;
    // Cache failures too, so a bad name doesn't use up the fetch budget on every view.
    const degraded = fallback(identifier, parsed.registry, parsed.name);
    setCachedPackage(db, identifier, JSON.stringify(degraded));
    return degraded;
  }
}
