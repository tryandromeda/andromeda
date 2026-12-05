// Streaming request bodies (duplex: "half") go out chunked; other bodies use
// Content-Length. Servers reply 200 with a body, not 204.

const ops: any = (globalThis as any).__andromeda__;

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`stream_upload.test: ${msg}`);
}

function b2h(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}
function h2b(h: string): Uint8Array {
  const n = h.length >> 1, o = new Uint8Array(n);
  for (let i = 0; i < n; i++) o[i] = parseInt(h.substr(i * 2, 2), 16);
  return o;
}
function idx(hay: Uint8Array, nd: number[], from = 0): number {
  outer:
  for (let i = from; i <= hay.length - nd.length; i++) {
    for (let j = 0; j < nd.length; j++) if (hay[i + j] !== nd[j]) continue outer;
    return i;
  }
  return -1;
}
function cat(cs: Uint8Array[]): Uint8Array {
  let t = 0;
  for (const c of cs) t += c.length;
  const o = new Uint8Array(t);
  let f = 0;
  for (const c of cs) {
    o.set(c, f);
    f += c.length;
  }
  return o;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const enc = (s: string) => new TextEncoder().encode(s);
const OK_RESPONSE = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok";

function listen(): { listener: string; port: string } {
  const L = JSON.parse(ops.tcp_listen("127.0.0.1", "0"));
  assert(L.success === true, "listen failed");
  return { listener: String(L.resourceId), port: L.localAddr.split(":").pop() };
}

// Read a full request: head, then a Content-Length body or chunks up to the last one.
async function readRequest(
  conn: string,
): Promise<{ head: string; bodyBytes: Uint8Array }> {
  const CRLFCRLF = [0x0d, 0x0a, 0x0d, 0x0a];
  const chunks: Uint8Array[] = [];
  let buf = new Uint8Array(0);
  let headEnd = -1;
  while (true) {
    if (headEnd < 0) headEnd = idx(buf, CRLFCRLF);
    if (headEnd >= 0) {
      const head = new TextDecoder().decode(buf.subarray(0, headEnd));
      const bodyStart = headEnd + 4;
      const clMatch = head.match(/content-length:\s*(\d+)/i);
      const isChunked = /transfer-encoding:[^\r\n]*chunked/i.test(head);
      if (clMatch) {
        const need = parseInt(clMatch[1], 10);
        if (buf.length - bodyStart >= need) {
          return { head, bodyBytes: buf.subarray(bodyStart, bodyStart + need) };
        }
      } else if (isChunked) {
        const term = idx(buf, [0x30, 0x0d, 0x0a, 0x0d, 0x0a], bodyStart);
        if (term >= 0) {
          return { head, bodyBytes: buf.subarray(bodyStart, term + 5) };
        }
      } else {
        return { head, bodyBytes: new Uint8Array(0) };
      }
    }
    const hex = await ops.tcp_read_async_hex(conn, "4096");
    if (!hex || hex.length === 0) {
      return headEnd >= 0
        ? {
          head: new TextDecoder().decode(buf.subarray(0, headEnd)),
          bodyBytes: buf.subarray(headEnd + 4),
        }
        : { head: new TextDecoder().decode(buf), bodyBytes: new Uint8Array(0) };
    }
    chunks.push(h2b(hex));
    buf = cat(chunks);
  }
}

// Decode an HTTP/1.1 chunked body to its payload bytes.
function dechunk(raw: Uint8Array): Uint8Array {
  const CRLF = [0x0d, 0x0a];
  const out: Uint8Array[] = [];
  let p = 0;
  while (p < raw.length) {
    const crlf = idx(raw, CRLF, p);
    if (crlf < 0) break;
    const sizeLine = new TextDecoder().decode(raw.subarray(p, crlf)).split(";")[0].trim();
    const size = parseInt(sizeLine, 16);
    if (!Number.isFinite(size) || size === 0) break;
    const dataStart = crlf + 2;
    out.push(raw.subarray(dataStart, dataStart + size));
    p = dataStart + size + 2;
  }
  return cat(out);
}

function streamOf(chunks: Uint8Array[], pauseMs = 0): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (pauseMs && i > 0) await sleep(pauseMs);
      if (i < chunks.length) controller.enqueue(chunks[i++]);
      else controller.close();
    },
  });
}

// === A. A ReadableStream body is sent chunked and recovered exactly ===
{
  const { listener, port } = listen();
  let head = "";
  let body = new Uint8Array(0);
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    const req = await readRequest(conn);
    head = req.head;
    body = dechunk(req.bodyBytes);
    await ops.tcp_write_async_hex(conn, b2h(enc(OK_RESPONSE)));
    ops.tcp_close(conn);
  })().catch(() => {});

  const r = await fetch(`http://127.0.0.1:${port}/upload`, {
    method: "POST",
    body: streamOf([enc("hello "), enc("streamed "), enc("world")], 20),
    duplex: "half",
  } as any);
  const t = await r.text();
  await srv;
  ops.tcp_listener_close(listener);

  assert(t === "ok", `A: response body ${t}`);
  assert(/transfer-encoding:[^\r\n]*chunked/i.test(head), "A: request must be chunked");
  assert(!/content-length:/i.test(head), "A: chunked upload must not have Content-Length");
  assert(new TextDecoder().decode(body) === "hello streamed world", `A: recovered body ${new TextDecoder().decode(body)}`);
}

// === B. Binary-safe: non-UTF-8 chunk bytes round-trip exactly ===
{
  const { listener, port } = listen();
  let body = new Uint8Array(0);
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    const req = await readRequest(conn);
    body = dechunk(req.bodyBytes);
    await ops.tcp_write_async_hex(conn, b2h(enc(OK_RESPONSE)));
    ops.tcp_close(conn);
  })().catch(() => {});

  const payload = new Uint8Array([0x00, 0x80, 0xff, 0x0d, 0x0a, 0x42, 0x00]);
  const r = await fetch(`http://127.0.0.1:${port}/bin`, {
    method: "POST",
    body: streamOf([payload.subarray(0, 3), payload.subarray(3)]),
    duplex: "half",
  } as any);
  await r.text();
  await srv;
  ops.tcp_listener_close(listener);

  assert(body.length === payload.length, `B: body length ${body.length} != ${payload.length}`);
  for (let i = 0; i < payload.length; i++) {
    assert(body[i] === payload[i], `B: byte ${i}: ${body[i]} != ${payload[i]}`);
  }
}

// === C. Empty stream sends just the terminal chunk (no data frames) ===
{
  const { listener, port } = listen();
  let body = new Uint8Array(0);
  let head = "";
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    const req = await readRequest(conn);
    head = req.head;
    body = dechunk(req.bodyBytes);
    await ops.tcp_write_async_hex(conn, b2h(enc(OK_RESPONSE)));
    ops.tcp_close(conn);
  })().catch(() => {});

  const r = await fetch(`http://127.0.0.1:${port}/empty`, {
    method: "POST",
    body: streamOf([]),
    duplex: "half",
  } as any);
  await r.text();
  await srv;
  ops.tcp_listener_close(listener);

  assert(/transfer-encoding:[^\r\n]*chunked/i.test(head), "C: empty upload still chunked");
  assert(body.length === 0, `C: empty body expected, got ${body.length}`);
}

// === D. Abort mid-upload stops writing and closes the connection ===
{
  const { listener, port } = listen();
  let sawEof = false;
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    // Read until the client closes (EOF) without ever sending a response.
    for (let i = 0; i < 100; i++) {
      const hex = await ops.tcp_read_async_hex(conn, "4096");
      if (!hex || hex.length === 0) {
        sawEof = true;
        break;
      }
    }
    try {
      ops.tcp_close(conn);
    } catch (_e) { /* ignore */ }
  })().catch(() => {});

  const controller = new AbortController();
  // A stream that emits one chunk then waits forever (until aborted).
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(enc("partial"));
    },
    pull() {
      return new Promise<void>(() => {}); // never resolves
    },
  });
  let errored = false;
  const p = fetch(`http://127.0.0.1:${port}/abort`, {
    method: "POST",
    body,
    signal: controller.signal,
    duplex: "half",
  } as any).then(() => {}, () => {
    errored = true;
  });
  await sleep(60);
  controller.abort();
  await p;
  await sleep(60);
  await srv;
  ops.tcp_listener_close(listener);

  assert(errored, "D: aborted upload should reject the fetch");
  assert(sawEof, "D: aborting mid-upload must close the socket (server sees EOF)");
}

// === E. A non-stream body uses Content-Length ===
{
  const { listener, port } = listen();
  let head = "";
  let body = new Uint8Array(0);
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    const req = await readRequest(conn);
    head = req.head;
    body = req.bodyBytes;
    await ops.tcp_write_async_hex(conn, b2h(enc(OK_RESPONSE)));
    ops.tcp_close(conn);
  })().catch(() => {});

  const r = await fetch(`http://127.0.0.1:${port}/plain`, {
    method: "POST",
    body: "plain string body",
  });
  await r.text();
  await srv;
  ops.tcp_listener_close(listener);

  assert(/content-length:\s*17/i.test(head), `E: string body must use Content-Length, head: ${head}`);
  assert(!/transfer-encoding:[^\r\n]*chunked/i.test(head), "E: string body must NOT be chunked");
  assert(new TextDecoder().decode(body) === "plain string body", `E: body ${new TextDecoder().decode(body)}`);
}

console.log("stream_upload.test: all checks passed");
