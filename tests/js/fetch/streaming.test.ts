// response.body streams off the socket: chunks arrive as written, chunked is
// decoded incrementally, drained connections pool and cancelled ones close.

const ops: any = (globalThis as any).__andromeda__;
const G = globalThis as any;

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`streaming.test: ${msg}`);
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
const enc = (s: string) => new TextEncoder().encode(s);
const wr = (conn: string, s: string) =>
  ops.tcp_write_async_hex(conn, b2h(enc(s)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function readHead(conn: string): Promise<string | null> {
  const CRLFCRLF = [0x0d, 0x0a, 0x0d, 0x0a];
  const chunks: Uint8Array[] = [];
  let buf = new Uint8Array(0);
  while (true) {
    const hex = await ops.tcp_read_async_hex(conn, "4096");
    if (!hex || hex.length === 0) {
      return chunks.length ? new TextDecoder().decode(buf) : null;
    }
    chunks.push(h2b(hex));
    buf = cat(chunks);
    if (idx(buf, CRLFCRLF) >= 0) return new TextDecoder().decode(buf);
  }
}

function listen(): { listener: string; port: string } {
  const L = JSON.parse(ops.tcp_listen("127.0.0.1", "0"));
  assert(L.success === true, "listen failed");
  return { listener: String(L.resourceId), port: L.localAddr.split(":").pop() };
}

// === A. Content-Length body arrives incrementally; reader sees chunks early ===
{
  G.__poolClear?.();
  const { listener, port } = listen();
  let secondChunkWritten = false;
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    await readHead(conn);
    // Total body length 10: "AAAAA" then (after a pause) "BBBBB".
    await wr(conn, "HTTP/1.1 200 OK\r\nContent-Length: 10\r\nConnection: close\r\n\r\n");
    await wr(conn, "AAAAA");
    await sleep(80);
    secondChunkWritten = true;
    await wr(conn, "BBBBB");
    ops.tcp_close(conn);
  })().catch(() => {});

  const r = await fetch(`http://127.0.0.1:${port}/a`, { cache: "no-store" });
  assert(r.body instanceof ReadableStream, "A: body should be a ReadableStream");
  const reader = (r.body as ReadableStream<Uint8Array>).getReader();
  const first = await reader.read();
  const firstText = new TextDecoder().decode(first.value as Uint8Array);
  // The first chunk must be readable before the server has written the second.
  assert(!first.done && firstText.startsWith("AAAAA"), `A: first chunk ${firstText}`);
  assert(secondChunkWritten === false, "A: first chunk should arrive before second is written (not buffered whole)");
  // Drain the rest.
  let rest = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    rest += new TextDecoder().decode(value as Uint8Array);
  }
  await srv;
  ops.tcp_listener_close(listener);
  assert((firstText + rest) === "AAAAABBBBB", `A: full body ${firstText + rest}`);
}

// === B. Chunked transfer-encoding is dechunked incrementally ===
{
  G.__poolClear?.();
  const { listener, port } = listen();
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    await readHead(conn);
    await wr(conn, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
    await wr(conn, "5\r\nhello\r\n");
    await sleep(40);
    await wr(conn, "6\r\n world\r\n"); // " world" = 6 bytes
    await wr(conn, "0\r\n\r\n");
    ops.tcp_close(conn);
  })().catch(() => {});

  const r = await fetch(`http://127.0.0.1:${port}/b`, { cache: "no-store" });
  // No Content-Length, and Transfer-Encoding is stripped.
  assert(
    r.headers.get("content-length") === null,
    `B: chunked stream should have no Content-Length, got ${r.headers.get("content-length")}`,
  );
  assert(
    (r.headers.get("transfer-encoding") || "").toLowerCase().indexOf("chunked") < 0,
    "B: chunked token should be stripped from Transfer-Encoding",
  );
  const text = await r.text();
  await srv;
  ops.tcp_listener_close(listener);
  assert(text === "hello world", `B: dechunked body ${JSON.stringify(text)}`);
}

// === C. A fully-drained streamed body returns the connection to the pool ===
{
  G.__poolClear?.();
  const { listener, port } = listen();
  let accepts = 0;
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    accepts++;
    const conn = String(a.resourceId);
    for (let i = 0; i < 2; i++) {
      const head = await readHead(conn);
      if (head === null) break;
      const body = "body-" + i;
      await wr(conn, `HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: keep-alive\r\n\r\n${body}`);
    }
    ops.tcp_close(conn);
  })().catch(() => {});

  const origin = `http://127.0.0.1:${port}`;
  const r1 = await fetch(`${origin}/c`, { cache: "no-store" });
  const t1 = await r1.text(); // fully drains -> pools the connection
  const pooled = G.__poolSize?.(origin) ?? -1;
  const r2 = await fetch(`${origin}/c`, { cache: "no-store" });
  const t2 = await r2.text();
  await srv;
  ops.tcp_listener_close(listener);
  assert(t1 === "body-0", `C: first body ${t1}`);
  assert(t2 === "body-1", `C: second body ${t2}`);
  assert(pooled === 1, `C: drained stream should pool the connection, got ${pooled}`);
  assert(accepts === 1, `C: keep-alive reuse expected 1 connection, got ${accepts}`);
}

// === D. Cancelling a partially-read stream closes (does not pool) the conn ===
// The server waits for EOF, which only comes once the client closes the socket.
{
  G.__poolClear?.();
  const { listener, port } = listen();
  let clientClosed = false;
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    await readHead(conn);
    await wr(conn, "HTTP/1.1 200 OK\r\nContent-Length: 20\r\nConnection: keep-alive\r\n\r\n");
    await wr(conn, "0123456789"); // only the first half
    // Now wait for the client to close the socket (EOF on read).
    for (let i = 0; i < 50; i++) {
      const hex = await ops.tcp_read_async_hex(conn, "1024");
      if (!hex || hex.length === 0) {
        clientClosed = true;
        break;
      }
    }
    try {
      ops.tcp_close(conn);
    } catch (_e) { /* already closed */ }
  })().catch(() => {});

  const origin = `http://127.0.0.1:${port}`;
  const r = await fetch(`${origin}/d`, { cache: "no-store" });
  const reader = (r.body as ReadableStream<Uint8Array>).getReader();
  await reader.read(); // read one chunk only
  await reader.cancel(); // give up early -> must close the socket
  await sleep(100);
  const pooled = G.__poolSize?.(origin) ?? -1;
  await srv;
  ops.tcp_listener_close(listener);
  assert(pooled === 0, `D: a cancelled partial stream must not pool the connection, got ${pooled}`);
  assert(clientClosed, "D: cancelling the body must close the underlying socket");
}

// === E. Aborting the signal mid-stream errors the read and closes the conn ===
{
  G.__poolClear?.();
  const { listener, port } = listen();
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    await readHead(conn);
    await wr(conn, "HTTP/1.1 200 OK\r\nContent-Length: 20\r\nConnection: keep-alive\r\n\r\n");
    await wr(conn, "first10byte");
    await sleep(120);
    try {
      await wr(conn, "second9by");
    } catch (_e) { /* client gone */ }
    ops.tcp_close(conn);
  })().catch(() => {});

  const origin = `http://127.0.0.1:${port}`;
  const controller = new AbortController();
  const r = await fetch(`${origin}/e`, {
    cache: "no-store",
    signal: controller.signal,
  });
  const reader = (r.body as ReadableStream<Uint8Array>).getReader();
  await reader.read(); // first chunk
  controller.abort();
  let errored = false;
  try {
    // The next read drives a pull that observes the aborted signal and errors.
    while (true) {
      const { done } = await reader.read();
      if (done) break;
    }
  } catch (_e) {
    errored = true;
  }
  await sleep(20);
  const pooled = G.__poolSize?.(origin) ?? -1;
  await srv;
  ops.tcp_listener_close(listener);
  assert(errored, "E: aborting mid-stream should error the reader");
  assert(pooled === 0, `E: an aborted stream must not pool the connection, got ${pooled}`);
}

// === F. Aborting while not reading still closes the socket ===
{
  G.__poolClear?.();
  const { listener, port } = listen();
  let clientClosed = false;
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    await readHead(conn);
    await wr(conn, "HTTP/1.1 200 OK\r\nContent-Length: 50\r\nConnection: keep-alive\r\n\r\n");
    await wr(conn, "first-part");
    for (let i = 0; i < 50; i++) {
      const hex = await ops.tcp_read_async_hex(conn, "1024");
      if (!hex || hex.length === 0) {
        clientClosed = true;
        break;
      }
    }
    try {
      ops.tcp_close(conn);
    } catch (_e) { /* already closed */ }
  })().catch(() => {});

  const origin = `http://127.0.0.1:${port}`;
  const controller = new AbortController();
  const r = await fetch(`${origin}/f`, {
    cache: "no-store",
    signal: controller.signal,
  });
  const reader = (r.body as ReadableStream<Uint8Array>).getReader();
  await reader.read(); // one chunk, then stop reading entirely
  controller.abort(); // no further read(), abort must close the socket
  await sleep(120);
  const pooled = G.__poolSize?.(origin) ?? -1;
  await srv;
  ops.tcp_listener_close(listener);
  assert(pooled === 0, `F: aborted stream must not pool, got ${pooled}`);
  assert(clientClosed, "F: aborting without reading must still close the socket");
}

G.__poolClear?.();
G.__cacheClear?.();
console.log("streaming.test: all checks passed");
