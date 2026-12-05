// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// HTTP/1.1 server with keep-alive, chunked request/response streaming, and WebSocket upgrades.
// deno-lint-ignore-file no-explicit-any

type ServeHandler = (req: Request) => Response | Promise<Response>;

interface ServeOptions {
  port?: number;
  hostname?: string;
  handler?: ServeHandler;
  onListen?: (params: { hostname: string; port: number }) => void;
  reusePort?: boolean;
  parallel?: number;
  entry?: string | URL;
}

const httpEncoder = new TextEncoder();
const httpDecoder = new TextDecoder();
const CRLF = [0x0d, 0x0a];
const CRLFCRLF = [0x0d, 0x0a, 0x0d, 0x0a];
const MAX_REQUEST_BYTES = 64 * 1024 * 1024;
const MAX_KEEPALIVE_REQUESTS = 1000;

function hexToBytes(hex: string): Uint8Array {
  if (!hex) return new Uint8Array(0);
  const len = hex.length >> 1;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return out;
}

function indexOfBytes(hay: Uint8Array, needle: number[], from = 0): number {
  outer:
  for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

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

function headerValueFromHead(headText: string, name: string): string | null {
  const re = new RegExp(`(^|\\r\\n)${name}:\\s*([^\\r\\n]*)`, "i");
  const m = headText.match(re);
  return m ? m[2].trim() : null;
}

function parseHttpHead(headBytes: Uint8Array): {
  method: string;
  path: string;
  version: string;
  headers: Headers;
} {
  const headText = httpDecoder.decode(headBytes);
  const lines = headText.split("\r\n");
  const requestLine = (lines[0] || "").split(" ");
  const method = requestLine[0] || "GET";
  const path = requestLine[1] || "/";
  const version = requestLine[2] || "HTTP/1.1";

  const headers = new Headers();
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line === "") break;
    const colonIndex = line.indexOf(":");
    if (colonIndex > 0) {
      const key = line.substring(0, colonIndex).trim();
      const value = line.substring(colonIndex + 1).trim();
      headers.append(key, value);
    }
  }

  return { method, path, version, headers };
}

/**
 * Decode an HTTP/1.1 chunked body from `buf` starting at `start`.
 * Returns null if more bytes are needed, or `{ body, endOffset }` when complete.
 */
function tryDecodeChunked(
  buf: Uint8Array,
  start: number,
): { body: Uint8Array; endOffset: number } | "invalid" | null {
  const parts: Uint8Array[] = [];
  let totalBody = 0;
  let pos = start;

  while (true) {
    const lineEnd = indexOfBytes(buf, CRLF, pos);
    if (lineEnd < 0) return null;

    const sizeLine = httpDecoder.decode(buf.subarray(pos, lineEnd));
    const semi = sizeLine.indexOf(";");
    const hexPart = (semi >= 0 ? sizeLine.slice(0, semi) : sizeLine).trim();
    if (!/^[0-9a-fA-F]+$/.test(hexPart)) return "invalid";

    const chunkSize = parseInt(hexPart, 16);
    if (!Number.isSafeInteger(chunkSize) || chunkSize < 0) return "invalid";
    if (totalBody + chunkSize > MAX_REQUEST_BYTES) return "invalid";

    pos = lineEnd + 2;

    if (chunkSize === 0) {
      // Optional trailer headers end with an empty CRLF line.
      if (pos + 2 <= buf.length && buf[pos] === 0x0d && buf[pos + 1] === 0x0a) {
        return { body: concatBytes(parts), endOffset: pos + 2 };
      }
      const trailerEnd = indexOfBytes(buf, CRLFCRLF, pos);
      if (trailerEnd < 0) return null;
      return { body: concatBytes(parts), endOffset: trailerEnd + 4 };
    }

    if (pos + chunkSize + 2 > buf.length) return null;
    if (buf[pos + chunkSize] !== 0x0d || buf[pos + chunkSize + 1] !== 0x0a) {
      return "invalid";
    }
    parts.push(buf.subarray(pos, pos + chunkSize));
    totalBody += chunkSize;
    pos += chunkSize + 2;
  }
}

interface ParsedRequestFrame {
  method: string;
  path: string;
  version: string;
  headers: Headers;
  body: Uint8Array | null;
  leftover: Uint8Array;
}

/**
 * Read one complete HTTP/1.1 request (Content-Length or Transfer-Encoding chunked)
 * starting from any leftover bytes on a keep-alive connection.
 */
async function readHttpRequest(
  connectionId: number,
  initial: Uint8Array,
): Promise<ParsedRequestFrame | null> {
  const rid = String(connectionId);
  let buf = initial;
  let headEnd = -1;
  let contentLength = 0;
  let isChunked = false;

  const inspectHead = (): "ok" | "invalid" | "need_more" => {
    headEnd = indexOfBytes(buf, CRLFCRLF);
    if (headEnd < 0) return "need_more";
    const headText = httpDecoder.decode(buf.subarray(0, headEnd));
    const te = headerValueFromHead(headText, "transfer-encoding");
    if (te && te.toLowerCase().split(",").some((t) => t.trim() === "chunked")) {
      isChunked = true;
      return "ok";
    }
    const cl = headerValueFromHead(headText, "content-length");
    if (cl !== null) {
      const parsed = parseInt(cl, 10);
      if (
        !Number.isSafeInteger(parsed) ||
        parsed < 0 ||
        headEnd + 4 + parsed > MAX_REQUEST_BYTES
      ) {
        return "invalid";
      }
      contentLength = parsed;
    }
    return "ok";
  };

  while (true) {
    if (headEnd < 0 && buf.length >= 4) {
      const st = inspectHead();
      if (st === "invalid") return null;
    }

    if (headEnd >= 0) {
      const bodyStart = headEnd + 4;
      if (isChunked) {
        const decoded = tryDecodeChunked(buf, bodyStart);
        if (decoded === "invalid") return null;
        if (decoded !== null) {
          const parsedHead = parseHttpHead(buf.subarray(0, headEnd));
          return {
            ...parsedHead,
            body: decoded.body.length > 0 ? decoded.body : null,
            leftover: buf.slice(decoded.endOffset),
          };
        }
      } else if (buf.length >= bodyStart + contentLength) {
        const parsedHead = parseHttpHead(buf.subarray(0, headEnd));
        const bodyEnd = bodyStart + contentLength;
        const bodySlice = contentLength > 0 ? buf.slice(bodyStart, bodyEnd) : null;
        return {
          ...parsedHead,
          body: bodySlice,
          leftover: buf.slice(bodyEnd),
        };
      }
    }

    if (buf.length > MAX_REQUEST_BYTES) return null;

    const hex = await __andromeda__.tcp_read_async_hex(rid, "8192");
    if (!hex || hex.length === 0) {
      return null;
    }
    const chunk = hexToBytes(hex);
    buf = buf.length === 0 ? chunk : concatBytes([buf, chunk]);
  }
}

function shouldKeepAlive(
  version: string,
  reqHeaders: Headers,
  resHeaders: Headers,
): boolean {
  const reqConn = (reqHeaders.get("connection") ?? "").toLowerCase();
  const resConn = (resHeaders.get("connection") ?? "").toLowerCase();
  if (resConn.includes("close") || reqConn.includes("close")) return false;
  if (version === "HTTP/1.1") return true;
  return reqConn.includes("keep-alive");
}

function buildHttpHead(
  statusCode: number,
  statusText: string,
  headers: Headers,
  options: { contentLength?: number; chunked?: boolean; keepAlive?: boolean },
): Uint8Array {
  const headLines = [`HTTP/1.1 ${statusCode} ${statusText}`];

  headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (options.chunked && (lower === "content-length" || lower === "transfer-encoding")) {
      return;
    }
    headLines.push(`${name}: ${value}`);
  });

  if (statusCode !== 101) {
    if (options.chunked) {
      headLines.push("Transfer-Encoding: chunked");
    } else if (options.contentLength !== undefined && !headers.has("Content-Length")) {
      headLines.push(`Content-Length: ${options.contentLength}`);
    }
    if (!headers.has("Connection")) {
      headLines.push(options.keepAlive ? "Connection: keep-alive" : "Connection: close");
    }
  }

  return httpEncoder.encode(headLines.join("\r\n") + "\r\n\r\n");
}

function isBodilessStatus(status: number): boolean {
  return (status >= 100 && status < 200) || status === 204 || status === 304;
}

function isStreamingResponseBody(response: Response): boolean {
  if (!response.body) return false;
  const bodySym = (globalThis as any).BODY_SYMBOL;
  if (!bodySym) return false;
  const inner = (response as any)[bodySym];
  if (!inner) return false;
  return inner.length === null;
}

function encodeHttpChunk(data: Uint8Array): Uint8Array {
  const prefix = httpEncoder.encode(`${data.length.toString(16)}\r\n`);
  const out = new Uint8Array(prefix.length + data.length + 2);
  out.set(prefix, 0);
  out.set(data, prefix.length);
  out[prefix.length + data.length] = 0x0d;
  out[prefix.length + data.length + 1] = 0x0a;
  return out;
}

const FINAL_CHUNK = httpEncoder.encode("0\r\n\r\n");

async function handleConnection(
  connectionId: number,
  handler: ServeHandler,
  options: ServeOptions,
): Promise<void> {
  const rid = String(connectionId);
  let leftover = new Uint8Array(0);
  let handled = 0;
  let handedOff = false;

  try {
    while (handled < MAX_KEEPALIVE_REQUESTS) {
      const frame = await readHttpRequest(connectionId, leftover);
      if (!frame) break;
      leftover = frame.leftover;
      handled += 1;

      const { method, path, version, headers, body: requestBody } = frame;
      const url = `http://${options.hostname}:${options.port}${path}`;

      const request = new Request(url, {
        method,
        headers,
        body: requestBody,
      });
      // Restore forbidden headers (like Cookie) stripped by the Request guard.
      (globalThis as unknown as {
        setHeadersList: (headers: Headers, list: [string, string][]) => void;
      }).setHeadersList(
        request.headers,
        (headers as unknown as { headerList: [string, string][] }).headerList,
      );

      const response = await handler(request);

      // Hand off upgraded WebSocket connections without closing the socket.
      const upgradeSymbol = (globalThis as unknown as Record<string, symbol>)
        .__andromeda_ws_upgrade_symbol;
      const upgradedSocket = upgradeSymbol ?
        (response as unknown as Record<symbol, unknown>)[upgradeSymbol] :
        undefined;

      if (
        upgradedSocket &&
        typeof (upgradedSocket as { __attachServerTransport?: unknown }).__attachServerTransport === "function"
      ) {
        const statusCode = response.status || 101;
        const statusText = response.statusText || "Switching Protocols";
        const headBytes = buildHttpHead(statusCode, statusText, response.headers, {});
        await __andromeda__.tcp_write_async_bytes(rid, headBytes);

        const transport = {
          async read(): Promise<Uint8Array | null> {
            const hex = await __andromeda__.tcp_read_async_hex(rid, "32768");
            if (!hex || hex.length === 0) return null;
            return hexToBytes(hex);
          },
          async write(data: Uint8Array): Promise<void> {
            await __andromeda__.tcp_write_async_bytes(rid, data);
          },
          close(): void {
            try {
              __andromeda__.tcp_close(rid);
            } catch {
              // Already closed.
            }
          },
        };
        const initialWsBytes = leftover.length > 0 ? leftover : requestBody;
        handedOff = true;
        (upgradedSocket as {
          __attachServerTransport(t: typeof transport, init: Uint8Array | null): void;
        }).__attachServerTransport(transport, initialWsBytes);
        return;
      }

      const statusCode = response.status || 200;
      const statusText = response.statusText || "OK";
      const responseHeaders = response.headers;
      const keepAlive = handled < MAX_KEEPALIVE_REQUESTS &&
        shouldKeepAlive(version, headers, responseHeaders);

      if (isBodilessStatus(statusCode) || method === "HEAD") {
        const headBytes = buildHttpHead(statusCode, statusText, responseHeaders, {
          contentLength: isBodilessStatus(statusCode) ? undefined : 0,
          keepAlive,
        });
        await __andromeda__.tcp_write_async_bytes(rid, headBytes);
        if (!keepAlive) break;
        continue;
      }

      // Stream ReadableStream responses incrementally with Transfer-Encoding chunked.
      const useChunked = isStreamingResponseBody(response) &&
        !responseHeaders.has("Content-Length");

      if (useChunked && response.body) {
        const headBytes = buildHttpHead(statusCode, statusText, responseHeaders, {
          chunked: true,
          keepAlive,
        });
        await __andromeda__.tcp_write_async_bytes(rid, headBytes);

        const reader = response.body.getReader();
        let streamClean = true;
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (!value || value.length === 0) continue;
            const bytes = value instanceof Uint8Array ?
              value :
              httpEncoder.encode(String(value));
            await __andromeda__.tcp_write_async_bytes(rid, encodeHttpChunk(bytes));
          }
          await __andromeda__.tcp_write_async_bytes(rid, FINAL_CHUNK);
        } catch {
          streamClean = false;
        } finally {
          reader.releaseLock();
        }
        if (!keepAlive || !streamClean) break;
        continue;
      }

      let responseBody = new Uint8Array(0);
      if (response.body) {
        responseBody = new Uint8Array(await response.arrayBuffer());
      }

      const headBytes = buildHttpHead(statusCode, statusText, responseHeaders, {
        contentLength: responseBody.length,
        keepAlive,
      });
      const wire = concatBytes([headBytes, responseBody]);
      await __andromeda__.tcp_write_async_bytes(rid, wire);

      if (!keepAlive) break;
    }
  } catch {
    // Peer closed or write failed.
  } finally {
    if (!handedOff) {
      try {
        __andromeda__.tcp_close(rid);
      } catch {
        // Already closed.
      }
    }
  }
}

async function serve(
  handlerOrOptions: ServeHandler | ServeOptions,
  maybeOptions?: ServeOptions,
): Promise<void> {
  const DEFAULT_HOSTNAME = "127.0.0.1";
  const DEFAULT_PORT = 8080;

  let handler: ServeHandler;
  let options: ServeOptions;

  if (typeof handlerOrOptions === "function") {
    handler = handlerOrOptions;
    options = maybeOptions ?? {};
  } else {
    options = handlerOrOptions;
    if (!options.handler) {
      throw new Error(
        "Handler function is required. Provide either serve(handler) or serve({ handler, ... })",
      );
    }
    handler = options.handler;
  }

  const hostname = options.hostname ?? DEFAULT_HOSTNAME;
  const port = options.port ?? DEFAULT_PORT;

  const isWorker = __andromeda__.op_worker_is_worker() as unknown as boolean;
  let parallel = options.parallel ?? 1;
  if (!isWorker && parallel === 1) {
    const fromEnv = Andromeda.env.get("ANDROMEDA_JOBS");
    const parsed = fromEnv ? parseInt(fromEnv, 10) : NaN;
    if (Number.isFinite(parsed) && parsed >= 2) {
      parallel = parsed;
    }
  }

  const useReusePort = parallel > 1 || options.reusePort === true || isWorker;

  if (!isWorker && parallel > 1) {
    if (!options.entry) {
      throw new Error(
        "Andromeda.serve({ parallel }) requires an `entry` URL. " +
          "Pass `entry: import.meta.url` so workers can re-run the script.",
      );
    }
    const entryUrl = options.entry instanceof URL ?
      options.entry :
      new URL(String(options.entry));
    for (let i = 1; i < parallel; i++) {
      // @ts-ignore Worker is global
      new Worker(entryUrl, { type: "module", name: `serve-worker-${i}` });
    }
  }

  const listenResult = __andromeda__.tcp_listen(
    hostname,
    String(port),
    useReusePort ? "true" : "false",
  );
  const listenData = JSON.parse(listenResult);
  if (!listenData.success) {
    console.error("Failed to create listener:", listenData.error);
    return;
  }
  const listenerId = listenData.resourceId;

  if (typeof options.onListen === "function") {
    try {
      options.onListen({ hostname, port });
    } catch (e) {
      console.error("onListen callback threw:", e);
    }
  }

  while (true) {
    try {
      const acceptPromise = __andromeda__.tcp_accept_async(String(listenerId));
      const acceptResult = await acceptPromise;
      const result = JSON.parse(acceptResult);
      if (!result.success) {
        continue;
      }

      handleConnection(result.resourceId, handler, {
        ...options,
        hostname,
        port,
      }).catch(console.error);
    } catch (error) {
      console.error("Error accepting connection:", error);
    }
  }
}

globalThis.__andromeda_http_serve = serve;
