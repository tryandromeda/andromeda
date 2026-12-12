// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// deno-lint-ignore-file no-unused-vars

class Headers {
  #guard: HeadersGuard = "none";
  #headerList: HeaderList = [];

  // https://fetch.spec.whatwg.org/#headers-class
  constructor(init = undefined) {
    fillHeaders(this, init);
  }

  clear() {
    this.#headerList = [];
    this.#guard = "none";
  }

  // https://fetch.spec.whatwg.org/#dom-headers-get
  get(name: string) {
    return getHeader(this.#headerList, name);
  }

  // https://fetch.spec.whatwg.org/#dom-headers-getsetcookie
  getSetCookie() {
    const list = this.#headerList;

    const entries = [];
    for (let i = 0; i < list.length; i++) {
      if (byteLowerCase(list[i][0]) === "set-cookie") {
        entries.push(list[i][1]);
      }
    }

    return entries;
  }

  // https://fetch.spec.whatwg.org/#dom-headers-append
  append(name: string, value: string) {
    return appendHeader(this, name, value);
  }

  // https://fetch.spec.whatwg.org/#dom-headers-set
  set(name: string, value: string) {
    value = normalizeHeaderValue(value);

    if (!isValidHeaderName(name)) {
      throw new TypeError(`Invalid header name: "${name}"`);
    }
    if (!isValidHeaderValue(value)) {
      throw new TypeError(`Invalid header value: "${value}"`);
    }

    if (this.#guard === "immutable") {
      throw new TypeError("Cannot change header: headers are immutable");
    }

    if (isHeaderMutationForbidden(this.#guard, name)) {
      return;
    }

    const lowercaseName = byteLowerCase(name);
    let found = false;

    // Remove all existing headers with this name and add the new one
    for (let i = this.#headerList.length - 1; i >= 0; i--) {
      if (byteLowerCase(this.#headerList[i][0]) === lowercaseName) {
        if (!found) {
          this.#headerList[i] = [this.#headerList[i][0], value];
          found = true;
        } else {
          this.#headerList.splice(i, 1);
        }
      }
    }

    if (!found) {
      this.#headerList.push([name, value]);
    }
  }

  // https://fetch.spec.whatwg.org/#dom-headers-has
  has(name: string): boolean {
    const lowercaseName = byteLowerCase(name);
    for (const [headerName] of this.#headerList) {
      if (byteLowerCase(headerName) === lowercaseName) {
        return true;
      }
    }
    return false;
  }

  // https://fetch.spec.whatwg.org/#dom-headers-delete
  delete(name: string) {
    if (!isValidHeaderName(name)) {
      throw new TypeError(`Invalid header name: "${name}"`);
    }

    if (this.#guard === "immutable") {
      throw new TypeError("Cannot change header: headers are immutable");
    }

    if (isHeaderMutationForbidden(this.#guard, name)) {
      return;
    }

    const lowercaseName = byteLowerCase(name);
    for (let i = this.#headerList.length - 1; i >= 0; i--) {
      if (byteLowerCase(this.#headerList[i][0]) === lowercaseName) {
        this.#headerList.splice(i, 1);
      }
    }
  }

  // TODO move to webidl
  forEach(callback) {
    const pairs = this.#headerList;
    for (let i = 0; i < pairs.length; i++) {
      const entry = pairs[i];
      callback(entry[1], entry[0], this);
    }
  }

  // Order follows forEach (header list order).
  // TODO sort-and-combine
  *entries(): IterableIterator<[string, string]> {
    const pairs = this.#headerList;
    for (let i = 0; i < pairs.length; i++) {
      yield [pairs[i][0], pairs[i][1]];
    }
  }

  *keys(): IterableIterator<string> {
    const pairs = this.#headerList;
    for (let i = 0; i < pairs.length; i++) {
      yield pairs[i][0];
    }
  }

  *values(): IterableIterator<string> {
    const pairs = this.#headerList;
    for (let i = 0; i < pairs.length; i++) {
      yield pairs[i][1];
    }
  }

  [Symbol.iterator](): IterableIterator<[string, string]> {
    return this.entries();
  }

  get headerList() {
    return this.#headerList;
  }

  get guard() {
    return this.#guard;
  }

  static getHeadersGuard(o: Headers, guard: HeadersGuard) {
    return o.#guard;
  }

  static setHeadersGuard(o: Headers, guard: HeadersGuard) {
    o.#guard = guard;
  }

  static getHeadersList(target: Headers) {
    return target.#headerList;
  }

  static setHeadersList(target: Headers, list: HeaderList) {
    target.#headerList = list;
  }
}

const { setHeadersList, setHeadersGuard, getHeadersList, getHeadersGuard } =
  Headers;

// deno-lint-ignore no-explicit-any
function fillHeaders(headers: Headers, object: any) {
  // A Headers instance keeps its entries in a private field, so copy them directly
  if (object instanceof Headers) {
    for (const [name, value] of object.headerList) {
      appendHeader(headers, name, value);
    }
  } else if (Array.isArray(object)) {
    for (let i = 0; i < object.length; ++i) {
      const header = object[i];
      if (header.length !== 2) {
        throw new TypeError(
          `Invalid header: length must be 2, but is ${header.length}`,
        );
      }
      appendHeader(headers, header[0], header[1]);
    }
  } else {
    for (const key in object) {
      if (!Object.hasOwn(object, key)) {
        continue;
      }
      appendHeader(headers, key, object[key]);
    }
  }
}

function byteLowerCase(s: string): string {
  // correct since all callers convert to ByteString first
  // TODO Header implementation should be imported from standard library when available
  return s.toLowerCase();
}

// https://fetch.spec.whatwg.org/#forbidden-request-header
// The runtime sets Host/Content-Length itself at the wire layer, bypassing this guard.
// Cookie, Origin and Referer stay settable like in Deno, Node and Bun, since a server
// runtime has no browser context that owns them.
const FORBIDDEN_REQUEST_HEADERS = new Set<string>([
  "accept-charset",
  "accept-encoding",
  "access-control-request-headers",
  "access-control-request-method",
  "connection",
  "content-length",
  "date",
  "dnt",
  "expect",
  "host",
  "keep-alive",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "via",
]);

// https://fetch.spec.whatwg.org/#forbidden-response-header-name
const FORBIDDEN_RESPONSE_HEADERS = new Set<string>([
  "set-cookie",
  "set-cookie2",
]);

function isForbiddenRequestHeader(name: string): boolean {
  const lower = byteLowerCase(name);
  if (FORBIDDEN_REQUEST_HEADERS.has(lower)) return true;
  // Any `proxy-*` or `sec-*` header is also forbidden.
  return lower.startsWith("proxy-") || lower.startsWith("sec-");
}

function isForbiddenResponseHeader(name: string): boolean {
  return FORBIDDEN_RESPONSE_HEADERS.has(byteLowerCase(name));
}

// Whether a set/append/delete under the given guard is a silent no-op per spec.
// The no-cors safelist and the response guard's Set-Cookie check aren't enforced on a server,
// since HTTP server handlers need to set cookies. isForbiddenResponseHeader is kept for reference.
function isHeaderMutationForbidden(
  guard: HeadersGuard,
  name: string,
): boolean {
  if (guard === "request") return isForbiddenRequestHeader(name);
  return false;
}

// https://fetch.spec.whatwg.org/#header-name
function isValidHeaderName(name: string): boolean {
  if (name.length === 0) return false;
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    const ok = (c >= 0x30 && c <= 0x39) || // 0-9
      (c >= 0x41 && c <= 0x5a) || // A-Z
      (c >= 0x61 && c <= 0x7a) || // a-z
      "!#$%&'*+-.^_`|~".indexOf(name[i]) !== -1;
    if (!ok) return false;
  }
  return true;
}

// https://fetch.spec.whatwg.org/#header-value (no NUL, CR or LF)
function isValidHeaderValue(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c === 0x00 || c === 0x0a || c === 0x0d) return false;
  }
  return true;
}

//  https://fetch.spec.whatwg.org/#concept-headers-append
function appendHeader(headers: Headers, name: string, value: string) {
  // 1. Normalize value.
  value = normalizeHeaderValue(value);

  // 2. If name is not a header name or value is not a header value, throw.
  if (!isValidHeaderName(name)) {
    throw new TypeError(`Invalid header name: "${name}"`);
  }
  if (!isValidHeaderValue(value)) {
    throw new TypeError(`Invalid header value: "${value}"`);
  }

  // 3. If headers's guard is "immutable", throw.
  if (headers.guard == "immutable") {
    throw new TypeError("Cannot change header: headers are immutable");
  }

  // 4-6. If the mutation is forbidden under the current guard, return (no-op).
  if (isHeaderMutationForbidden(headers.guard, name)) {
    return;
  }

  // 7.
  const list = headers.headerList;
  const lowercaseName = byteLowerCase(name);
  for (let i = 0; i < list.length; i++) {
    if (byteLowerCase(list[i][0]) === lowercaseName) {
      name = list[i][0];
      break;
    }
  }
  list.push([name, value]);
}

function normalizeHeaderValue(potentialValue: string): string {
  return httpTrim(potentialValue);
}

// TODO move to web
function isHttpWhitespace(char: string): boolean {
  switch (char) {
    case "\u0009":
    case "\u000A":
    case "\u000D":
    case "\u0020":
      return true;
    default:
      return false;
  }
}

// const HTTP_BETWEEN_WHITESPACE = new SafeRegExp(
//   `^[${HTTP_WHITESPACE_MATCHER}]*(.*?)[${HTTP_WHITESPACE_MATCHER}]*$`,
// );
// TODO move to web
function httpTrim(s: string): string {
  if (!isHttpWhitespace(s[0]) && !isHttpWhitespace(s[s.length - 1])) {
    return s;
  }
  // return String.prototype.match(s, HTTP_BETWEEN_WHITESPACE)?.[1] ?? "";
  // TODO implement to nova RegExp
  return s;
}

//  https://fetch.spec.whatwg.org/#concept-header-list-get
function getHeader(list: [string, string][], name: string): string | null {
  const lowercaseName = byteLowerCase(name);
  const entries = [];
  for (let i = 0; i < list.length; i++) {
    if (byteLowerCase(list[i][0]) === lowercaseName) {
      entries.push(list[i][1]);
    }
  }

  if (entries.length === 0) {
    return null;
  } else {
    return entries.join("\x2C\x20");
  }
}

// Helper function to set a header on a request object
// This handles both Headers objects and plain objects/headersList
function setRequestHeader(request: any, name: string, value: string) {
  if (request.headers instanceof Headers) {
    request.headers.set(name, value);
  } else {
    // Fallback to plain object
    if (!request.headers) {
      request.headers = {};
    }
    request.headers[name] = value;

    // Also update headersList if it exists
    if (request.headersList && Array.isArray(request.headersList)) {
      const lowerName = name.toLowerCase();
      const existingIndex = request.headersList.findIndex(
        ([headerName]) => headerName.toLowerCase() === lowerName,
      );
      if (existingIndex >= 0) {
        request.headersList[existingIndex] = [name, value];
      } else {
        request.headersList.push([name, value]);
      }
    }
  }
}

// Helper function to check if a header exists on a request object
function hasRequestHeader(request: any, name: string): boolean {
  if (request.headers instanceof Headers) {
    return request.headers.has(name);
  } else if (request.headers && typeof request.headers === "object") {
    return name in request.headers || name.toLowerCase() in request.headers;
  }
  return false;
}

// Helper function to get headers as a list from various representations
function getHeadersAsList(headers: any): HeaderList {
  const headersList: HeaderList = [];

  if (headers instanceof Headers) {
    for (const [name, value] of headers.entries()) {
      headersList.push([name, value]);
    }
  } else if (Array.isArray(headers)) {
    headersList.push(...headers);
  } else if (headers && typeof headers === "object") {
    for (const [name, value] of Object.entries(headers)) {
      headersList.push([name, String(value)]);
    }
  }

  return headersList;
}

// Export Headers to globalThis
globalThis.Headers = Headers;
globalThis.setHeadersList = setHeadersList;
globalThis.setHeadersGuard = setHeadersGuard;
globalThis.getHeadersList = getHeadersList;
globalThis.fillHeaders = fillHeaders;
