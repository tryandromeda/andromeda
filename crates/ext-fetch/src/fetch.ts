// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// deno-lint-ignore-file no-explicit-any prefer-const no-unused-vars

import type { Conn } from "andromeda:sockets";
const Request = globalThis.Request;
const Response = globalThis.Response;
const Headers = globalThis.Headers;
const URL = globalThis.URL;
const fetchApply = Reflect.apply;
const fetchRequestGetters: Record<string, ((this: Request) => unknown) | undefined> = Object.create(null);
for (const field of ["url", "method", "headers", "mode", "credentials", "cache", "redirect", "referrer", "referrerPolicy", "integrity", "keepalive", "body", "signal", "destination"]) {
  fetchRequestGetters[field] = Object.getOwnPropertyDescriptor(Request.prototype, field)?.get;
}
function requestField(request: Request, field: string): any {
  const getter = fetchRequestGetters[field];
  return getter ? fetchApply(getter, request, []) : undefined;
}
const fetchHeadersList = (Headers as any).getHeadersList;
const fetchBodySymbol = (globalThis as any).BODY_SYMBOL;
const fetchUploadSymbol = (globalThis as any).STREAMING_UPLOAD_SYMBOL;

// CORS and response filtering helpers (loaded from cors.ts and response_filter.ts)
const corsCheck = (globalThis as any).corsCheck;
const corsPreflightCheck = (globalThis as any).corsPreflightCheck;
const createCORSPreflightRequest =
  (globalThis as any).createCORSPreflightRequest;
const filterResponse = (globalThis as any).filterResponse;
const createOpaqueRedirectFilteredResponse =
  (globalThis as any).createOpaqueRedirectFilteredResponse;

function getHeadersAsList(headers: any): [string, string][] {
  const headersList: [string, string][] = [];

  if (headers instanceof Headers) {
    const list = fetchHeadersList(headers);
    for (let i = 0; i < list.length; i++) headersList.push([list[i][0], list[i][1]]);
  } else if (Array.isArray(headers)) {
    headersList.push(...headers);
  } else if (headers && typeof headers === "object") {
    for (const [name, value] of Object.entries(headers)) {
      headersList.push([name, String(value)]);
    }
  }

  return headersList;
}

function setRequestHeader(request: any, name: string, value: string) {
  if (request.headers instanceof Headers) {
    request.headers.set(name, value);
  } else {
    if (!request.headers) {
      request.headers = {};
    }
    request.headers[name] = value;
  }

  // Keep headersList in sync too, since that's what serializeHttp1Request writes
  if (request.headersList && Array.isArray(request.headersList)) {
    const lowerName = name.toLowerCase();
    const existingIndex = request.headersList.findIndex(
      ([headerName]: [string, string]) => headerName.toLowerCase() === lowerName,
    );
    if (existingIndex >= 0) {
      request.headersList[existingIndex] = [name, value];
    } else {
      request.headersList.push([name, value]);
    }
  }
}

function hasRequestHeader(request: any, name: string): boolean {
  if (request.headers instanceof Headers) {
    return request.headers.has(name);
  } else if (request.headers && typeof request.headers === "object") {
    return name in request.headers || name.toLowerCase() in request.headers;
  }
  return false;
}

function hexToUtf8(hex: string) {
  if (!hex) return "";
  const bytes = new Uint8Array(
    hex.match(/.{1,2}/g)!.map((b) => parseInt(b, 16)),
  );
  return new TextDecoder().decode(bytes);
}

// Decode a hex string into the exact bytes (binary-safe, no UTF-8 round-trip)
function hexToBytes(hex: string): Uint8Array {
  if (!hex) return new Uint8Array(0);
  const len = hex.length >> 1;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return out;
}

// Sentinel resolved when an abort wins a race against a pending read.
const ABORTED_SENTINEL = Symbol("aborted");

// Race a pending promise against a signal's abort. Resolves to ABORTED_SENTINEL if the abort wins.
function raceAbort<T>(p: Promise<T>, signal: any): Promise<T | symbol> {
  if (!signal) return p as Promise<T | symbol>;
  if (signal.aborted) return Promise.resolve(ABORTED_SENTINEL);
  return new Promise<T | symbol>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (!settled) {
        settled = true;
        resolve(ABORTED_SENTINEL);
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        if (!settled) {
          settled = true;
          try {
            signal.removeEventListener("abort", onAbort);
          } catch (_e) { /* ignore */ }
          resolve(v);
        }
      },
      (e) => {
        if (!settled) {
          settled = true;
          try {
            signal.removeEventListener("abort", onAbort);
          } catch (_e) { /* ignore */ }
          reject(e);
        }
      },
    );
  });
}

// Encode bytes as a lowercase hex string for the bytes<->JS boundary.
function bytesToHex(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) {
    s += bytes[i].toString(16).padStart(2, "0");
  }
  return s;
}

// Content codings this runtime can decode. Unsupported codings leave the body as-is.
const SUPPORTED_CONTENT_CODINGS = new Set<string>([
  "gzip",
  "x-gzip",
  "deflate",
  "br",
  "zstd",
  "identity",
]);

// Apply Content-Encoding decoding right-to-left, at most 4 layers.
// Unsupported codings leave the body untouched. Returns null on a decode failure.
function applyContentEncodings(
  responseHeaders: [string, string][],
  responseBody: Uint8Array | null,
): { headers: [string, string][]; body: Uint8Array | null } | null {
  if (!responseBody || responseBody.length === 0) {
    return { headers: responseHeaders, body: responseBody };
  }
  // Multiple Content-Encoding lines are equivalent to one comma-joined list
  const ceIndices: number[] = [];
  for (let i = 0; i < responseHeaders.length; i++) {
    if (responseHeaders[i][0].toLowerCase() === "content-encoding") {
      ceIndices.push(i);
    }
  }
  if (ceIndices.length === 0) {
    return { headers: responseHeaders, body: responseBody };
  }

  const codings = ceIndices
    .map((i) => responseHeaders[i][1])
    .join(",")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
  if (codings.length === 0) return { headers: responseHeaders, body: responseBody };
  // Bomb guard: refuse absurd coding chains.
  if (codings.length > 4) return null;
  // Unsupported coding anywhere: leave the body as-is
  if (codings.some((c) => !SUPPORTED_CONTENT_CODINGS.has(c))) {
    return { headers: responseHeaders, body: responseBody };
  }

  let hex = bytesToHex(responseBody);
  for (let i = codings.length - 1; i >= 0; i--) {
    const res = (globalThis as any).__andromeda__.internal_decompress(
      hex,
      codings[i],
    );
    if (typeof res !== "string" || res.startsWith("Error:")) {
      return null;
    }
    hex = res;
  }

  const body = hexToBytes(hex);
  // Drop the Content-Encoding lines and reconcile Content-Length
  const ceSet = new Set(ceIndices);
  const headers = responseHeaders.filter((_, i) => !ceSet.has(i));
  const clIdx = headers.findIndex(([n]) =>
    n.toLowerCase() === "content-length"
  );
  if (clIdx >= 0) {
    headers[clIdx] = ["Content-Length", String(body.length)];
  } else {
    headers.push(["Content-Length", String(body.length)]);
  }
  return { headers, body };
}

// Index of `needle` in `hay` starting at `from`, or -1
function indexOfBytes(
  hay: Uint8Array,
  needle: number[],
  from = 0,
): number {
  outer:
  for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

// Concatenate a list of Uint8Array chunks into one.
function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

// Strip HTTP/1.1 chunked framing from a body. Stops at the zero-size last chunk.
function dechunkBytes(body: Uint8Array): Uint8Array {
  const CRLF = [0x0d, 0x0a];
  const out: Uint8Array[] = [];
  let p = 0;
  while (p < body.length) {
    const crlf = indexOfBytes(body, CRLF, p);
    if (crlf < 0) break;
    const sizeLine = new TextDecoder().decode(body.subarray(p, crlf));
    const sizeHex = sizeLine.split(";")[0].trim();
    if (sizeHex === "") {
      p = crlf + 2;
      continue;
    }
    const size = parseInt(sizeHex, 16);
    if (!Number.isFinite(size) || size < 0) break;
    if (size === 0) break; // last-chunk (trailers ignored)
    const dataStart = crlf + 2;
    // Truncated: the declared chunk size runs past the buffer
    if (dataStart + size > body.length) break;
    out.push(body.subarray(dataStart, dataStart + size));
    p = dataStart + size + 2; // skip data + trailing CRLF
  }
  return concatBytes(out);
}

// Serialize an HTTP/1.1 request (head + body bytes) for both TLS and TCP transports.
// Default Accept/User-Agent are also added to request.headersList so redirects keep them.
function serializeHttp1Request(
  request: any,
  host: string,
  headers: [string, string][] | undefined,
  bodyBytes: Uint8Array | null,
  connection: "close" | "keep-alive" = "close",
  // Streaming upload emits only the head with Transfer-Encoding chunked.
  streaming = false,
  requestTarget?: string,
): Uint8Array {
  const method = request.method || "GET";
  const path = requestTarget ?? (request.currentURL.pathname + request.currentURL.search);

  let head = `${method} ${path} HTTP/1.1\r\n`;
  // URL.host keeps a non-default port, which Host must carry
  head += `Host: ${request.currentURL.host || host}\r\n`;

  // User-supplied header names, so defaults only fill gaps
  const userHeaderNames = new Set<string>();
  if (headers && Array.isArray(headers)) {
    for (const [name, value] of headers) {
      // Drop headers with CR/LF. Plain object/array headers bypass the Headers guard.
      if (/[\r\n]/.test(name) || /[\r\n]/.test(String(value))) {
        continue;
      }
      userHeaderNames.add(name.toLowerCase());
      head += `${name}: ${value}\r\n`;
    }
  }

  if (!userHeaderNames.has("accept")) {
    head += `Accept: */*\r\n`;
    if (Array.isArray(request.headersList)) {
      request.headersList.push(["Accept", "*/*"]);
    }
  }
  if (!userHeaderNames.has("user-agent")) {
    const ver = typeof (__andromeda__ as any).internal_get_version === "function" ?
      (__andromeda__ as any).internal_get_version() :
      "0.0.0";
    const ua = `Andromeda/${ver}`;
    head += `User-Agent: ${ua}\r\n`;
    if (Array.isArray(request.headersList)) {
      request.headersList.push(["User-Agent", ua]);
    }
  }

  // Streaming upload: declare chunked framing, the transport writes the body after
  if (streaming) {
    if (
      !userHeaderNames.has("transfer-encoding") &&
      !hasRequestHeader(request, "Transfer-Encoding")
    ) {
      head += `Transfer-Encoding: chunked\r\n`;
    }
    if (!hasRequestHeader(request, "Connection")) {
      head += `Connection: ${connection}\r\n`;
    }
    head += `\r\n`;
    return new TextEncoder().encode(head);
  }

  // Content-Length is the exact byte count of the body appended below
  const body = bodyBytes && bodyBytes.length > 0 ? bodyBytes : null;
  if (body && !hasRequestHeader(request, "Content-Length")) {
    head += `Content-Length: ${body.length}\r\n`;
  }

  if (!hasRequestHeader(request, "Connection")) {
    head += `Connection: ${connection}\r\n`;
  }
  head += `\r\n`;

  const headBytes = new TextEncoder().encode(head);
  if (!body) return headBytes;
  const out = new Uint8Array(headBytes.length + body.length);
  out.set(headBytes, 0);
  out.set(body, headBytes.length);
  return out;
}

// Parse a raw HTTP/1.1 response into status, headers and body bytes, stripping chunked framing.
// Returns null without a header terminator or valid status line. Shared by the TLS and TCP transports.
function parseHttp1Response(bytes: Uint8Array): {
  status: number;
  statusText: string;
  responseHeaders: [string, string][];
  responseBody: Uint8Array | null;
} | null {
  const CRLFCRLF = [0x0d, 0x0a, 0x0d, 0x0a];

  // No header/body separator means the connection was cut mid-headers
  let start = 0;
  let sepIdx = indexOfBytes(bytes, CRLFCRLF, start);
  if (sepIdx < 0) {
    return null;
  }

  // Skip interim 1xx responses (bounded)
  let interimSkips = 0;
  while (interimSkips < 100) {
    const headText = new TextDecoder().decode(bytes.subarray(start, sepIdx));
    const firstLine = headText.split("\r\n")[0];
    const interimMatch = firstLine.match(/HTTP\/\d\.\d (\d+)/);
    if (
      interimMatch && Number(interimMatch[1]) >= 100 &&
      Number(interimMatch[1]) <= 199
    ) {
      start = sepIdx + 4;
      sepIdx = indexOfBytes(bytes, CRLFCRLF, start);
      if (sepIdx < 0) return null;
      interimSkips++;
      continue;
    }
    break;
  }

  const headerPart = new TextDecoder().decode(bytes.subarray(start, sepIdx));
  let bodyBytes = bytes.subarray(sepIdx + 4);

  // Parse status line
  const lines = headerPart.split("\r\n");
  const statusLine = lines[0];
  const statusMatch = statusLine.match(/HTTP\/\d\.\d (\d+) (.*)/);
  if (!statusMatch) {
    return null;
  }
  const status = parseInt(statusMatch[1]);
  const statusText = statusMatch[2];

  // Parse headers
  let responseHeaders: [string, string][] = [];
  let isChunked = false;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const colonIndex = line.indexOf(":");
    if (colonIndex > 0) {
      const name = line.substring(0, colonIndex).trim();
      const value = line.substring(colonIndex + 1).trim();
      responseHeaders.push([name, value]);
      if (
        name.toLowerCase() === "transfer-encoding" &&
        value.toLowerCase().split(",").map((s) => s.trim()).includes(
          "chunked",
        )
      ) {
        isChunked = true;
      }
    }
  }

  // Strip HTTP/1.1 chunked framing
  if (isChunked && bodyBytes.length > 0) {
    bodyBytes = dechunkBytes(bodyBytes);
  }

  const responseBody: Uint8Array | null = bodyBytes.length > 0 ?
    // Copy so the slice owns its memory
    new Uint8Array(bodyBytes) :
    null;

  // Remove "chunked" from Transfer-Encoding (or the whole header) and set Content-Length
  if (isChunked) {
    const decodedLen = responseBody ? responseBody.length : 0;
    const rewritten: [string, string][] = [];
    for (const [name, value] of responseHeaders) {
      if (name.toLowerCase() !== "transfer-encoding") {
        rewritten.push([name, value]);
        continue;
      }
      const remaining = value
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.toLowerCase() !== "chunked");
      if (remaining.length > 0) {
        rewritten.push([name, remaining.join(", ")]);
      }
    }
    responseHeaders = rewritten;
    const clIndex = responseHeaders.findIndex(([name]) =>
      name.toLowerCase() === "content-length"
    );
    if (clIndex >= 0) {
      responseHeaders[clIndex] = ["Content-Length", String(decodedLen)];
    } else {
      responseHeaders.push(["Content-Length", String(decodedLen)]);
    }
  }

  return { status, statusText, responseHeaders, responseBody };
}

const networkError = (opts?: { cause?: unknown }) => ({
  type: "error",
  status: 0,
  statusText: "",
  headersList: [],
  body: null,
  urlList: [],
  // Forwarded as `cause` on the TypeError the caller sees.
  cause: opts?.cause,
});

const createDeferredPromise = () => {
  let res: any;
  let rej: any;
  const promise = new Promise((resolve, reject) => {
    res = resolve;
    rej = reject;
  });

  return { promise, resolve: res, reject: rej };
};

class Fetch {
  // TODO Event
  constructor() {
    (this as any).dispatcher = {};
    (this as any).connection = null;
    (this as any).dump = false;
    (this as any).state = "ongoing";
  }
}

/**
 * Implementation of the fetch API for Andromeda
 * https://developer.mozilla.org/ja/docs/Web/API/Window/fetch
 * @see https://fetch.spec.whatwg.org/#fetch-method/
 *
 * The fetch(input, init) method steps are
 */
const andromedaFetch = (input: RequestInfo, init = undefined) => {
  let p = createDeferredPromise();

  let requestObject: any;
  let request: any;

  try {
    // Create a Request object
    requestObject = new Request(input, init);

    let urlString: string;
    if (typeof requestField(requestObject, "url") === "string") {
      urlString = requestField(requestObject, "url");
    } else if (requestField(requestObject, "url") && typeof requestField(requestObject, "url") === "object") {
      urlString = requestField(requestObject, "url").serialized || requestField(requestObject, "url").href ||
        String(requestField(requestObject, "url"));
    } else {
      throw new TypeError("Invalid URL");
    }

    const url = new URL(urlString);

    // Extract headers from the Headers object
    const headersList = getHeadersAsList(requestField(requestObject, "headers"));

    // Safely access properties
    let mode,
      credentials,
      cache,
      redirect,
      referrer,
      referrerPolicy,
      integrity,
      keepalive,
      body,
      signal,
      destination;
    mode = requestField(requestObject, "mode") || "cors";
    credentials = requestField(requestObject, "credentials") || "same-origin";
    cache = requestField(requestObject, "cache") || "default";
    redirect = requestField(requestObject, "redirect") || "follow";
    referrer = requestField(requestObject, "referrer") || "about:client";
    referrerPolicy = requestField(requestObject, "referrerPolicy") || "";
    integrity = requestField(requestObject, "integrity") || "";
    keepalive = requestField(requestObject, "keepalive") || false;
    body = requestField(requestObject, "body") || null;
    signal = requestField(requestObject, "signal") || null;
    destination = requestField(requestObject, "destination") || "";
    // Keep the InnerBody so the transport can read the request body as bytes
    const bodyInner =
      (requestObject as any)[fetchBodySymbol] || null;
    // A raw ReadableStream body (duplex: "half") is sent as chunked frames
    const streamingUpload =
      (requestObject as any)[fetchUploadSymbol] ===
        true;

    request = {
      url: urlString,
      method: requestField(requestObject, "method") || "GET",
      headersList: headersList,
      headers: requestField(requestObject, "headers"),
      mode: mode,
      credentials: credentials,
      cache: cache,
      redirect: redirect,
      referrer: referrer,
      referrerPolicy: referrerPolicy,
      integrity: integrity,
      keepalive: keepalive,
      currentURL: url,
      localURLsOnly: false,
      urlList: [url],
      responseTainting: "basic",
      redirectMode: redirect,
      redirectCount: 0,
      body: body,
      bodyInner: bodyInner,
      streamingUpload: streamingUpload,
      signal: signal,
      client: null,
      window: null,
      origin: "client",
      policyContainer: null,
      serviceWorkersMode: "all",
      destination: destination,
      priority: null,
      internalPriority: null,
      timingAllowFailedFlag: false,
      preventNoCacheCacheControlHeaderModificationFlag: false,
      done: false,
      reloadNavigation: false,
      historyNavigation: false,
      userActivation: false,
      renderBlocking: false,
      initiator: "",
      unsafeRequestFlag: false,
      useCORSPreflightFlag: false,
      credentialsMode: credentials,
      CORSExposedHeaderNameList: [],
    };
  } catch (e) {
    const errorToReject = e instanceof Error ?
      e :
      new Error("Unknown error creating request");
    p.reject(errorToReject);
    return p.promise;
  }

  // TODO abortFetch
  //



  let responseObject = null;

  let locallyAborted = false;

  // 10. Let controller be null.
  let controller: any = null;

  // 11. Abort wiring. No implicit default timeout: AbortSignal.timeout has no clear
  // handle and would keep the event loop alive after the fetch completes.
  const signal: any = (request as any).signal || null;

  const abortReason = () =>
    signal?.reason ??
      new DOMException("The operation was aborted.", "AbortError");

  // Already aborted: reject immediately
  if (signal && signal.aborted) {
    p.reject(abortReason());
    return p.promise;
  }

  let onFetchAbort: (() => void) | null = null;
  const cleanupFetchAbort = () => {
    if (onFetchAbort && signal) {
      try {
        signal.removeEventListener("abort", onFetchAbort);
      } catch (_e) { /* ignore */ }
      onFetchAbort = null;
    }
  };

  // Register abort steps before fetching() so an abort during async setup isn't missed
  if (signal) {
    onFetchAbort = () => {
      locallyAborted = true;
      if (controller) {
        controller.state = "aborted";
        if (typeof controller.abort === "function") {
          try {
            controller.abort();
          } catch (_e) { /* ignore */ }
        }
      }
      p.reject(abortReason());
    };
    signal.addEventListener("abort", onFetchAbort, { once: true });
  }

  controller = fetching({
    request,
    processResponse: (response: any) => {
      // Settling, stop listening for aborts
      cleanupFetchAbort();
      if (locallyAborted) {
        return;
      }

      if (response?.type === "error") {
        const err = response.cause !== undefined ?
          new TypeError("Network error", { cause: response.cause } as any) :
          new TypeError("Network error");
        p.reject(err);
        return;
      }

      // An opaque-redirect response has status 0, which the Response constructor rejects
      if (response?.type === "opaqueredirect") {
        const opaque = new Response(null, { status: 200 } as any);
        for (
          const [prop, value] of [
            ["type", "opaqueredirect"],
            ["status", 0],
            ["url", ""],
            ["redirected", false],
          ] as [string, unknown][]
        ) {
          Object.defineProperty(opaque, prop, {
            value,
            writable: false,
            enumerable: true,
            configurable: true,
          });
        }
        p.resolve(opaque);
        return;
      }

      // Create a Response object using the Response class
      // Convert body object to Uint8Array if needed
      let bodyData = null;
      if (response.body) {
        if (response.body instanceof ReadableStream) {
          // Socket-backed streaming body: pass the live stream to Response as-is
          bodyData = response.body;
        } else if (response.body instanceof Uint8Array) {
          bodyData = response.body;
        } else if (
          typeof response.body === "object" &&
          "length" in response.body &&
          typeof response.body.length === "number" &&
          isFinite(response.body.length)
        ) {
          // Convert object with numeric keys to Uint8Array
          const length = response.body.length;
          bodyData = new Uint8Array(length);
          for (let i = 0; i < length; i++) {
            bodyData[i] = response.body[i] || 0;
          }
        } else if (typeof response.body === "object") {
          // Try to get keys if length is not available or invalid
          const keys = Object.keys(response.body).filter(k =>
            !isNaN(Number(k))
          );
          if (keys.length > 0) {
            const length = keys.length;
            bodyData = new Uint8Array(length);
            for (let i = 0; i < length; i++) {
              bodyData[i] = response.body[i] || 0;
            }
          }
        }
      }

      // Internal header pairs avoid unsupported Headers iteration and isolate later mutations.
      const responseHeadersList: [string, string][] =
        Array.isArray(response.headersList) ?
          response.headersList.map(([k, v]: [string, string]) =>
            [k, v] as [string, string]
          ) :
          [];
      responseObject = new Response(bodyData, {
        status: response.status,
        statusText: response.statusText,
        headersList: responseHeadersList,
      } as any);

      // response.url is the last URL in the chain, not the first.
      const lastUrl = response.urlList && response.urlList.length > 0 ?
        response.urlList[response.urlList.length - 1] :
        null;
      const lastUrlString = lastUrl ?
        (typeof lastUrl === "string" ?
          lastUrl :
          (lastUrl.href || lastUrl.serialized || String(lastUrl))) :
        request.url;
      Object.defineProperty(responseObject, "url", {
        value: lastUrlString,
        writable: false,
        enumerable: true,
        configurable: true,
      });

      Object.defineProperty(responseObject, "type", {
        value: response.type || "basic",
        writable: false,
        enumerable: true,
        configurable: true,
      });

      Object.defineProperty(responseObject, "redirected", {
        value: response.redirected || false,
        writable: false,
        enumerable: true,
        configurable: true,
      });

      p.resolve(responseObject);
    },
  });

  // The signal may have aborted synchronously during fetching() setup
  if (signal && signal.aborted && !locallyAborted && onFetchAbort) {
    onFetchAbort();
  }

  // 13. Return p.
  return p.promise;
};

globalThis.fetch = andromedaFetch;
/**
 * @see https://fetch.spec.whatwg.org/#fetch-response-handover
 */
const fetchResponseHandover = (fetchParams: any, response: any) => {
  // The outer rejection handler can retry handover, so guard against delivering a second response.
  if (fetchParams.handedOff) return;
  fetchParams.handedOff = true;
  if (fetchParams.processResponse) {
    fetchParams.processResponse(response);
  }
};

/**
 * To fetch, given a request request, an optional algorithm processRequestBodyChunkLength, an optional algorithm processRequestEndOfBody,
 * an optional algorithm processEarlyHintsResponse, an optional algorithm processResponse, an optional algorithm processResponseEndOfBody,
 * an optional algorithm processResponseConsumeBody, and an optional boolean useParallelQueue (default false), run the steps below.
 * If given, processRequestBodyChunkLength must be an algorithm accepting an integer representing the number of bytes transmitted.
 * If given, processRequestEndOfBody must be an algorithm accepting no arguments. If given, processEarlyHintsResponse must be
 * an algorithm accepting a response. If given, processResponse must be an algorithm accepting a response. If given,
 * processResponseEndOfBody must be an algorithm accepting a response. If given,
 * processResponseConsumeBody must be an algorithm accepting a response and null, failure, or a byte sequence.
 *
 * The user agent may be asked to suspend the ongoing fetch. The user agent may either accept or ignore the suspension request.
 * The suspended fetch can be resumed. The user agent should ignore the suspension request if the ongoing fetch is updating
 * the response in the HTTP cache for the request.
 *
 * @see https://fetch.spec.whatwg.org/#fetching
 */
const fetching = ({
  request,
  processRequestBodyChunkLength,
  processRequestEndOfBody,
  processResponse,
  processResponseEndOfBody,
  processResponseConsumeBody,
  processEarlyHintsResponse,
}: {
  request: any;
  processRequestBodyChunkLength?: any;
  processRequestEndOfBody?: any;
  processResponse?: any;
  processResponseEndOfBody?: any;
  processResponseConsumeBody?: any;
  processEarlyHintsResponse?: any;
}) => {
  if (request.mode === "navigate") {
    throw new Error("error");
  }

  let taskDestination = null;

  let crossOriginIsolatedCapability = false;


  if (request.client != null) {
    taskDestination = request.client.globalObject;
    crossOriginIsolatedCapability =
      request.client.crossOriginIsolatedCapability;
  }

  // TODO

  // TODO
  let timingInfo = 0;

  const fetchParams = {
    request,
    controller: new Fetch(),
    timingInfo, // TODO
    processRequestBodyChunkLength,
    processRequestEndOfBody,
    processResponse,
    processResponseConsumeBody,
    processResponseEndOfBody,
    taskDestination,
    crossOriginIsolatedCapability,
  };

  // TODO step9, 10


  // TODO



  // TODO

  // The implementation-defined object could encompass stream weight and dependency for HTTP/2, priorities used
  //       in Extensible Prioritization Scheme for HTTP for transports where it applies (including HTTP/3),
  //       and equivalent information used to prioritize dispatch and processing of HTTP/1 fetches. [RFC9218]

  mainFetch(fetchParams).catch((err: unknown) => {
    fetchResponseHandover(fetchParams, networkError({ cause: err }));
  });

  return fetchParams.controller;
};

/**
 * To main fetch, given a fetch params fetchParams and an optional boolean recursive (default false)
 * @see https://fetch.spec.whatwg.org/#main-fetch
 */
const mainFetch = async (fetchParams: any, recursive = false) => {
  const request = fetchParams.request;

  let response: any = null;

  if (request.localURLsOnly) {
    const urlForScheme = request.currentURL?.serialized ||
      request.currentURL?.url ||
      String(request.currentURL);
    const parsedURL = new URL(urlForScheme);
    const isLocal = ["about:", "blob:", "data:"].includes(parsedURL.protocol);
    if (!isLocal) {
      response = networkError();
    }
  }

  // TODO Implement CSP violation reporting

  // TODO Implement mixed content upgrade


  // Check if fetching should be blocked as mixed content
  const shouldBlockMixedContent = (globalThis as unknown as {
    __shouldFetchingRequestBeBlockedAsMixedContent?: (
      req: unknown,
    ) => "allowed" | "blocked";
  }).__shouldFetchingRequestBeBlockedAsMixedContent;

  if (shouldBlockMixedContent) {
    const result = shouldBlockMixedContent(request);
    if (result === "blocked") {
      return networkError();
    }
  }

  // Restricted ports prevent fetch from reaching unsafe network services.
  const badPorts = new Set([
    1,
    7,
    9,
    11,
    13,
    15,
    17,
    19,
    20,
    21,
    22,
    23,
    25,
    37,
    42,
    43,
    53,
    69,
    77,
    79,
    87,
    95,
    101,
    102,
    103,
    104,
    109,
    110,
    111,
    113,
    115,
    117,
    119,
    123,
    135,
    137,
    139,
    143,
    161,
    179,
    389,
    427,
    465,
    512,
    513,
    514,
    515,
    526,
    530,
    531,
    532,
    540,
    548,
    554,
    556,
    563,
    587,
    601,
    636,
    989,
    990,
    993,
    995,
    1719,
    1720,
    1723,
    2049,
    3659,
    4045,
    5060,
    5061,
    6000,
    6566,
    6665,
    6666,
    6667,
    6668,
    6669,
    6697,
    10080,
  ]);

  const requestURL = new URL(request.url);
  if (requestURL.port && badPorts.has(parseInt(requestURL.port, 10))) {
    return networkError();
  }

  // TODO Implement CSP check
  // TODO Implement Integrity Policy check

  if (request.referrerPolicy === "") {
    request.referrerPolicy = request.policyContainer?.referrerPolicy ||
      "strict-origin-when-cross-origin";
  }

  if (request.referrer !== "no-referrer") {
    request.referrer = request.referrer;
  }


  // Step 10 upgrades to https only for Known HSTS Hosts. There's no HSTS registry, so skip it.

  const runRemainingSteps = async () => {
    if (response === null) {
      // ↪︎ fetchParams's preloaded response candidate is non-null
      if (
        fetchParams.preloadedResponseCandidate !== null &&
        fetchParams.preloadedResponseCandidate !== undefined
      ) {
        let loopCount = 0;
        while (fetchParams.preloadedResponseCandidate === "pending") {
          loopCount++;
          if (loopCount > 1000) {
            console.error("Infinite loop detected in preloaded response wait");
            response = networkError();
            break;
          }
        }
        return fetchParams.preloadedResponseCandidate;
      }

      // Parse URL properly to access protocol and origin
      const currentUrlString = request.currentURL?.serialized ||
        request.currentURL?.url ||
        String(request.currentURL);

      let currentParsedURL;
      try {
        currentParsedURL = new URL(currentUrlString);
      } catch (e) {
        console.error("URL parsing failed:", e);
        response = networkError();
        return;
      }

      const isSameOrigin = currentParsedURL.origin === request.origin;
      const isLocalScheme = currentParsedURL.protocol === "data:" ||
        currentParsedURL.protocol === "blob:" ||
        currentParsedURL.protocol === "file:" ||
        currentParsedURL.protocol === "about:";
      const isNavigateOrWebsocket = request.mode === "navigate" ||
        request.mode === "websocket";

      if (
        (isSameOrigin && request.responseTainting === "basic") ||
        isLocalScheme ||
        isNavigateOrWebsocket
      ) {
        request.responseTainting = "basic";
        response = await schemeFetch(fetchParams);
      } // ↪︎ request's mode is "same-origin"
      else if (request.mode === "same-origin") {
        //    Return a network error.
        response = networkError();
      } // ↪︎ request's mode is "no-cors"
      else if (request.mode === "no-cors") {
        if (request.redirectMode !== "follow") {
          response = networkError();
        } else {
          request.responseTainting = "opaque";
          response = await schemeFetch(fetchParams);
        }
      } // ↪︎ request's current URL's scheme is not an HTTP(S) scheme
      else if (
        currentParsedURL.protocol !== "http:" &&
        currentParsedURL.protocol !== "https:"
      ) {
        //    Return a network error.
        response = networkError();
      } // ↪ request's use-CORS-preflight flag is set
      // ↪ request's unsafe-request flag is set and either request's method is not a CORS-safelisted method or CORS-unsafe request-header names with request's header list is not empty
      else if (
        request.useCORSPreflightFlag ||
        (request.unsafeRequestFlag &&
          (!["GET", "HEAD", "POST"].includes(request.method) || false))
      ) {
        request.responseTainting = "cors";
        const corsWithPreflightResponse = await httpFetch(fetchParams, true);
        if (corsWithPreflightResponse?.type === "error") {
          // Clear cache entries (no-op for now)
        }
        response = corsWithPreflightResponse;
      } // ↪ Otherwise
      else {
        request.responseTainting = "cors";
        response = await httpFetch(fetchParams);
      }
    }

    if (recursive) {
      return response;
    }

    const responseIsValid = response && response.type !== "error";
    const responseIsFiltered = response &&
      (response.type === "basic" ||
        response.type === "cors" ||
        response.type === "opaque" ||
        response.type === "opaqueredirect");
    const shouldProcessComplexResponse = responseIsValid && !responseIsFiltered;

    if (shouldProcessComplexResponse) {
      //  1.If request's response tainting is "cors", then
      if (request.responseTainting === "cors") {
        const headerNames: string | null = null;
        if (
          request.credentialsMode !== "include" &&
          headerNames?.includes("*")
        ) {
          response.CORSExposedHeaderNameList = [];
        } //    3. Otherwise, if headerNames is non-null or failure, then set response's CORS-exposed header-name list to headerNames.
        else if (headerNames !== null && headerNames !== "failure") {
          response.CORSExposedHeaderNameList = headerNames;
        }
        // One of the headerNames can still be `*` at this point, but will only match a header whose name is `*`.
      }

      const filtered = {
        ...response,
        internalResponse: response,
      };

      switch (request.responseTainting) {
        case "basic":
          filtered.type = "basic";
          break;
        case "cors":
          filtered.type = "cors";
          break;
        case "opaque":
          filtered.type = "opaque";
          break;
      }

      response = filtered;
    }

    let internalResponse = response?.type === "error" ?
      response :
      response?.internalResponse || response;

    // Some non-network responses have no URL history.
    if (
      internalResponse &&
      (!internalResponse.urlList || internalResponse.urlList.length === 0)
    ) {
      internalResponse.urlList = [...request.urlList];
    }

    if (internalResponse) {
      internalResponse.redirectTaint = request.redirectTaint;
    }

    if (!request.timingAllowFailedFlag && internalResponse) {
      internalResponse.timingAllowPassedFlag = true;
    }

    if (response?.type !== "error" && internalResponse) {
      let shouldBlock = false;

      // Check if response should be blocked as mixed content
      const shouldBlockMixedContentResponse = (globalThis as unknown as {
        __shouldResponseToRequestBeBlockedAsMixedContent?: (
          req: unknown,
          res: unknown,
        ) => "allowed" | "blocked";
      }).__shouldResponseToRequestBeBlockedAsMixedContent;

      if (shouldBlockMixedContentResponse) {
        const result = shouldBlockMixedContentResponse(
          request,
          internalResponse,
        );
        if (result === "blocked") {
          shouldBlock = true;
        }
      }

      // TODO Implement CSP check
      // TODO Implement MIME type check
      // TODO Implement nosniff check

      if (shouldBlock) {
        response = networkError();
      }
    }

    if (
      response?.type === "opaque" &&
      internalResponse?.status === 206 &&
      internalResponse?.rangeRequestedFlag &&
      !request.headersList?.contains?.("Range")
    ) {
      response = internalResponse = networkError();
    }

    if (response?.type !== "error" && internalResponse) {
      if (
        request.method === "HEAD" ||
        request.method === "CONNECT" ||
        [101, 103, 204, 205, 304].includes(internalResponse.status)
      ) {
        internalResponse.body = null;
      }
    }

    const sriHook = (globalThis as any).__doesResponseMatchIntegrityMetadata;
    if (
      request.integrity && request.integrity !== "" &&
      typeof sriHook === "function"
    ) {
      const processBodyError = (err?: unknown) => {
        fetchResponseHandover(
          fetchParams,
          networkError(err !== undefined ? { cause: err } : undefined),
        );
      };

      if (response.body === null) {
        processBodyError();
        return;
      }

      const processBody = async (bytes: Uint8Array) => {
        const doesMatch =
          (globalThis as any).__doesResponseMatchIntegrityMetadata;
        if (doesMatch) {
          const integrityValid = await doesMatch(
            {
              integrity: request.integrity,
              origin: request.origin,
              mode: request.mode,
            },
            { body: bytes, type: response.type, url: response.urlList?.[0] },
          );
          if (!integrityValid) {
            processBodyError();
            return;
          }
        }
        response.body = bytes;
        fetchResponseHandover(fetchParams, response);
      };

      processBody(new Uint8Array()).catch((err: unknown) => {
        processBodyError(err);
      });
    } else {
      fetchResponseHandover(fetchParams, response);
    }
  };

  // Keep the chain alive until the response callback fires.
  return await runRemainingSteps();
};

/**
 * @see https://fetch.spec.whatwg.org/#scheme-fetch
 * @description To scheme fetch, given a fetch params fetchParams
 */
const schemeFetch = async (fetchParams: any) => {
  if (fetchParams.controller?.state === "aborted") {
    return networkError();
  }

  const request = fetchParams.request;


  // Handle URL object that might have different structure
  let urlForScheme;
  if (typeof request.currentURL === "string") {
    urlForScheme = request.currentURL;
  } else if (request.currentURL?.serialized) {
    urlForScheme = request.currentURL.serialized;
  } else if (request.currentURL?.url) {
    urlForScheme = request.currentURL.url;
  } else {
    urlForScheme = String(request.currentURL);
  }

  const parsedURL = new URL(urlForScheme);
  const scheme = parsedURL.protocol.slice(0, -1); // Remove the trailing colon

  switch (scheme) {
    // ↪︎ "about"
    case "about": {
      //    If request's current URL's path is the string "blank", then return a new response whose status message is `OK`,
      //    header list is « (`Content-Type`, `text/html;charset=utf-8`) », and body is the empty byte sequence as a body.
      if (request.currentURL.pathname === "blank") {
        return {
          type: "basic",
          status: 200,
          statusText: "OK",
          headersList: [["Content-Type", "text/html;charset=utf-8"]],
          body: new Uint8Array(),
          urlList: [request.currentURL],
        };
      }
      return networkError();
    }

    // Blob URL resolution backed by URL.createObjectURL.
    case "blob": {
      if (request.method !== "GET") {
        return networkError();
      }
      const store: Map<string, Blob> | undefined = (globalThis as any).__andromeda_blob_store;
      const blob = store?.get(urlForScheme) ?? null;
      if (!blob) {
        return networkError();
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const type = blob.type || "";
      return {
        type: "basic",
        status: 200,
        statusText: "OK",
        headersList: [
          ["Content-Length", String(bytes.length)],
          ["Content-Type", type],
        ],
        body: bytes,
        urlList: [request.currentURL],
      };
    }

    // ↪︎ "data"
    case "data": {
      const urlString = request.currentURL.href || String(request.currentURL);
      let dataURLStruct = null;

      if (urlString.startsWith("data:")) {
        const commaIndex = urlString.indexOf(",");
        if (commaIndex !== -1) {
          let mimeTypeStr = urlString.substring(5, commaIndex).trim();
          const dataStr = urlString.substring(commaIndex + 1);

          // Check if base64 encoded
          const isBase64 = mimeTypeStr.endsWith(";base64");
          if (isBase64) {
            mimeTypeStr = mimeTypeStr.slice(0, -7).trim(); // Remove ";base64"
          }

          // Default MIME type if not specified
          const mimeType = mimeTypeStr || "text/plain;charset=US-ASCII";

          let body: Uint8Array;

          if (isBase64) {
            // Base64 decode
            try {
              // Remove whitespace from base64 string
              const cleanedData = dataStr.replace(/\s/g, "");
              // Use atob for base64 decoding
              const binaryString = atob(cleanedData);
              body = new Uint8Array(binaryString.length);
              for (let i = 0; i < binaryString.length; i++) {
                body[i] = binaryString.charCodeAt(i);
              }
            } catch (e) {
              // Invalid base64
              return networkError();
            }
          } else {
            // Percent-decode the data
            try {
              const decoded = decodeURIComponent(dataStr);
              body = new TextEncoder().encode(decoded);
            } catch (e) {
              // Invalid percent-encoding, use as-is
              body = new TextEncoder().encode(dataStr);
            }
          }

          dataURLStruct = { mimeType, body };
        }
      }

      if (dataURLStruct === null) {
        return networkError();
      }
      const mimeType = dataURLStruct.mimeType;
      return {
        type: "basic",
        status: 200,
        statusText: "OK",
        headersList: [["Content-Type", mimeType]],
        body: dataURLStruct.body,
        urlList: [request.currentURL],
      };
    }

    // ↪︎ "file"
    case "file": {

      try {
        const fileURL = new URL(
          request.currentURL.href || String(request.currentURL),
        );

        let filePath = decodeURIComponent(fileURL.pathname);

        // File fetches must not mutate the local filesystem.
        if (request.method !== "GET") {
          return networkError();
        }

        const { readFile } = await import("andromeda:fs");
        const body = await readFile(filePath);

        // Detect MIME type from file extension
        const getMimeType = (path: string): string => {
          const ext = path.split(".").pop()?.toLowerCase();
          const mimeTypes: Record<string, string> = {
            "html": "text/html",
            "htm": "text/html",
            "css": "text/css",
            "js": "text/javascript",
            "mjs": "text/javascript",
            "json": "application/json",
            "txt": "text/plain",
            "xml": "application/xml",
            "png": "image/png",
            "jpg": "image/jpeg",
            "jpeg": "image/jpeg",
            "gif": "image/gif",
            "svg": "image/svg+xml",
            "ico": "image/x-icon",
            "pdf": "application/pdf",
            "zip": "application/zip",
            "wasm": "application/wasm",
          };
          return mimeTypes[ext || ""] || "application/octet-stream";
        };

        const mimeType = getMimeType(filePath);

        return {
          type: "basic",
          status: 200,
          statusText: "OK",
          headersList: [
            ["Content-Type", mimeType],
            ["Content-Length", String(body.length)],
          ],
          body: body,
          urlList: [request.currentURL],
        };
      } catch (error) {
        // File not found, permission denied, or other error
        return networkError();
      }
    }

    // ↪︎ HTTP(S) scheme
    case "http":
    case "https": {
      //    Return the result of running HTTP fetch given fetchParams.
      return await httpFetch(fetchParams);
    }

    default:
      break;
  }

  return networkError();
};

/**
 * @see https://fetch.spec.whatwg.org/#http-fetch
 * @description To HTTP fetch, given a fetch params fetchParams and an optional boolean makeCORSPreflight (default false), run these steps
 */

const httpFetch = async (fetchParams: any, makeCORSPreflight = false) => {
  const request = fetchParams.request;

  let response: any = null;
  let internalResponse: any = null;

  if (request.serviceWorkersMode === "all") {
    // TODO Service Workerl
  }

  if (response === null) {
    if (
      makeCORSPreflight &&
      (!["GET", "HEAD", "POST"].includes(request.method) ||
        request.useCORSPreflightFlag ||
        false)
    ) {
      const preflightResponse = { type: "basic", status: 200 };
      if (preflightResponse?.type === "error") {
        return preflightResponse;
      }
    }

    if (request.redirectMode === "follow") {
      request.serviceWorkersMode = "none";
    }

    const fetchResult = await httpNetworkOrCacheFetch(fetchParams);
    response = internalResponse = fetchResult;

    if (
      request.responseTainting === "cors" &&
      !(response?.status === 304 || response?.status === 407 || true)
    ) {
      return networkError();
    }

    if (!true) {
      request.timingAllowFailedFlag = true;
    }
  }

  if (
    (request.responseTainting === "opaque" || response?.type === "opaque")
  ) {
    // Perform CORP check
    const corpCheck = (globalThis as unknown as {
      __corpCheck?: (req: unknown, res: unknown) => boolean;
    }).__corpCheck;
    if (corpCheck && internalResponse) {
      const corpAllowed = corpCheck(request, internalResponse);
      if (!corpAllowed) {
        return networkError();
      }
    }
  }

  if (
    internalResponse?.status &&
    [301, 302, 303, 307, 308].includes(internalResponse.status)
  ) {
    // TODO HTTP/2 RST_STREAM処理

    switch (request.redirectMode) {
      // ↪︎ "error"
      case "error":
        response = networkError();
        break;

      // ↪︎ "manual"
      case "manual":
        if (request.mode === "navigate") {
          // Set up the manual redirect steps to be invoked later by navigation
          if (fetchParams.controller) {
            fetchParams.controller.nextManualRedirectSteps = async () => {
              return await httpRedirectFetch(fetchParams, response);
            };
          }
        } // 2. Otherwise, set response to an opaque-redirect filtered response whose internal response is internalResponse.
        else {
          response = {
            type: "opaqueredirect",
            status: 0,
            statusText: "",
            headersList: [],
            body: null,
            internalResponse,
          };
        }
        break;

      // ↪︎ "follow"
      case "follow":
        response = await httpRedirectFetch(fetchParams, response);
        break;
    }
  }

  return response;
};

// Whether `bytes` from `start` holds a complete chunked body. Walks chunk sizes like
// dechunkBytes so "0\r\n\r\n" inside chunk data isn't taken as the terminator.
function chunkedComplete(bytes: Uint8Array, start: number): boolean {
  const CRLF = [0x0d, 0x0a];
  let p = start;
  while (p < bytes.length) {
    const crlf = indexOfBytes(bytes, CRLF, p);
    if (crlf < 0) return false; // size line not fully received yet
    const sizeLine = new TextDecoder().decode(bytes.subarray(p, crlf)).split(";")[0]
      .trim();
    const size = parseInt(sizeLine, 16);
    if (!Number.isFinite(size) || size < 0) return false; // malformed -> wait/EOF
    if (size === 0) {
      // Terminal chunk: need the CRLF ending the trailer section
      return bytes.length >= crlf + 2 + 2;
    }
    const dataStart = crlf + 2;
    if (dataStart + size + 2 > bytes.length) return false; // data + trailing CRLF not all here
    p = dataStart + size + 2;
  }
  return false;
}

// Extract one chunk from `buf` at offset `p`, restartable as bytes arrive.
// Returns "need" (incomplete), "data" (with the next offset) or "end".
function extractChunk(
  buf: Uint8Array,
  p: number,
):
  | { kind: "data"; data: Uint8Array; next: number }
  | { kind: "end" }
  | { kind: "need" } {
  const CRLF = [0x0d, 0x0a];
  const crlf = indexOfBytes(buf, CRLF, p);
  if (crlf < 0) return { kind: "need" }; // size line not fully received
  const sizeLine = new TextDecoder().decode(buf.subarray(p, crlf)).split(";")[0]
    .trim();
  const size = parseInt(sizeLine, 16);
  if (!Number.isFinite(size) || size < 0) return { kind: "end" }; // malformed -> stop
  if (size === 0) {
    // Terminal chunk: complete once the trailer-terminating CRLF is here
    return buf.length >= crlf + 2 + 2 ? { kind: "end" } : { kind: "need" };
  }
  const dataStart = crlf + 2;
  if (dataStart + size + 2 > buf.length) return { kind: "need" }; // data + CRLF
  return {
    kind: "data",
    data: buf.subarray(dataStart, dataStart + size),
    next: dataStart + size + 2,
  };
}

// Body framing: Content-Length, chunked, or read until EOF
type BodyFraming =
  | { mode: "length"; length: number }
  | { mode: "chunked" }
  | { mode: "eof" };

// Stream gate decision. `null` buffers the body; otherwise stream it, decoding `encoding`
// (gzip/br/zstd) incrementally or nothing for identity.
type StreamDecision = { encoding: string | null } | null;
type StreamDecider = (
  status: number,
  headersList: [string, string][],
  framing: BodyFraming,
) => StreamDecision;

// A ReadableStream that pulls framed body bytes off a live connection. On full drain the
// connection goes back to the pool (or is closed); on cancel/abort/error it's always closed.
function makeSocketBodyStream(
  transport: Transport,
  rid: string,
  origin: string,
  leftover: Uint8Array,
  framing: BodyFraming,
  signal: any,
  poolable: boolean,
  // Optional content-coding to decode incrementally. Undefined means identity.
  decoder?: string,
): ReadableStream<Uint8Array> {
  let raw = leftover; // unconsumed bytes already read off the socket
  let remaining = framing.mode === "length" ? framing.length : 0;
  let chunkOffset = 0; // chunked parse cursor into `raw`
  let finished = false;
  let released = false;
  let controllerRef: any = null;
  let onSignalAbort: (() => void) | null = null;

  // Streaming decoder handle, created lazily. It decodes each framed chunk before enqueueing.
  let decoderId: number | null = null;
  if (decoder) {
    const id = (globalThis as any).__andromeda__.internal_decompress_stream_new(
      decoder,
    );
    const n = Number(id);
    // A non-positive handle (an "Error:" string) means decoder creation failed
    if (Number.isInteger(n) && n > 0) {
      decoderId = n;
    } else {
      throw new TypeError(`failed to create ${decoder} decoder: ${id}`);
    }
  }
  // Free the decoder handle without flushing
  const freeDecoder = () => {
    if (decoderId === null) return;
    const id = decoderId;
    decoderId = null;
    try {
      (globalThis as any).__andromeda__.internal_decompress_stream_finish(id);
    } catch (_e) { /* ignore */ }
  };
  // Push framed bytes through the decoder (if any) and enqueue the output. Throws on decode errors.
  const emit = (controller: any, bytes: Uint8Array) => {
    if (decoderId === null) {
      controller.enqueue(bytes);
      return;
    }
    const outHex = (globalThis as any).__andromeda__
      .internal_decompress_stream_push(decoderId, bytesToHex(bytes));
    if (typeof outHex !== "string" || outHex.startsWith("Error:")) {
      throw new Error(`content decode failed: ${outHex}`);
    }
    if (outHex.length > 0) {
      const out = hexToBytes(outHex);
      if (out.length > 0) controller.enqueue(out);
    }
  };
  // Clean end of body: flush the decoder and close
  const closeWithFlush = (controller: any, clean: boolean) => {
    finished = true;
    if (decoderId !== null) {
      const id = decoderId;
      decoderId = null;
      let tailHex: unknown;
      try {
        tailHex = (globalThis as any).__andromeda__
          .internal_decompress_stream_finish(id);
      } catch (_e) {
        tailHex = null;
      }
      if (typeof tailHex === "string" && !tailHex.startsWith("Error:") &&
        tailHex.length > 0) {
        const tail = hexToBytes(tailHex);
        if (tail.length > 0) {
          try {
            controller.enqueue(tail);
          } catch (_e) { /* ignore */ }
        }
      }
    }
    controller.close();
    release(clean);
  };

  // Release the connection once: to the pool on a clean drain, otherwise closed.
  // Also detach the abort listener and free the decoder.
  const release = (clean: boolean) => {
    if (onSignalAbort && signal?.removeEventListener) {
      try {
        signal.removeEventListener("abort", onSignalAbort);
      } catch (_e) { /* ignore */ }
      onSignalAbort = null;
    }
    freeDecoder();
    if (released) return;
    released = true;
    if (clean && poolable && (globalThis as any).__poolRelease?.(origin, rid)) {
      return; // returned to the pool; leave the socket open
    }
    try {
      transport.close(rid);
    } catch (_e) { /* ignore */ }
  };

  // Abort can fire between pulls, so close the connection and error the stream right away
  if (signal && !signal.aborted && signal.addEventListener) {
    onSignalAbort = () => {
      if (finished) return;
      finished = true;
      release(false);
      try {
        controllerRef?.error(signal.reason ?? new Error("aborted"));
      } catch (_e) { /* ignore */ }
    };
    signal.addEventListener("abort", onSignalAbort, { once: true });
  }

  const readMore = async (): Promise<Uint8Array | null> => {
    const chunk = await raceAbort(transport.read(rid, 4096), signal) as
      | string
      | symbol;
    if (chunk === ABORTED_SENTINEL) return null; // aborted
    if (!chunk || (chunk as string).length === 0) return new Uint8Array(0); // EOF
    return hexToBytes(chunk as string);
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      // Keep the controller so abort can error the stream outside pull()
      controllerRef = controller;
    },
    async pull(controller) {
      if (finished) return;
      if (signal?.aborted) {
        finished = true;
        release(false);
        controller.error(signal.reason ?? new Error("aborted"));
        return;
      }
      try {
        if (framing.mode === "length") {
          // Emit what's already buffered first
          if (raw.length === 0 && remaining > 0) {
            const more = await readMore();
            if (more === null) {
              finished = true;
              release(false);
              controller.error(signal?.reason ?? new Error("aborted"));
              return;
            }
            if (more.length === 0) {
              // EOF before Content-Length was satisfied: truncated body
              finished = true;
              release(false);
              controller.error(new Error("Unexpected end of response body"));
              return;
            }
            raw = more;
          }
          if (raw.length > 0) {
            const take = Math.min(raw.length, remaining);
            emit(controller, raw.subarray(0, take));
            raw = raw.subarray(take);
            remaining -= take;
          }
          if (remaining === 0) {
            // Bytes past Content-Length belong to a next message, so don't pool
            closeWithFlush(controller, raw.length === 0);
          }
          return;
        }

        if (framing.mode === "chunked") {
          while (true) {
            const ext = extractChunk(raw, chunkOffset);
            if (ext.kind === "data") {
              chunkOffset = ext.next;
              emit(controller, new Uint8Array(ext.data));
              return;
            }
            if (ext.kind === "end") {
              closeWithFlush(controller, true);
              return;
            }
            // Need more bytes to complete the current chunk
            const more = await readMore();
            if (more === null) {
              finished = true;
              release(false);
              controller.error(signal?.reason ?? new Error("aborted"));
              return;
            }
            if (more.length === 0) {
              finished = true;
              release(false);
              controller.error(new Error("Unexpected end of chunked body"));
              return;
            }
            // Compact consumed bytes so the buffer doesn't grow unbounded
            if (chunkOffset > 0) {
              raw = raw.subarray(chunkOffset);
              chunkOffset = 0;
            }
            raw = concatBytes([raw, more]);
          }
        }

        // eof mode: stream until the server closes the connection
        if (raw.length > 0) {
          const chunk = raw;
          raw = new Uint8Array(0);
          emit(controller, chunk);
          return;
        }
        const more = await readMore();
        if (more === null) {
          finished = true;
          release(false);
          controller.error(signal?.reason ?? new Error("aborted"));
          return;
        }
        if (more.length === 0) {
          // Clean EOF ends the body, but an unframed connection can't be pooled
          closeWithFlush(controller, false);
          return;
        }
        emit(controller, more);
      } catch (e) {
        finished = true;
        release(false);
        controller.error(e);
      }
    },
    cancel() {
      // Reader gave up early, so unread body bytes remain. Close instead of pooling.
      finished = true;
      release(false);
    },
  });
}

// One transport interface over the plain-TCP and TLS ops. `connect` resolves to a rid string,
// read returns a hex chunk ("" on EOF), write takes hex.
interface Transport {
  scheme: string;
  connect: (host: string, port: string | number) => Promise<string>;
  read: (rid: string, size: number) => Promise<string>;
  write: (rid: string, hex: string) => Promise<unknown>;
  close: (rid: string) => Promise<unknown> | unknown;
}

const tlsTransport: Transport = {
  scheme: "https",
  connect: async (host, port) =>
    String(await __andromeda__.internal_tls_connect(host, port)),
  read: (rid, size) => __andromeda__.internal_tls_read(rid, size),
  write: (rid, hex) => __andromeda__.internal_tls_write_hex(rid, hex),
  close: (rid) => __andromeda__.internal_tls_close(rid),
};

const tcpTransport: Transport = {
  scheme: "http",
  connect: async (host, port) => {
    const raw = await __andromeda__.tcp_connect_async(host, String(port));
    const result = JSON.parse(raw);
    if (!result || result.success !== true) {
      throw new Error(result?.error || `TCP connect failed: ${raw}`);
    }
    return String(result.resourceId);
  },
  read: (rid, size) => __andromeda__.tcp_read_async_hex(rid, String(size)),
  write: (rid, hex) => __andromeda__.tcp_write_async_hex(rid, hex),
  close: (rid) => __andromeda__.tcp_close(rid),
};

// Read one HTTP/1.1 response from `rid` up to its framed end, or until EOF when unframed
async function readFramedMessage(
  transport: Transport,
  rid: string,
  signal: any,
  methodIsHead = false,
  // Called once the head is parsed. Returning a decision stops after the head so the body can be streamed.
  onHead?: StreamDecider,
): Promise<
  {
    bytes: Uint8Array;
    aborted: boolean;
    readError: unknown;
    framed: boolean;
    complete: boolean;
    // Set when onHead opted into streaming; the body hasn't been read yet
    stream?: {
      status: number;
      statusText: string;
      headersList: [string, string][];
      framing: BodyFraming;
      leftover: Uint8Array;
      // Content-coding to decode incrementally (undefined = identity)
      decoder?: string;
    };
  }
> {
  const CRLFCRLF = [0x0d, 0x0a, 0x0d, 0x0a];
  let hex = "";
  let bytes = new Uint8Array(0);
  let headEnd = -1;
  let contentLength = -1;
  let chunked = false;
  let noBody = false;
  let framed = false;
  let complete = false;
  let aborted = false;
  let readError: unknown = null;
  const maxRetries = 100_000;
  let retries = 0;

  while (retries < maxRetries) {
    if (signal?.aborted) {
      aborted = true;
      break;
    }
    let chunk: string | symbol;
    try {
      chunk = await raceAbort(transport.read(rid, 4096), signal) as
        | string
        | symbol;
    } catch (e) {
      readError = e;
      break;
    }
    if (chunk === ABORTED_SENTINEL) {
      aborted = true;
      break;
    }
    if (!chunk || (chunk as string).length === 0) break; // EOF
    hex += chunk as string;
    bytes = hexToBytes(hex);

    if (headEnd < 0) {
      headEnd = indexOfBytes(bytes, CRLFCRLF);
      if (headEnd >= 0) {
        const headText = new TextDecoder().decode(bytes.subarray(0, headEnd));
        const clMatch = headText.match(/(^|\r\n)content-length:\s*(\d+)/i);
        if (clMatch) {
          const n = parseInt(clMatch[2], 10);
          if (Number.isFinite(n) && n >= 0) contentLength = n;
        }
        if (/(^|\r\n)transfer-encoding:[^\r\n]*chunked/i.test(headText)) {
          chunked = true;
        }
        // RFC 9112: HEAD and 1xx/204/304 responses have no body regardless of Content-Length.
        // Without this a keep-alive connection would wait for EOF and hang.
        const statusMatch = headText.match(/^HTTP\/\d\.\d\s+(\d{3})/);
        const statusCode = statusMatch ? parseInt(statusMatch[1], 10) : 0;
        if (
          methodIsHead || statusCode === 204 || statusCode === 304 ||
          (statusCode >= 100 && statusCode < 200)
        ) {
          noBody = true;
        }
        framed = noBody || contentLength >= 0 || chunked;

        // Offer bodied responses to the caller for streaming
        if (onHead && !noBody) {
          const framing: BodyFraming = contentLength >= 0
            ? { mode: "length", length: contentLength }
            : chunked
            ? { mode: "chunked" }
            : { mode: "eof" };
          const parsedHead = parseHttp1Response(bytes.subarray(0, headEnd + 4));
          const decision = parsedHead
            ? onHead(parsedHead.status, parsedHead.responseHeaders, framing)
            : null;
          if (parsedHead && decision) {
            // parseHttp1Response set Content-Length to 0 for the empty head-only body.
            // Drop it for a streamed chunked body.
            const dropCL = framing.mode === "chunked" || decision.encoding != null;
            let streamHeaders = parsedHead.responseHeaders;
            if (dropCL || decision.encoding != null) {
              streamHeaders = streamHeaders.filter(([n]) => {
                const ln = n.toLowerCase();
                if (ln === "content-length" && dropCL) return false;
                // Decoding, so drop Content-Encoding (decoded length is unknown)
                if (ln === "content-encoding" && decision.encoding != null) {
                  return false;
                }
                return true;
              });
            }
            return {
              bytes,
              aborted: false,
              readError: null,
              framed,
              complete: false,
              stream: {
                status: parsedHead.status,
                statusText: parsedHead.statusText,
                headersList: streamHeaders,
                framing,
                leftover: bytes.subarray(headEnd + 4),
                decoder: decision.encoding ?? undefined,
              },
            };
          }
        }
      }
    }

    if (headEnd >= 0) {
      if (noBody) {
        complete = true;
        break;
      }
      const bodyStart = headEnd + 4;
      if (contentLength >= 0) {
        if (bytes.length - bodyStart >= contentLength) {
          complete = true;
          break;
        }
      } else if (chunked) {
        if (chunkedComplete(bytes, bodyStart)) {
          complete = true;
          break;
        }
      }
      // Unframed: read until EOF
    }
    retries++;
  }

  return { bytes, aborted, readError, framed, complete };
}

// One HTTP/1.1 chunked frame: <hex length>\r\n<data>\r\n
function chunkFrame(data: Uint8Array): Uint8Array {
  const header = new TextEncoder().encode(`${data.length.toString(16)}\r\n`);
  const out = new Uint8Array(header.length + data.length + 2);
  out.set(header, 0);
  out.set(data, header.length);
  out[out.length - 2] = 0x0d;
  out[out.length - 1] = 0x0a;
  return out;
}

// Terminal chunk of a chunked body
const CHUNKED_TERMINATOR = new Uint8Array([0x30, 0x0d, 0x0a, 0x0d, 0x0a]);

// Returned by buildResponseFromRead when a reused keep-alive connection was dead
const RETRY_FRESH = Symbol("retry-fresh");

// Turn a completed framed read into a transport result (aborted/error, streaming body, or
// buffered response). Returns RETRY_FRESH when a reused connection must be abandoned.
async function buildResponseFromRead(
  transport: Transport,
  rid: string,
  origin: string,
  poolable: boolean,
  reused: boolean,
  attempt: number,
  result: any,
  signal: any,
): Promise<
  { parsed?: any; aborted?: boolean; error?: unknown } | typeof RETRY_FRESH
> {
  if (result.aborted) {
    try {
      await transport.close(rid);
    } catch (_e) { /* ignore */ }
    return { aborted: true };
  }
  if (result.readError !== null) {
    try {
      await transport.close(rid);
    } catch (_e) { /* ignore */ }
    if (reused && attempt === 1) return RETRY_FRESH;
    return { error: result.readError };
  }
  // A reused connection that returned nothing was closed by the server
  if (reused && result.bytes.length === 0 && attempt === 1) {
    try {
      await transport.close(rid);
    } catch (_e) { /* ignore */ }
    return RETRY_FRESH;
  }

  // Streaming: the body stream takes over the connection and pools or closes it on drain
  if (result.stream) {
    const s = result.stream;
    const connValue = (s.headersList.find((
      [n]: [string, string],
    ) => n.toLowerCase() === "connection")?.[1] || "").toLowerCase();
    // eof-framed bodies can't be pooled
    const streamPoolable = poolable && s.framing.mode !== "eof" &&
      connValue !== "close";
    const responseBody = makeSocketBodyStream(
      transport,
      rid,
      origin,
      s.leftover,
      s.framing,
      signal,
      streamPoolable,
      s.decoder,
    );
    return {
      parsed: {
        status: s.status,
        statusText: s.statusText,
        responseHeaders: s.headersList,
        responseBody,
        streaming: true,
      },
    };
  }

  const parsed = parseHttp1Response(result.bytes);
  if (!parsed) {
    try {
      await transport.close(rid);
    } catch (_e) { /* ignore */ }
    if (reused && attempt === 1) return RETRY_FRESH;
    return {
      error: new Error("Invalid or empty HTTP response (no status line)"),
    };
  }

  // Keep alive only if poolable, fully framed and the server didn't ask to close
  const connValue = (parsed.responseHeaders.find((
    [n]: [string, string],
  ) => n.toLowerCase() === "connection")?.[1] || "").toLowerCase();
  const canPool = poolable && result.framed && result.complete &&
    connValue !== "close";
  if (canPool && (globalThis as any).__poolRelease?.(origin, rid)) {
    // Returned to the pool, leave the socket open
  } else {
    try {
      await transport.close(rid);
    } catch (_e) { /* ignore */ }
  }
  return { parsed };
}

// Stream a request body as HTTP/1.1 chunked frames, then read the response.
// Never pooled or retried, since the stream can't be re-read.
async function httpStreamingUploadFetch(
  transport: Transport,
  host: string,
  port: string | number,
  request: any,
  headers: [string, string][] | undefined,
  uploadStream: ReadableStream<Uint8Array>,
  signal: any,
  streamDecider?: StreamDecider,
): Promise<
  { parsed?: any; aborted?: boolean; error?: unknown }
> {
  const origin = `${transport.scheme}://${host}:${port}`;
  const method = (request.method || "GET").toUpperCase();
  let rid: string;
  try {
    rid = await transport.connect(host, port);
  } catch (e) {
    return { error: e };
  }

  const closeRid = async () => {
    try {
      await transport.close(rid);
    } catch (_e) { /* ignore */ }
  };

  try {
    // Chunked head, then one frame per chunk
    const headBytes = serializeHttp1Request(
      request,
      host,
      headers,
      null,
      "close",
      true,
    );
    await transport.write(rid, bytesToHex(headBytes));

    const reader = uploadStream.getReader();
    try {
      while (true) {
        const next = await raceAbort(reader.read(), signal) as
          | ReadableStreamReadResult<Uint8Array>
          | symbol;
        if (next === ABORTED_SENTINEL) {
          try {
            await reader.cancel();
          } catch (_e) { /* ignore */ }
          await closeRid();
          return { aborted: true };
        }
        const { done, value } = next as ReadableStreamReadResult<Uint8Array>;
        if (done) break;
        if (value && value.length > 0) {
          await transport.write(rid, bytesToHex(chunkFrame(value)));
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch (_e) { /* ignore */ }
    }
    await transport.write(rid, bytesToHex(CHUNKED_TERMINATOR));

    const result = await readFramedMessage(
      transport,
      rid,
      signal,
      method === "HEAD",
      streamDecider,
    );
    const built = await buildResponseFromRead(
      transport,
      rid,
      origin,
      false, // never pooled
      false, // never reused
      1,
      result,
      signal,
    );
    if (built === RETRY_FRESH) {
      // Unreachable for a non-reused connection
      await closeRid();
      return { error: new Error("streaming upload: unexpected retry") };
    }
    return built;
  } catch (e) {
    await closeRid();
    return { error: e };
  }
}

// One HTTP/1.1 request over `transport`, reusing a pooled keep-alive connection when possible.
// Returns { parsed }, { aborted: true } or { error }.
async function httpTransportFetch(
  transport: Transport,
  host: string,
  port: string | number,
  request: any,
  headers: [string, string][] | undefined,
  body: Uint8Array | null,
  signal: any,
  // When it opts in for the parsed head, the body is streamed (parsed.responseBody is a ReadableStream)
  streamDecider?: StreamDecider,
  // When set, the request body is sent as chunked frames from this stream
  uploadStream?: ReadableStream<Uint8Array> | null,
  // Optional absolute-form request target when forwarding plain HTTP through a proxy.
  requestTarget?: string,
): Promise<
  { parsed?: any; aborted?: boolean; error?: unknown }
> {
  const origin = `${transport.scheme}://${host}:${port}`;
  const method = (request.method || "GET").toUpperCase();

  // Streaming upload: never pooled or retried
  if (uploadStream) {
    return httpStreamingUploadFetch(
      transport,
      host,
      port,
      request,
      headers,
      uploadStream,
      signal,
      streamDecider,
    );
  }

  // Only bodiless direct GETs are pooled, since they are safe to retry on a dead reused connection.
  const poolable = !requestTarget && method === "GET" && (!body || body.length === 0);
  const reqBytes = serializeHttp1Request(
    request,
    host,
    headers,
    body,
    poolable ? "keep-alive" : "close",
    false,
    requestTarget,
  );
  const reqHex = bytesToHex(reqBytes);

  // At most two attempts so a dead reused connection is retried once fresh.
  for (let attempt = 1; attempt <= 2; attempt++) {
    let rid: string | null = null;
    let reused = false;
    if (poolable && attempt === 1) {
      const pooled = (globalThis as any).__poolAcquire?.(origin);
      if (pooled) {
        rid = pooled;
        reused = true;
      }
    }
    if (rid === null) {
      try {
        rid = await transport.connect(host, port);
      } catch (e) {
        return { error: e };
      }
    }

    let result;
    try {
      await transport.write(rid, reqHex);
      // The decider is consulted inside readFramedMessage once framing is known
      result = await readFramedMessage(
        transport,
        rid,
        signal,
        method === "HEAD",
        streamDecider,
      );
    } catch (e) {
      try {
        await transport.close(rid);
      } catch (_e) { /* ignore */ }
      if (reused && attempt === 1) continue; // dead reused conn -> retry fresh
      return { error: e };
    }

    const built = await buildResponseFromRead(
      transport,
      rid,
      origin,
      poolable,
      reused,
      attempt,
      result,
      signal,
    );
    if (built === RETRY_FRESH) continue; // reused conn was dead -> retry fresh
    return built;
  }
  return { error: new Error("HTTP request failed after reconnect") };
}

/**
 * 4.6. HTTP-network fetch
 * @see SPEC https://fetch.spec.whatwg.org/#http-redirect-fetch
 * @description To HTTP-network fetch, given a fetch params fetchParams, an optional boolean includeCredentials (default false), and an optional boolean forceNewConnection (default false), run these steps
 */
const httpNetworkFetch = async (
  fetchParams: any,
  includeCredentials = false,
  forceNewConnection = false,
  // Optional gate to stream the response body instead of buffering it
  streamDecider?: StreamDecider,
) => {
  const request = fetchParams.request;

  let response: any = null;

  const timingInfo = fetchParams.timingInfo;

  const networkPartitionKey = request.currentURL.origin; // Simplified implementation

  const newConnection = forceNewConnection ? "yes" : "no";

  let connection: any = null;
  switch (request.mode) {
    case "websocket":
      // Let connection be the result of obtaining a WebSocket connection, given request's current URL.
      connection = { type: "websocket", url: request.currentURL };
      break;
    default:
      // Let connection be the result of obtaining a connection, given networkPartitionKey, request's current URL, includeCredentials, and newConnection.
      connection = {
        type: "http",
        url: request.currentURL,
        networkPartitionKey,
        includeCredentials,
        newConnection,
      };
      break;
  }


  // Check if fetchParams is canceled
  if (fetchParams.controller?.state === "aborted") {
    return networkError();
  }

  if (!connection) {
    return networkError();
  }

  if (timingInfo) {
    timingInfo.finalConnectionTimingInfo = Date.now();
  }

  if (
    connection.type === "http" &&
    request.body !== null &&
    request.body?.source === null
  ) {
    return networkError();
  }

  if (timingInfo) {
    timingInfo.finalNetworkRequestStartTime = Date.now();
  }

  try {
    // Make HTTP request
    const requestStartTime = Date.now();

    // Set timingInfo's final network-response start time
    if (timingInfo) {
      timingInfo.finalNetworkResponseStartTime = requestStartTime;
    }

    // Prepare headers for request
    const headers = request.headersList || getHeadersAsList(request.headers);

    // Check protocol
    if (
      request.currentURL.protocol !== "http:" &&
      request.currentURL.protocol !== "https:"
    ) {
      return networkError();
    }

    // A streaming upload body is written as chunked frames by the transport.
    // Other bodies are read to bytes and sent with a Content-Length.
    let requestBodyBytes: Uint8Array | null = null;
    let uploadStream: ReadableStream<Uint8Array> | null = null;
    if (request.streamingUpload && request.bodyInner) {
      uploadStream = request.bodyInner.stream as ReadableStream<Uint8Array>;
    } else if (request.bodyInner?._cachedBytes instanceof Uint8Array) {
      requestBodyBytes = request.bodyInner._cachedBytes;
    } else if (
      request.bodyInner && typeof request.bodyInner.consume === "function"
    ) {
      try {
        requestBodyBytes = await request.bodyInner.consume();
        // Cache buffered bytes on bodyInner so 307 and 308 redirects can replay them.
        request.bodyInner._cachedBytes = requestBodyBytes;
      } catch (e) {
        return networkError({ cause: e });
      }
    } else if (request.body instanceof Uint8Array) {
      requestBodyBytes = request.body;
    } else if (typeof request.body === "string") {
      requestBodyBytes = new TextEncoder().encode(request.body);
    }

    let status = 200;
    let statusText = "OK";
    let responseBody: Uint8Array | ReadableStream<Uint8Array> | null = null;
    let responseHeaders: [string, string][] = [];
    // responseBody is a live socket-backed ReadableStream, not a Uint8Array
    let streaming = false;

    const resolveProxyUrl = (protocol: string, hostname: string, port: number): URL | null => {
      const proxyStr = __andromeda__.internal_fetch_resolve_proxy(protocol, hostname, port);
      if (!proxyStr) return null;
      try {
        return new URL(proxyStr);
      } catch {
        return null;
      }
    };

    // Plain TCP, TLS, or proxied connection via httpTransportFetch.
    {
      const isHttps = request.currentURL.protocol === "https:";
      const targetHost = request.currentURL.hostname;
      const targetPort = request.currentURL.port || (isHttps ? 443 : 80);
      const signal: any = (request as any).signal || null;
      const proxyUrl = resolveProxyUrl(request.currentURL.protocol, targetHost, Number(targetPort));

      let transport: Transport = isHttps ? tlsTransport : tcpTransport;
      let connectHost = targetHost;
      let connectPort: string | number = targetPort;
      let effectiveHeaders = headers;
      let requestTarget: string | undefined;

      if (proxyUrl) {
        const proxyHost = proxyUrl.hostname;
        const proxyPort = proxyUrl.port || (proxyUrl.protocol === "https:" ? 443 : 80);
        const proxyAuth = proxyUrl.username || proxyUrl.password ?
          `Basic ${btoa(`${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`)}` :
          null;

        if (!isHttps) {
          // Plain HTTP over an HTTP proxy uses absolute-form request targets.
          transport = tcpTransport;
          connectHost = proxyHost;
          connectPort = proxyPort;
          requestTarget = request.currentURL.href;
          if (proxyAuth) {
            effectiveHeaders = [...(headers || []), ["Proxy-Authorization", proxyAuth]];
          }
        } else {
          // HTTPS over an HTTP proxy tunnels via CONNECT then upgrades to TLS via startTls.
          const tunnelConns = new Map<string, Conn>();
          let nextTunnelId = 1;
          transport = {
            scheme: "https",
            async connect(): Promise<string> {
              const { connectConnection, startTls } = await import("andromeda:sockets");
              const rawConn = await connectConnection({
                hostname: proxyHost,
                port: Number(proxyPort),
              });
              const authority = `${targetHost}:${targetPort}`;
              let connectReq = `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n`;
              if (proxyAuth) connectReq += `Proxy-Authorization: ${proxyAuth}\r\n`;
              connectReq += "\r\n";
              await rawConn.write(new TextEncoder().encode(connectReq));

              let headBuf = new Uint8Array(0);
              const scratch = new Uint8Array(4096);
              let headEnd = -1;
              while (headEnd < 0) {
                const n = await rawConn.read(scratch);
                if (n === null) {
                  rawConn.close();
                  throw new Error("Proxy closed connection during CONNECT");
                }
                const next = new Uint8Array(headBuf.length + n);
                next.set(headBuf, 0);
                next.set(scratch.subarray(0, n), headBuf.length);
                headBuf = next;
                for (let i = 0; i <= headBuf.length - 4; i++) {
                  if (headBuf[i] === 13 && headBuf[i + 1] === 10 && headBuf[i + 2] === 13 && headBuf[i + 3] === 10) {
                    headEnd = i;
                    break;
                  }
                }
              }
              const statusLine = new TextDecoder().decode(headBuf.subarray(0, headEnd)).split("\r\n")[0] || "";
              const statusCode = Number(statusLine.split(" ")[1]);
              if (statusCode < 200 || statusCode >= 300) {
                rawConn.close();
                throw new Error(`Proxy CONNECT failed with HTTP ${statusCode}`);
              }
              const tlsConn = await startTls(rawConn, { hostname: targetHost });
              const tid = `proxy-${nextTunnelId++}`;
              tunnelConns.set(tid, tlsConn);
              return tid;
            },
            async write(rid: string, hex: string): Promise<void> {
              const c = tunnelConns.get(rid);
              if (!c) throw new Error("Closed proxy tunnel");
              await c.write(hexToBytes(hex));
            },
            async read(rid: string): Promise<string> {
              const c = tunnelConns.get(rid);
              if (!c) return "";
              const buf = new Uint8Array(32768);
              const n = await c.read(buf);
              if (n === null || n === 0) return "";
              return bytesToHex(buf.subarray(0, n));
            },
            async close(rid: string): Promise<void> {
              const c = tunnelConns.get(rid);
              tunnelConns.delete(rid);
              try {
                c?.close();
              } catch {
                // Ignore close errors.
              }
            },
          };
          connectHost = targetHost;
          connectPort = targetPort;
        }
      }

      const result = await httpTransportFetch(
        transport,
        connectHost,
        connectPort,
        request,
        effectiveHeaders,
        requestBodyBytes,
        signal,
        streamDecider,
        uploadStream,
        requestTarget,
      );

      if (result.aborted) {
        return networkError({ cause: signal?.reason });
      }
      if (result.error !== undefined) {
        return networkError({ cause: result.error });
      }
      // Without error/abort, parsed is always set
      const parsed = result.parsed;
      status = parsed.status;
      statusText = parsed.statusText;
      responseHeaders = parsed.responseHeaders;
      responseBody = parsed.responseBody;
      streaming = parsed.streaming === true;
    }

    // Decode Content-Encoding. Streamed bodies are already decoded and pass through.
    if (!streaming) {
      const decoded = applyContentEncodings(responseHeaders, responseBody);
      if (decoded === null) {
        return networkError({
          cause: new Error("Failed to decode Content-Encoding"),
        });
      }
      responseHeaders = decoded.headers;
      responseBody = decoded.body;
    }

    // Handle interim responses (100-199 range)
    if (status >= 100 && status <= 199) {
      if (timingInfo && timingInfo.firstInterimNetworkResponseStartTime === 0) {
        timingInfo.firstInterimNetworkResponseStartTime =
          timingInfo.finalNetworkResponseStartTime;
      }

      if (request.mode === "websocket" && status === 101) {
        // WebSocket upgrade complete
      }

      if (status === 103 && fetchParams.processEarlyHintsResponse) {
        // Process early hints response
        fetchParams.processEarlyHintsResponse(response);
      }
    }

    // Create the response object
    response = {
      type: "basic",
      status: status,
      statusText: statusText,
      headersList: responseHeaders,
      body: responseBody,
      urlList: [request.currentURL],
      ok: status >= 200 && status < 300,
      redirected: false,
      rangeRequestedFlag: false,
      aborted: false,
      timingAllowPassedFlag: true,
    };
  } catch (error) {
    return networkError({ cause: error });
  }

  // TODO Support TLS client certificate selection.

  // To transmit request's body, run these steps
  try {
    if (request.body === null && fetchParams.processRequestEndOfBody) {
      // Queue task to run processRequestEndOfBody
      setTimeout(() => {
        if (
          fetchParams.processRequestEndOfBody &&
          !fetchParams.controller?.aborted
        ) {
          fetchParams.processRequestEndOfBody();
        }
      }, 0);
    } //  2. Otherwise, if body is non-null:
    else if (request.body !== null) {
      const processBodyChunk = (bytes: Uint8Array) => {
        if (fetchParams.controller?.state === "aborted") {
          return;
        }
        // TODO Transmit request body chunks over the connection.
        if (fetchParams.processRequestBodyChunkLength) {
          fetchParams.processRequestBodyChunkLength(bytes.length);
        }
      };

      const processEndOfBody = () => {
        if (fetchParams.controller?.state === "aborted") {
          return;
        }
        if (fetchParams.processRequestEndOfBody) {
          fetchParams.processRequestEndOfBody();
        }
      };

      const processBodyError = (e: any) => {
        if (fetchParams.controller?.state === "aborted") {
          return;
        }
        if (e?.name === "AbortError") {
          if (fetchParams.controller?.abort) {
            fetchParams.controller.abort();
          }
        } else {
          if (fetchParams.controller?.terminate) {
            fetchParams.controller.terminate();
          }
        }
      };

      try {
        if (request.body instanceof Uint8Array) {
          processBodyChunk(request.body);
        } else if (typeof request.body === "string") {
          processBodyChunk(new TextEncoder().encode(request.body));
        }
        processEndOfBody();
      } catch (error) {
        processBodyError(error);
      }
    }
  } catch (error) {
    return networkError();
  }

  if (fetchParams.controller?.state === "aborted") {
    // TODO Signal cancellation to the HTTP/2 peer.
    return networkError();
  }

  let buffer = new Uint8Array(0);

  const pullAlgorithm = () => {
    return new Promise<void>((resolve) => {
      // Simplified implementation
      setTimeout(() => {
        if (fetchParams.controller?.state !== "aborted") {
          resolve();
        }
      }, 0);
    });
  };

  const cancelAlgorithm = (reason: any) => {
    if (fetchParams.controller?.abort) {
      fetchParams.controller.abort(reason);
    }
  };

  if (response && response.body) {
    // Response body is already set from earlier processing
  }

  // 15. If includeCredentials is true, store Set-Cookie headers in the cookie jar
  // against the request URL.
  if (includeCredentials && response && Array.isArray(response.headersList)) {
    const handleSetCookie = (globalThis as any).__handleSetCookie;
    const reqUrl = request.currentURL?.href ||
      (request.currentURL ? String(request.currentURL) : null);
    if (typeof handleSetCookie === "function" && reqUrl) {
      for (const [name, value] of response.headersList) {
        if (name.toLowerCase() === "set-cookie") {
          try {
            handleSetCookie(value, reqUrl);
          } catch (_e) {
            // A malformed Set-Cookie must never break the fetch
          }
        }
      }
    }
  }

  if (response) {
    try {
      // Handle response body streaming
      if (response.body instanceof Uint8Array) {
        const bytes = response.body;

        // Extract Content-Encoding header
        const contentEncodingHeader = response.headersList.find(
          ([name]: [string, string]) =>
            name.toLowerCase() === "content-encoding",
        );
        const codings = contentEncodingHeader ? [contentEncodingHeader[1]] : [];

        let filteredCoding = "";
        if (codings.length === 0) {
          filteredCoding = "";
        } else if (codings.length > 1) {
          filteredCoding = "multiple";
        } else {
          filteredCoding = codings[0].toLowerCase();
        }

        // Set response body info (simplified)
        if (!response.bodyInfo) {
          response.bodyInfo = {
            contentEncoding: filteredCoding,
            encodedSize: bytes.length,
            decodedSize: bytes.length,
          };
        }

        // Append bytes to buffer
        const newBuffer = new Uint8Array(buffer.length + bytes.length);
        newBuffer.set(buffer);
        newBuffer.set(bytes, buffer.length);
        buffer = newBuffer;
      }
    } catch (error) {
      // If error occurs during streaming, return network error
      return networkError();
    }
  }

  // Handle abort cases
  if (fetchParams.controller?.state === "aborted") {
    if (response) {
      response.aborted = true;
    }
    return networkError();
  }

  return response || networkError();
};
/**
 * @see https://fetch.spec.whatwg.org/#http-redirect-fetch
 * @description To HTTP-redirect fetch, given a fetch params fetchParams and a response response, run these steps
 */
const httpRedirectFetch = async (fetchParams: any, response: any) => {
  const request = fetchParams.request;

  const internalResponse = response?.internalResponse || response;

  let locationURL: URL | null = null;
  const locationHeader = internalResponse.headersList?.find(
    ([name]: [string, string]) => name.toLowerCase() === "location",
  );
  if (locationHeader && locationHeader[1]) {
    try {
      locationURL = new URL(locationHeader[1], request.currentURL);
      // Preserve fragment from request's current URL if exists
      if (request.currentURL.hash) {
        locationURL.hash = request.currentURL.hash;
      }
    } catch (e) {
      // Invalid URL, return network error
      return networkError();
    }
  }

  if (locationURL === null) {
    return response;
  }

  if (locationURL.protocol !== "http:" && locationURL.protocol !== "https:") {
    return networkError();
  }

  if (!request.redirectCount) {
    request.redirectCount = 0;
  }
  if (request.redirectCount >= 20) {
    return networkError();
  }

  request.redirectCount++;

  // Clone before the redirect-specific deletes below. The internal request
  // shares headers with the user's Request object, so mutating in place
  // would leak Authorization / body-header drops back to the caller.
  if (request.headers instanceof Headers) {
    const originalGuard = (request.headers as any).guard;
    const cloned = new Headers();
    request.headers.forEach((value: string, name: string) => {
      cloned.append(name, value);
    });
    // Carry the guard over; new Headers() starts at "none".
    if (originalGuard && (globalThis as any).setHeadersGuard) {
      (globalThis as any).setHeadersGuard(cloned, originalGuard);
    }
    request.headers = cloned;
  }
  if (Array.isArray(request.headersList)) {
    request.headersList = [...request.headersList];
  }

  if (
    request.mode === "cors" &&
    (locationURL.username || locationURL.password) &&
    request.origin !== locationURL.origin
  ) {
    return networkError();
  }

  if (
    request.responseTainting === "cors" &&
    (locationURL.username || locationURL.password)
  ) {
    return networkError();
  }

  if (
    internalResponse.status !== 303 &&
    request.body !== null &&
    request.body?.source === null
  ) {
    return networkError();
  }

  if (
    ((internalResponse.status === 301 || internalResponse.status === 302) &&
      request.method === "POST") ||
    (internalResponse.status === 303 &&
      request.method !== "GET" &&
      request.method !== "HEAD")
  ) {
    request.method = "GET";
    request.body = null;
    // Also clear captured body buffers so the POST body is not re-sent on the redirected GET.
    request.bodyInner = null;
    request._cachedBodyBytes = null;

    const requestBodyHeaders = [
      "content-encoding",
      "content-language",
      "content-location",
      "content-type",
      "content-length",
    ];
    if (request.headers instanceof Headers) {
      for (const header of requestBodyHeaders) {
        request.headers.delete(header);
      }
    }
    // Update headersList too, since that's what goes on the wire
    if (Array.isArray(request.headersList)) {
      request.headersList = request.headersList.filter(
        ([name]: [string, string]) =>
          !requestBodyHeaders.includes(name.toLowerCase()),
      );
    }
  }

  if (request.currentURL.origin !== locationURL.origin) {
    // CORS non-wildcard request-header names include at minimum "authorization"
    const corsNonWildcardHeaders = ["authorization"];
    if (request.headers instanceof Headers) {
      for (const header of corsNonWildcardHeaders) {
        request.headers.delete(header);
      }
    }
    // Update headersList too (it's what goes on the wire)
    if (Array.isArray(request.headersList)) {
      request.headersList = request.headersList.filter(
        ([name]: [string, string]) =>
          !corsNonWildcardHeaders.includes(name.toLowerCase()),
      );
    }
  }

  if (request.body !== null && request.body.source) {
    // TODO Recreate the body safely for redirected requests.
  }

  const timingInfo = fetchParams.timingInfo;

  if (timingInfo) {
    timingInfo.redirectEndTime = Date.now();
    timingInfo.postRedirectStartTime = Date.now();
  }

  if (timingInfo && timingInfo.redirectStartTime === 0) {
    timingInfo.redirectStartTime = timingInfo.startTime;
  }

  if (!request.urlList) {
    request.urlList = [];
  }
  request.urlList.push(locationURL);

  const referrerPolicyHeader = internalResponse.headersList?.find(
    ([name]: [string, string]) => name.toLowerCase() === "referrer-policy",
  );
  if (referrerPolicyHeader && referrerPolicyHeader[1]) {
    const policy = referrerPolicyHeader[1].trim();
    // Valid referrer policies per spec
    const validPolicies = [
      "no-referrer",
      "no-referrer-when-downgrade",
      "same-origin",
      "origin",
      "strict-origin",
      "origin-when-cross-origin",
      "strict-origin-when-cross-origin",
      "unsafe-url",
    ];
    if (validPolicies.includes(policy)) {
      request.referrerPolicy = policy;
    }
  }

  let recursive = true;

  if (request.redirectMode === "manual") {
    if (request.mode !== "navigate") {
      throw new Error(
        "Assertion failed: manual redirect mode requires navigate mode",
      );
    }
    recursive = false;
  }

  request.currentURL = locationURL;
  const redirectedResponse = await mainFetch(fetchParams, recursive);
  // Flag the response as redirected and carry the full URL list, so
  // Response.url ends up as the final URL rather than the original.
  if (redirectedResponse && redirectedResponse.type !== "error") {
    redirectedResponse.redirected = true;
    const internal = redirectedResponse.internalResponse || redirectedResponse;
    internal.redirected = true;
    internal.urlList = [...request.urlList];
    if (redirectedResponse !== internal) {
      redirectedResponse.urlList = [...request.urlList];
    }
  }
  return redirectedResponse;
};

// Build an internal response from a cache entry, copying headers and body so the cache isn't mutated
const responseFromCachedEntry = (
  cached: any,
  currentURL: any,
  cacheState: string,
) => ({
  type: "basic",
  status: cached.status,
  statusText: cached.statusText,
  headersList: (cached.headersList || []).map((
    p: [string, string],
  ) => [p[0], p[1]] as [string, string]),
  body: cached.body instanceof Uint8Array ? new Uint8Array(cached.body) : null,
  urlList: [currentURL],
  ok: cached.status >= 200 && cached.status < 300,
  redirected: false,
  rangeRequestedFlag: false,
  aborted: false,
  timingAllowPassedFlag: true,
  cacheState,
});

/**
 * @see https://fetch.spec.whatwg.org/#http-network-or-cache-fetch
 * @description To HTTP-network-or-cache fetch, given a fetch params fetchParams, an optional boolean isAuthenticationFetch (default false), and an optional boolean isNewConnectionFetch (default false), run these steps
 */
const httpNetworkOrCacheFetch = async (
  fetchParams: any,
  isAuthenticationFetch = false,
  isNewConnectionFetch = false,
) => {
  const request = fetchParams.request;

  let httpFetchParams = null;

  let httpRequest = null;

  let response = null;

  let storedResponse = null;

  let httpCache = null;

  let revalidatingFlag = false;

  if (
    request.traversable === "no-traversable" &&
    request.redirectMode === "error"
  ) {
    httpFetchParams = fetchParams;
    httpRequest = request;
  } else {
    httpRequest = { ...request };
    // `new Headers(req)` would yield an empty Headers here (fillHeaders does
    // not iterate Headers instances), so clone via forEach + append.
    if (request.headers instanceof Headers) {
      const originalGuard = (request.headers as any).guard;
      const cloned = new Headers();
      request.headers.forEach((value: string, name: string) => {
        cloned.append(name, value);
      });
      if (originalGuard && (globalThis as any).setHeadersGuard) {
        (globalThis as any).setHeadersGuard(cloned, originalGuard);
      }
      httpRequest.headers = cloned;
    }
    if (Array.isArray(request.headersList)) {
      httpRequest.headersList = [...request.headersList];
    }
    httpFetchParams = { ...fetchParams };
    httpFetchParams.request = httpRequest;
  }

  //  3. Let includeCredentials be true if one of
  //     - request's credentials mode is "include"
  //     - request's credentials mode is "same-origin" and request's response tainting is "basic"
  //     is true; otherwise false.
  // There's no real origin here (request.origin is "client"), so the basic-tainting check
  // would suppress all credentials. Only "omit" suppresses them.
  let includeCredentials = httpRequest.credentialsMode === "include" ||
    httpRequest.credentialsMode === "same-origin";

  // TODO Implement Cross-Origin-Embedder-Policy check

  const contentLength = httpRequest.body?.length || null;

  let contentLengthHeaderValue = null;

  if (
    httpRequest.body === null &&
    (httpRequest.method === "POST" || httpRequest.method === "PUT")
  ) {
    contentLengthHeaderValue = "0";
  }

  if (contentLength !== null) {
    contentLengthHeaderValue = String(contentLength);
  }

  if (contentLengthHeaderValue !== null) {
    setRequestHeader(httpRequest, "Content-Length", contentLengthHeaderValue);
  }

  if (contentLength !== null && httpRequest.keepalive === true) {
    let inflightKeepaliveBytes = 0;

    // TODO Implement keepalive tracking

    if (contentLength + inflightKeepaliveBytes > 65536) {
      return networkError();
    }
  }

  if (httpRequest.referrer && typeof httpRequest.referrer !== "string") {
    const referrerValue = httpRequest.referrer.href ||
      String(httpRequest.referrer);
    setRequestHeader(httpRequest, "Referer", referrerValue);
  }

  // No Origin or Sec-Fetch-* headers. A server runtime has no origin to report (the
  // WinterTC deviation), and Fetch Metadata headers claiming a cross-site CORS request
  // get rejected by servers with isolation policies, Google's push service among them.

  if (httpRequest.initiator === "prefetch") {
    setRequestHeader(httpRequest, "Sec-Purpose", "prefetch");
  }

  if (!hasRequestHeader(httpRequest, "User-Agent")) {
    const runtimeVersion = typeof (__andromeda__ as any).internal_get_version === "function" ?
      (__andromeda__ as any).internal_get_version() :
      "0.0.0";
    setRequestHeader(httpRequest, "User-Agent", `Andromeda/${runtimeVersion}`);
  }

  if (
    httpRequest.cacheMode === "default" &&
    (hasRequestHeader(httpRequest, "If-Modified-Since") ||
      hasRequestHeader(httpRequest, "If-None-Match") ||
      hasRequestHeader(httpRequest, "If-Unmodified-Since") ||
      hasRequestHeader(httpRequest, "If-Match") ||
      hasRequestHeader(httpRequest, "If-Range"))
  ) {
    httpRequest.cacheMode = "no-store";
  }

  if (
    httpRequest.cacheMode === "no-cache" &&
    !httpRequest.preventNoCacheCacheControlHeaderModificationFlag &&
    !hasRequestHeader(httpRequest, "Cache-Control")
  ) {
    setRequestHeader(httpRequest, "Cache-Control", "max-age=0");
  }

  if (
    httpRequest.cacheMode === "no-store" ||
    httpRequest.cacheMode === "reload"
  ) {
    if (!hasRequestHeader(httpRequest, "Pragma")) {
      setRequestHeader(httpRequest, "Pragma", "no-cache");
    }
    if (!hasRequestHeader(httpRequest, "Cache-Control")) {
      setRequestHeader(httpRequest, "Cache-Control", "no-cache");
    }
  }

  if (
    hasRequestHeader(httpRequest, "Range") &&
    !hasRequestHeader(httpRequest, "Accept-Encoding")
  ) {
    setRequestHeader(httpRequest, "Accept-Encoding", "identity");
  }

  // TODO Implement additional HTTP headers (Accept-Encoding, Connection, DNT, Host)

  if (includeCredentials) {
    //  1. Append a request `Cookie` header for httpRequest from the cookie jar
    const generateCookieHeader = (globalThis as any).__generateCookieHeader;
    if (generateCookieHeader && !hasRequestHeader(httpRequest, "Cookie")) {
      const cookieHeader = generateCookieHeader(
        httpRequest.currentURL.href || String(httpRequest.currentURL),
      );
      if (cookieHeader) {
        setRequestHeader(httpRequest, "Cookie", cookieHeader);
      }
    }

    if (!hasRequestHeader(httpRequest, "Authorization")) {
      // Check if we have stored credentials for this origin
      const getStoredCredentials = (globalThis as any).getStoredCredentials;
      if (getStoredCredentials) {
        const requestURL = new URL(
          httpRequest.currentURL.href || String(httpRequest.currentURL),
        );
        const origin = requestURL.origin;

        // Try to get credentials for common realm (empty string means any realm)
        const credentials = getStoredCredentials(origin, "");
        if (credentials) {
          // Generate Basic auth header from stored credentials
          const generateBasicAuth = (globalThis as any).generateBasicAuth;
          if (generateBasicAuth) {
            const authHeader = generateBasicAuth(
              credentials.username,
              credentials.password,
            );
            setRequestHeader(httpRequest, "Authorization", authHeader);
          }
        }
      }
    }
  }

  // TODO Implement proxy authentication

  // 23. In-memory, process-global HTTP cache (http_cache.ts). httpCache is just a non-null marker.
  httpCache = (globalThis as any).__cacheGet ? {} : null;
  // Cache mode from the request's `cache` option
  httpRequest.cacheMode = httpRequest.cacheMode || request.cache || "default";

  if (httpCache === null) {
    httpRequest.cacheMode = "no-store";
  }

  // 25. If httpRequest's cache mode is neither "no-store" nor "reload", look up a stored
  // response: serve fresh hits, serve stale for force-cache/only-if-cached, else revalidate.
  if (
    httpCache !== null &&
    httpRequest.cacheMode !== "no-store" &&
    httpRequest.cacheMode !== "reload"
  ) {
    const cacheGet = (globalThis as any).__cacheGet;
    const entry = typeof cacheGet === "function" ? cacheGet(httpRequest) : null;
    if (entry) {
      const now = Date.now();
      const mode = httpRequest.cacheMode;
      const fresh = (globalThis as any).__cacheIsFresh(entry, now);
      if (mode === "force-cache" || mode === "only-if-cached") {
        // Serve the stored response regardless of freshness
        response = responseFromCachedEntry(
          entry.response,
          httpRequest.currentURL,
          "local",
        );
      } else if (fresh && mode !== "no-cache") {
        // Fresh hit
        response = responseFromCachedEntry(
          entry.response,
          httpRequest.currentURL,
          "local",
        );
      } else if ((globalThis as any).__cacheIsRevalidatable(entry)) {
        // Stale or no-cache: revalidate, keeping the entry so a 304 can reuse its body
        const cond = (globalThis as any).__cacheBuildConditionalHeaders(entry);
        if (cond) {
          for (const [n, v] of cond) setRequestHeader(httpRequest, n, v);
          revalidatingFlag = true;
          storedResponse = entry;
        }
      }
      // Otherwise stale and not revalidatable, so fetch from the network
    }
  }

  if (fetchParams.controller?.state === "aborted") {
    return networkError();
  }

  if (response === null) {
    if (httpRequest.cacheMode === "only-if-cached") {
      return networkError();
    }

    // Stream the body only when it won't be cached and is identity or a single
    // gzip/br/zstd coding. Everything else uses the buffered decode path.
    const STREAMABLE_CODINGS = new Set(["gzip", "x-gzip", "br", "zstd"]);
    const streamDecider: StreamDecider = (status, headersList, _framing) => {
      const willStore = httpCache !== null &&
        httpRequest.cacheMode !== "no-store" &&
        (globalThis as any).__cacheIsCacheable?.(httpRequest, {
          status,
          headersList,
        }) === true;
      if (willStore) return null;

      // Collect the content-coding list
      const codings = headersList
        .filter(([n]) => n.toLowerCase() === "content-encoding")
        .map(([, v]) => v)
        .join(",")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length > 0 && s !== "identity");
      if (codings.length === 0) return { encoding: null }; // identity
      // Only a single supported coding streams
      if (codings.length === 1 && STREAMABLE_CODINGS.has(codings[0])) {
        return { encoding: codings[0] };
      }
      return null;
    };

    // 10.2. Let forwardResponse be the result of running HTTP-network fetch given httpFetchParams, includeCredentials, and isNewConnectionFetch.
    const forwardResponse = await httpNetworkFetch(
      httpFetchParams,
      includeCredentials,
      isNewConnectionFetch,
      streamDecider,
    );

    if (
      [
        "POST",
        "PUT",
        "DELETE",
        "CONNECT",
        "OPTIONS",
        "TRACE",
        "PATCH",
      ].includes(httpRequest.method) &&
      forwardResponse?.status >= 200 &&
      forwardResponse?.status <= 399
    ) {
      const invalidate = (globalThis as any).__cacheInvalidate;
      if (typeof invalidate === "function") {
        const targetHref = httpRequest.currentURL?.href || String(httpRequest.currentURL);
        invalidate(targetHref);
        const forwardHeaders: [string, string][] = forwardResponse.headersList || [];
        for (const [hName, hVal] of forwardHeaders) {
          const lower = hName.toLowerCase();
          if (lower === "location" || lower === "content-location") {
            try {
              invalidate(new URL(hVal, targetHref).href);
            } catch {
              // Ignore malformed location headers.
            }
          }
        }
      }
      storedResponse = null;
    }

    // 10.4. If the revalidatingFlag is set and forwardResponse's status is 304,
    // update the stored response's headers, reuse its body, and mark validated.
    if (revalidatingFlag && forwardResponse?.status === 304 && storedResponse) {
      const updated = (globalThis as any).__cacheUpdateOnNotModified(
        storedResponse,
        forwardResponse,
      );
      response = responseFromCachedEntry(
        updated,
        httpRequest.currentURL,
        "validated",
      );
    }

    // 10.5. If response is null, set it to forwardResponse and store it if permitted.
    if (response === null) {
      response = forwardResponse;
      // 10.5.2. Store httpRequest and forwardResponse in httpCache.
      if (
        httpCache !== null &&
        httpRequest.cacheMode !== "no-store" &&
        forwardResponse &&
        forwardResponse.type !== "error"
      ) {
        try {
          (globalThis as any).__cacheStore(httpRequest, forwardResponse);
        } catch (_e) {
          // A cache-store failure must never break the fetch
        }
      }
    }
  }

  if (response && httpRequest.urlList) {
    response.urlList = [...httpRequest.urlList];
  }

  if (hasRequestHeader(httpRequest, "Range")) {
    response.rangeRequestedFlag = true;
  }

  if (response) {
    response.requestIncludesCredentials = includeCredentials;
  }

  if (
    response?.status === 401 &&
    httpRequest.responseTainting !== "cors" &&
    includeCredentials &&
    request.window
  ) {
    // TODO Implement authentication challenge handling
    // This would show authentication dialog and retry request
  }

  if (response?.status === 407) {
    // TODO Implement proxy authentication challenge handling
  }

  if (
    response?.status === 421 &&
    !isNewConnectionFetch &&
    (request.body === null || (request.body && request.body.source))
  ) {
    // TODO Implement HTTP/2 connection coalescing retry logic
    // This would retry the request on a new connection
  }

  if (isAuthenticationFetch) {
    // TODO Create authentication entry
  }

  return response;
};

const cacheFetchApply = Reflect.apply;
const CacheAbortController = AbortController;
const cacheControllerSignal = Object.getOwnPropertyDescriptor(CacheAbortController.prototype, "signal")!.get!;
const cacheControllerAbort = CacheAbortController.prototype.abort;
const cacheRequestSignal = Object.getOwnPropertyDescriptor(Request.prototype, "signal")!.get!;
const cacheSignalAborted = __andromeda__.internal_abort_signal_aborted;
const cacheSignalReason = __andromeda__.internal_abort_signal_reason;
const cacheSignalAdd = __andromeda__.internal_abort_signal_add;
const cacheSignalRemove = __andromeda__.internal_abort_signal_remove;
(globalThis as any).__andromeda__?.internal_cache_register?.("fetch", (action: string, request: any, batch: any) => {
  if (action === "controller") return new CacheAbortController();
  if (action === "abort") return cacheFetchApply(cacheControllerAbort, request, []);
  const controller = new CacheAbortController();
  const sources = [cacheFetchApply(cacheRequestSignal, request, []), cacheFetchApply(cacheControllerSignal, batch, [])];
  const algorithms: (() => void)[] = [];
  for (let i = 0; i < sources.length; i++) {
    const source = sources[i];
    const abort = () => cacheFetchApply(cacheControllerAbort, controller, [cacheSignalReason(source)]);
    if (cacheSignalAborted(source)) { abort(); break; }
    cacheSignalAdd(source, abort);
    algorithms[i] = abort;
  }
  const cleanup = () => {
    for (let i = 0; i < algorithms.length; i++) if (algorithms[i]) cacheSignalRemove(sources[i], algorithms[i]);
  };
  try {
    return { promise: andromedaFetch(request, { signal: cacheFetchApply(cacheControllerSignal, controller, []) }), cleanup };
  } catch (error) { cleanup(); throw error; }
});
