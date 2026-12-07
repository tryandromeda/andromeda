// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Auto-generated from Rust native module. Do not edit by hand.

declare module "andromeda:cache-storage" {
  export interface CacheQueryOptions { ignoreSearch?: boolean; ignoreMethod?: boolean; ignoreVary?: boolean; }
  export interface MultiCacheQueryOptions extends CacheQueryOptions { cacheName?: string; }

  export class Cache {
    match(request: unknown, queryOptions?: unknown): Promise<Response | undefined>;
    matchAll(request?: unknown, queryOptions?: unknown): Promise<Response[]>;
    put(request: unknown, response: unknown): Promise<void>;
    add(request: unknown): Promise<void>;
    addAll(requests: unknown): Promise<void>;
    delete(request: unknown, queryOptions?: unknown): Promise<boolean>;
    keys(request?: unknown, queryOptions?: unknown): Promise<Request[]>;
  }

  export class CacheStorage {
    open(cacheName: string): Promise<Cache>;
    has(cacheName: string): Promise<boolean>;
    delete(cacheName: string): Promise<boolean>;
    keys(): Promise<string[]>;
    match(request: unknown, queryOptions?: unknown): Promise<Response | undefined>;
  }
}
