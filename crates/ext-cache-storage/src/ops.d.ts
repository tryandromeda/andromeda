// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  export function cache_match(
    cacheName: string,
    request: RequestInfo,
    options?: CacheQueryOptions,
  ): Response | undefined;
  export function cache_matchAll(
    cacheName: string,
    request?: RequestInfo,
    options?: CacheQueryOptions,
  ): Response[];
  export function cache_add(cacheName: string, request: RequestInfo): void;
  export function cache_addAll(
    cacheName: string,
    requests: RequestInfo[],
  ): void;
  export function cache_put(
    cacheName: string,
    request: RequestInfo,
    response: Response,
  ): void;
  export function cache_delete(
    cacheName: string,
    request: RequestInfo,
    options?: CacheQueryOptions,
  ): boolean;
  export function cache_keys(
    cacheName: string,
    request?: RequestInfo,
    options?: CacheQueryOptions,
  ): Request[];
  export function cacheStorage_open(cacheName: string): void;
  export function cacheStorage_has(cacheName: string): boolean;
  export function cacheStorage_delete(cacheName: string): boolean;
  export function cacheStorage_keys(): string[];
  export function cacheStorage_match(
    request: RequestInfo,
    options?: CacheQueryOptions,
  ): Response | undefined;
}
