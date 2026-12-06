// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// HTTP/1.1 keep-alive pool for fetch. Only tracks idle rids per origin; callers own the sockets.

// origin ("https://host:443") -> idle rids
const connPool: Map<string, string[]> = new Map();

// Max idle connections per origin. Past this, release() returns false and the caller closes.
const MAX_IDLE_PER_ORIGIN = 6;

// Take an idle connection for `origin`, or null. LIFO, so the most recent one is reused first.
function poolAcquire(origin: string): string | null {
  const list = connPool.get(origin);
  if (list && list.length > 0) return list.pop() as string;
  return null;
}

// Return an idle connection to the pool. Returns false when the per-origin cap is reached.
function poolRelease(origin: string, rid: string): boolean {
  let list = connPool.get(origin);
  if (!list) {
    list = [];
    connPool.set(origin, list);
  }
  if (list.length >= MAX_IDLE_PER_ORIGIN) return false;
  // Don't pool the same rid twice
  if (list.indexOf(rid) >= 0) return false;
  list.push(rid);
  return true;
}

// Remove a specific rid from the pool (e.g. found dead on reuse)
function poolEvict(origin: string, rid: string): void {
  const list = connPool.get(origin);
  if (!list) return;
  const i = list.indexOf(rid);
  if (i >= 0) list.splice(i, 1);
}

// Number of idle connections pooled for an origin
function poolSize(origin: string): number {
  return connPool.get(origin)?.length ?? 0;
}

function poolClear(): void {
  connPool.clear();
}

(globalThis as any).__poolAcquire = poolAcquire;
(globalThis as any).__poolRelease = poolRelease;
(globalThis as any).__poolEvict = poolEvict;
(globalThis as any).__poolSize = poolSize;
(globalThis as any).__poolClear = poolClear;
