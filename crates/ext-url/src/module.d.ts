// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Auto-generated from Rust native module. Do not edit by hand.

declare module "andromeda:url" {
  /** WHATWG URLSearchParams interface for parsing and mutating query strings. */
  export class URLSearchParams {
    [Symbol.iterator](): IterableIterator<[string, string]>;
    constructor(init?: unknown);
    /** Append a new name/value pair to the query string. */
    append(name: unknown, value: unknown): void;
    /** Delete matching entries from the query string. */
    delete(name: unknown, value?: unknown): void;
    /** Return the first value associated with the given search parameter, or null. */
    get(name: unknown): unknown;
    /** Return all values associated with the given search parameter. */
    getAll(name: unknown): unknown;
    /** Return whether a matching search parameter exists. */
    has(name: unknown, value?: unknown): boolean;
    /** Set the value associated with a search parameter, removing duplicates. */
    set(name: unknown, value: unknown): void;
    /** Sort all key/value pairs by UTF-16 code units. */
    sort(): void;
    /** Serialize the query parameters in application/x-www-form-urlencoded format. */
    toString(): string;
    /** Invoke a callback for each entry in the query string. */
    forEach(callback: unknown, thisArg?: unknown): void;
    /** Return an iterator over [key, value] pairs. */
    entries(): IterableIterator<[string, string]>;
    /** Return an iterator over parameter keys. */
    keys(): IterableIterator<string>;
    /** Return an iterator over parameter values. */
    values(): IterableIterator<string>;
    /** Number of search parameter entries. */
    readonly size: number;
  }

  /** WHATWG URL interface for parsing, constructing, and manipulating URLs. */
  export class URL {
    static parse(url: string | URL, base?: string | URL): URL | null;
    static canParse(url: string | URL, base?: string | URL): boolean;
    static createObjectURL(object: Blob): string;
    static revokeObjectURL(url: string): void;
    constructor(url: unknown, base?: unknown);
    /** Return the serialized URL string. */
    toString(): string;
    /** Return the serialized URL string for JSON serialization. */
    toJSON(): string;
    /** Fragment identifier starting with a hash when non-empty. */
    hash: string;
    /** Hostname and optional port component of the URL. */
    host: string;
    /** Domain or IP address of the URL. */
    hostname: string;
    /** Full serialized URL string. */
    href: string;
    /** Read-only serialization of the URL origin. */
    readonly origin: string;
    /** Password component of the URL. */
    password: string;
    /** Path component of the URL. */
    pathname: string;
    /** Port number string of the URL. */
    port: string;
    /** URL scheme including the trailing colon. */
    protocol: string;
    /** Query string starting with a question mark when non-empty. */
    search: string;
    /** Live URLSearchParams view synced with this URL's query string. */
    readonly searchParams: URLSearchParams;
    /** Username component of the URL. */
    username: string;
  }

  /** WHATWG URLPattern interface for matching URLs against pattern templates. */
  export class URLPattern {
    constructor(input?: unknown, baseOrOptions?: unknown, options?: unknown);
    /** Test whether the given input matches this pattern. */
    test(input?: unknown, baseUrl?: unknown): boolean;
    /** Execute this pattern against an input and return capture groups or null. */
    exec(input?: unknown, baseUrl?: unknown): unknown;
    /** Whether any component pattern contains custom regular expression groups. */
    readonly hasRegExpGroups: boolean;
    /** Hash pattern string. */
    readonly hash: string;
    /** Hostname pattern string. */
    readonly hostname: string;
    /** Password pattern string. */
    readonly password: string;
    /** Pathname pattern string. */
    readonly pathname: string;
    /** Port pattern string. */
    readonly port: string;
    /** Protocol pattern string. */
    readonly protocol: string;
    /** Search pattern string. */
    readonly search: string;
    /** Username pattern string. */
    readonly username: string;
  }
}
