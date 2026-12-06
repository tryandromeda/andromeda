// deno-lint-ignore-file no-explicit-any
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

const webidl = (globalThis as any).webidl;
const urlParseJSON = JSON.parse;
const urlNativeStringify = JSON.stringify;
const urlArray = Array;
const urlIsArray = Array.isArray;
const urlKeys = Object.keys;
const urlCreate = Object.create;
const urlSetPrototype = Object.setPrototypeOf;
function urlStringifyJSON(value: any): string {
  function copy(value: any): any {
    if (value === null || typeof value !== "object") return value;
    if (urlIsArray(value)) {
      const output = new urlArray(value.length);
      for (let i = 0; i < value.length; i++) output[i] = copy(value[i]);
      urlSetPrototype(output, null);
      return output;
    }
    const output = urlCreate(null);
    const keys = urlKeys(value);
    for (let i = 0; i < keys.length; i++) {
      output[keys[i]] = copy(value[keys[i]]);
    }
    return output;
  }
  return urlNativeStringify(copy(value));
}

function encodeURIComponent(s: string): string {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(s);
  let out = "";
  for (const b of bytes) {
    if (
      (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5A) ||
      (b >= 0x61 && b <= 0x7A) || b === 0x2D || b === 0x5F || b === 0x2E ||
      b === 0x7E
    ) {
      out += String.fromCharCode(b);
    } else {
      out += "%" + b.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return out;
}

function decodeURIComponent(s: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "%") {
      const hex = s.slice(i + 1, i + 3);
      const val = parseInt(hex, 16);
      if (!Number.isNaN(val)) {
        bytes.push(val);
        i += 2;
        continue;
      }
    }
    bytes.push(s.charCodeAt(i));
  }
  const decoder = new TextDecoder();
  return decoder.decode(new Uint8Array(bytes));
}

function encodeURI(s: string): string {
  const encoded = encodeURIComponent(s);
  return encoded.replace(/%3B/g, ";")
    .replace(/%2C/g, ",")
    .replace(/%2F/g, "/")
    .replace(/%3F/g, "?")
    .replace(/%3A/g, ":")
    .replace(/%40/g, "@")
    .replace(/%26/g, "&")
    .replace(/%3D/g, "=")
    .replace(/%2B/g, "+")
    .replace(/%24/g, "$");
}

function decodeURI(s: string): string {
  return decodeURIComponent(s);
}

type SearchParamsState = {
  list: [string, string][];
  update?: (query: string) => void;
};
const searchParamsStates = new WeakMap<object, SearchParamsState>();
function urlObject(value: any): boolean {
  return value !== null &&
    (typeof value === "object" || typeof value === "function");
}
function urlString(value: any): string {
  if (typeof value === "symbol") {
    throw new TypeError("Cannot convert a Symbol to a string");
  }
  const input = String(value);
  const parts: string[] = [];
  for (let i = 0; i < input.length; i++) {
    const unit = input.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        parts.push(input.slice(i, i + 2));
        i++;
      } else parts.push("\ufffd");
    } else parts.push(unit >= 0xdc00 && unit <= 0xdfff ? "\ufffd" : input[i]);
  }
  return parts.join("");
}
function searchParamsState(value: any): SearchParamsState {
  const state = urlObject(value) ? searchParamsStates.get(value) : undefined;
  if (!state) throw new TypeError("Illegal invocation");
  return state;
}
function parseSearchParams(query: string): [string, string][] {
  return urlParseJSON(__andromeda__.internal_url_form_parse(query));
}
function serializeSearchParams(state: SearchParamsState): string {
  return __andromeda__.internal_url_form_serialize(
    urlStringifyJSON(state.list),
  );
}
function updateSearchParams(state: SearchParamsState): void {
  if (state.update) state.update(serializeSearchParams(state));
}
function urlArguments(actual: number, count: number): void {
  if (actual < count) throw new TypeError("Not enough arguments");
}
function urlIterable(value: any, iterator: any): Iterable<any> {
  if (typeof iterator !== "function") {
    throw new TypeError("Value is not iterable");
  }
  return {
    [Symbol.iterator]() {
      return Reflect.apply(iterator, value, []);
    },
  };
}
const searchParamsIterators = new WeakMap<
  object,
  { state: SearchParamsState; index: number; kind: string; done?: boolean }
>();
const searchParamsIteratorPrototype = Object.create(
  Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())),
);
Object.defineProperties(searchParamsIteratorPrototype, {
  next: {
    value: function next() {
      const iterator = urlObject(this)
        ? searchParamsIterators.get(this)
        : undefined;
      if (!iterator) throw new TypeError("Illegal invocation");
      if (iterator.done || iterator.index >= iterator.state.list.length) {
        iterator.done = true;
        return { value: undefined, done: true };
      }
      const [key, value] = iterator.state.list[iterator.index++];
      return {
        value: iterator.kind === "keys"
          ? key
          : iterator.kind === "values"
          ? value
          : [key, value],
        done: false,
      };
    },
    writable: true,
    enumerable: true,
    configurable: true,
  },
  [Symbol.toStringTag]: {
    value: "URLSearchParams Iterator",
    configurable: true,
  },
});
function searchParamsIterator(value: any, kind: string): IterableIterator<any> {
  const state = searchParamsState(value);
  const iterator = Object.create(searchParamsIteratorPrototype);
  searchParamsIterators.set(iterator, { state, index: 0, kind });
  return iterator;
}
class URLSearchParams {
  constructor(init: any = undefined) {
    const list: [string, string][] = [];
    if (init == null) init = "";
    if (urlObject(init)) {
      const iterator = init[Symbol.iterator];
      if (iterator != null) {
        for (const pair of urlIterable(init, iterator)) {
          if (!urlObject(pair)) {
            throw new TypeError("Each query pair must be an iterable object");
          }
          const values = [];
          for (const value of urlIterable(pair, pair[Symbol.iterator])) {
            values.push(urlString(value));
          }
          if (values.length !== 2) {
            throw new TypeError(
              "Each query pair must contain exactly two values",
            );
          }
          list.push([values[0], values[1]]);
        }
      } else {
        const record = new Map<string, string>();
        for (const key of Reflect.ownKeys(init)) {
          if (Object.getOwnPropertyDescriptor(init, key)?.enumerable) {
            record.set(urlString(key), urlString(init[key]));
          }
        }
        for (const pair of record) list.push(pair);
      }
    } else {
      const query = urlString(init);
      list.push(
        ...parseSearchParams(query.startsWith("?") ? query.slice(1) : query),
      );
    }
    searchParamsStates.set(this, { list });
  }
  append(name: unknown, value: unknown): void {
    const state = searchParamsState(this);
    urlArguments(arguments.length, 2);
    const key = urlString(name), text = urlString(value);
    state.list.push([key, text]);
    updateSearchParams(state);
  }
  delete(name: unknown, value: unknown = undefined): void {
    const state = searchParamsState(this);
    urlArguments(arguments.length, 1);
    const key = urlString(name);
    const filter = value === undefined ? undefined : urlString(value);
    state.list = state.list.filter(([entry, val]) =>
      entry !== key || (filter !== undefined && val !== filter)
    );
    updateSearchParams(state);
  }
  get(name: unknown): string | null {
    const state = searchParamsState(this);
    urlArguments(arguments.length, 1);
    const key = urlString(name);
    return state.list.find(([entry]) => entry === key)?.[1] ?? null;
  }
  getAll(name: unknown): string[] {
    const state = searchParamsState(this);
    urlArguments(arguments.length, 1);
    const key = urlString(name);
    return state.list.filter(([entry]) => entry === key).map(([, value]) =>
      value
    );
  }
  has(name: unknown, value: unknown = undefined): boolean {
    const state = searchParamsState(this);
    urlArguments(arguments.length, 1);
    const key = urlString(name);
    const filter = value === undefined ? undefined : urlString(value);
    return state.list.some(([entry, val]) =>
      entry === key && (filter === undefined || val === filter)
    );
  }
  set(name: unknown, value: unknown): void {
    const state = searchParamsState(this);
    urlArguments(arguments.length, 2);
    const key = urlString(name), text = urlString(value);
    let found = false;
    state.list = state.list.filter((pair) => {
      if (pair[0] !== key) return true;
      if (found) return false;
      pair[1] = text;
      found = true;
      return true;
    });
    if (!found) state.list.push([key, text]);
    updateSearchParams(state);
  }
  sort(): void {
    const state = searchParamsState(this);
    state.list.sort(([a], [b]) => {
      for (let index = 0; index < Math.min(a.length, b.length); index++) {
        const order = a.charCodeAt(index) - b.charCodeAt(index);
        if (order) return order;
      }
      return a.length - b.length;
    });
    updateSearchParams(state);
  }
  toString(): string {
    return serializeSearchParams(searchParamsState(this));
  }
  forEach(
    callback: (value: string, key: string, parent: URLSearchParams) => void,
    thisArg: any = undefined,
  ): void {
    const state = searchParamsState(this);
    urlArguments(arguments.length, 1);
    if (typeof callback !== "function") {
      throw new TypeError("Callback must be callable");
    }
    for (let index = 0; index < state.list.length; index++) {
      const [key, value] = state.list[index];
      Reflect.apply(callback, thisArg, [value, key, this]);
    }
  }
  keys(): IterableIterator<string> {
    return searchParamsIterator(this, "keys");
  }
  values(): IterableIterator<string> {
    return searchParamsIterator(this, "values");
  }
  entries(): IterableIterator<[string, string]> {
    return searchParamsIterator(this, "entries");
  }
  get size(): number {
    return searchParamsState(this).list.length;
  }
}
Object.defineProperty(URLSearchParams.prototype, Symbol.iterator, {
  value: URLSearchParams.prototype.entries,
  writable: true,
  configurable: true,
});
webidl.configureInterface(URLSearchParams);

// URL implementation with WebIDL
class URL {
  #serialized: string = "";
  #queryObject: URLSearchParams | null = null;

  constructor(url: string, base?: string) {
    const prefix = "Failed to construct 'URL'";
    webidl.requiredArguments(arguments.length, 1, prefix);
    url = webidl.converters.USVString(url, prefix, "Argument 1");
    if (base !== undefined) {
      base = webidl.converters.USVString(base, prefix, "Argument 2");
    }

    // Create branded object
    const self = webidl.createBranded(URL);
    Object.setPrototypeOf(this, self);

    // Parse the URL
    const parsed = base
      ? __andromeda__.internal_url_parse(url, base)
      : __andromeda__.internal_url_parse_no_base(url);

    if (parsed.startsWith("Error:")) {
      throw new TypeError("Invalid URL");
    }
    this.#serialized = parsed;
  }

  #updateUrlSearch(value: string): void {
    this.#serialized = __andromeda__.internal_url_set_search(
      this.#serialized,
      value,
    );
  }

  static parse(url: string, base?: string): URL | null {
    const prefix = "Failed to execute 'URL.parse'";
    webidl.requiredArguments(arguments.length, 1, prefix);
    url = webidl.converters.USVString(url, prefix, "Argument 1");
    if (base !== undefined) {
      base = webidl.converters.USVString(base, prefix, "Argument 2");
    }

    try {
      return new URL(url, base);
    } catch {
      return null;
    }
  }

  static canParse(url: string, base?: string): boolean {
    const prefix = "Failed to execute 'URL.canParse'";
    webidl.requiredArguments(arguments.length, 1, prefix);
    url = webidl.converters.USVString(url, prefix, "Argument 1");
    if (base !== undefined) {
      base = webidl.converters.USVString(base, prefix, "Argument 2");
    }

    try {
      new URL(url, base);
      return true;
    } catch {
      return false;
    }
  }

  get href(): string {
    webidl.assertBranded(this, URL.prototype);
    return this.#serialized;
  }

  set href(value: string) {
    webidl.assertBranded(this, URL.prototype);
    const prefix = "Failed to set 'href' on 'URL'";
    webidl.requiredArguments(arguments.length, 1, prefix);
    value = webidl.converters.USVString(value, prefix, "Argument 1");

    const parsed = __andromeda__.internal_url_parse_no_base(value);
    if (parsed.startsWith("Error:")) {
      throw new TypeError("Invalid URL");
    }
    this.#serialized = parsed;
    this.#updateSearchParams();
  }

  get origin(): string {
    webidl.assertBranded(this, URL.prototype);
    return __andromeda__.internal_url_get_origin(this.#serialized);
  }

  get protocol(): string {
    webidl.assertBranded(this, URL.prototype);
    return __andromeda__.internal_url_get_protocol(this.#serialized);
  }

  set protocol(value: string) {
    webidl.assertBranded(this, URL.prototype);
    const prefix = "Failed to set 'protocol' on 'URL'";
    webidl.requiredArguments(arguments.length, 1, prefix);
    value = webidl.converters.USVString(value, prefix, "Argument 1");

    // protocol setting may fail silently per spec
    try {
      const newUrl = this.#serialized.replace(/^[^:]+:/, value + ":");
      const parsed = __andromeda__.internal_url_parse_no_base(newUrl);
      if (!parsed.startsWith("Error:")) {
        this.#serialized = parsed;
      }
    } catch {
      // Silently ignore invalid protocol
    }
  }

  get username(): string {
    webidl.assertBranded(this, URL.prototype);
    return __andromeda__.internal_url_get_username(this.#serialized);
  }

  set username(value: string) {
    webidl.assertBranded(this, URL.prototype);
    const prefix = "Failed to set 'username' on 'URL'";
    webidl.requiredArguments(arguments.length, 1, prefix);
    value = webidl.converters.USVString(value, prefix, "Argument 1");

    this.#serialized = __andromeda__.internal_url_set_username(
      this.#serialized,
      value,
    );
  }

  get password(): string {
    webidl.assertBranded(this, URL.prototype);
    return __andromeda__.internal_url_get_password(this.#serialized);
  }

  set password(value: string) {
    webidl.assertBranded(this, URL.prototype);
    const prefix = "Failed to set 'password' on 'URL'";
    webidl.requiredArguments(arguments.length, 1, prefix);
    value = webidl.converters.USVString(value, prefix, "Argument 1");

    this.#serialized = __andromeda__.internal_url_set_password(
      this.#serialized,
      value,
    );
  }

  get host(): string {
    webidl.assertBranded(this, URL.prototype);
    const hostname = __andromeda__.internal_url_get_hostname(this.#serialized);
    const port = __andromeda__.internal_url_get_port(this.#serialized);
    if (port) {
      return `${hostname}:${port}`;
    }
    return hostname;
  }

  set host(value: string) {
    webidl.assertBranded(this, URL.prototype);
    const prefix = "Failed to set 'host' on 'URL'";
    webidl.requiredArguments(arguments.length, 1, prefix);
    value = webidl.converters.USVString(value, prefix, "Argument 1");

    const colonIndex = value.lastIndexOf(":");
    if (colonIndex !== -1) {
      const hostname = value.substring(0, colonIndex);
      const port = value.substring(colonIndex + 1);
      this.#serialized = __andromeda__.internal_url_set_hostname(
        this.#serialized,
        hostname,
      );
      this.#serialized = __andromeda__.internal_url_set_port(
        this.#serialized,
        port,
      );
    } else {
      this.#serialized = __andromeda__.internal_url_set_hostname(
        this.#serialized,
        value,
      );
    }
  }

  get hostname(): string {
    webidl.assertBranded(this, URL.prototype);
    return __andromeda__.internal_url_get_hostname(this.#serialized);
  }

  set hostname(value: string) {
    webidl.assertBranded(this, URL.prototype);
    const prefix = "Failed to set 'hostname' on 'URL'";
    webidl.requiredArguments(arguments.length, 1, prefix);
    value = webidl.converters.USVString(value, prefix, "Argument 1");

    this.#serialized = __andromeda__.internal_url_set_hostname(
      this.#serialized,
      value,
    );
  }

  get port(): string {
    webidl.assertBranded(this, URL.prototype);
    return __andromeda__.internal_url_get_port(this.#serialized);
  }

  set port(value: string) {
    webidl.assertBranded(this, URL.prototype);
    const prefix = "Failed to set 'port' on 'URL'";
    webidl.requiredArguments(arguments.length, 1, prefix);
    value = webidl.converters.USVString(value, prefix, "Argument 1");

    this.#serialized = __andromeda__.internal_url_set_port(
      this.#serialized,
      value,
    );
  }

  get pathname(): string {
    webidl.assertBranded(this, URL.prototype);
    return __andromeda__.internal_url_get_pathname(this.#serialized);
  }

  set pathname(value: string) {
    webidl.assertBranded(this, URL.prototype);
    const prefix = "Failed to set 'pathname' on 'URL'";
    webidl.requiredArguments(arguments.length, 1, prefix);
    value = webidl.converters.USVString(value, prefix, "Argument 1");

    this.#serialized = __andromeda__.internal_url_set_pathname(
      this.#serialized,
      value,
    );
  }

  get search(): string {
    webidl.assertBranded(this, URL.prototype);
    const query = __andromeda__.internal_url_get_search(this.#serialized);
    return query ? `?${query}` : "";
  }

  set search(value: string) {
    webidl.assertBranded(this, URL.prototype);
    const prefix = "Failed to set 'search' on 'URL'";
    webidl.requiredArguments(arguments.length, 1, prefix);
    value = webidl.converters.USVString(value, prefix, "Argument 1");

    this.#serialized = __andromeda__.internal_url_set_search(
      this.#serialized,
      value,
    );
    this.#updateSearchParams();
  }

  get hash(): string {
    webidl.assertBranded(this, URL.prototype);
    const fragment = __andromeda__.internal_url_get_hash(this.#serialized);
    return fragment ? `#${fragment}` : "";
  }

  set hash(value: string) {
    webidl.assertBranded(this, URL.prototype);
    const prefix = "Failed to set 'hash' on 'URL'";
    webidl.requiredArguments(arguments.length, 1, prefix);
    value = webidl.converters.USVString(value, prefix, "Argument 1");

    this.#serialized = __andromeda__.internal_url_set_hash(
      this.#serialized,
      value,
    );
  }

  get searchParams(): URLSearchParams {
    webidl.assertBranded(this, URL.prototype);
    if (this.#queryObject === null) {
      this.#queryObject = new URLSearchParams(this.search);
      searchParamsState(this.#queryObject).update = (query) =>
        this.#updateUrlSearch(query);
    }
    return this.#queryObject;
  }

  #updateSearchParams(): void {
    if (this.#queryObject !== null) {
      const newSearch = this.search.slice(1);
      searchParamsState(this.#queryObject).list = parseSearchParams(newSearch);
    }
  }

  toString(): string {
    webidl.assertBranded(this, URL.prototype);
    return this.#serialized;
  }

  toJSON(): string {
    webidl.assertBranded(this, URL.prototype);
    return this.#serialized;
  }
}

// Object URL registry shared with fetch for blob URL resolution.
const blobObjectStore: Map<string, Blob> = new Map();
(globalThis as any).__andromeda_blob_store = blobObjectStore;

(URL as any).createObjectURL = function createObjectURL(obj: Blob): string {
  if (!(obj instanceof Blob)) {
    throw new TypeError(
      "Failed to execute 'createObjectURL' on 'URL': Overload resolution failed.",
    );
  }
  const id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
  const url = `blob:null/${id}`;
  blobObjectStore.set(url, obj);
  return url;
};

(URL as any).revokeObjectURL = function revokeObjectURL(url: string): void {
  blobObjectStore.delete(String(url));
};

// Configure URL interface with WebIDL
webidl.configureInterface(URL);

// Create WebIDL converters for URL types
webidl.converters["URL"] = webidl.createInterfaceConverter(
  "URL",
  URL.prototype,
);

webidl.converters["URLSearchParams"] = (value: unknown) => {
  searchParamsState(value);
  return value;
};

webidl.converters[
  "sequence<sequence<USVString>> or record<USVString, USVString> or USVString"
] = (V: any, prefix?: string, context?: string, opts?: any) => {
  if (webidl.type(V) === "Object" && V !== null) {
    if (V[Symbol.iterator] !== undefined) {
      return webidl.converters["sequence<sequence<USVString>>"](
        V,
        prefix,
        context,
        opts,
      );
    }
    return webidl.converters["record<USVString, USVString>"](
      V,
      prefix,
      context,
      opts,
    );
  }
  return webidl.converters.USVString(V, prefix, context, opts);
};

// @ts-ignore globalThis is not readonly
globalThis.URL = URL;
// @ts-ignore globalThis is not readonly
globalThis.URLSearchParams = URLSearchParams;
// @ts-ignore globalThis is not readonly
globalThis.encodeURIComponent = encodeURIComponent;
// @ts-ignore globalThis is not readonly
globalThis.decodeURIComponent = decodeURIComponent;
// @ts-ignore globalThis is not readonly
globalThis.encodeURI = encodeURI;
// @ts-ignore globalThis is not readonly
globalThis.decodeURI = decodeURI;
