// Streaming decompression of uncached gzip responses. br/zstd share the wiring
// and are covered by Rust tests; deflate and cacheable responses are buffered.

const ops: any = (globalThis as any).__andromeda__;
const G = globalThis as any;

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`stream_decompress.test: ${msg}`);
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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The decoded body the fixtures below encode.
let EXPECTED = "";
for (let i = 0; i < 60; i++) {
  EXPECTED += `line ${i}: the quick brown fox jumps over the lazy dog\n`;
}

// gzip(EXPECTED) and zlib/deflate(EXPECTED) as hex (built with Python stdlib).
const GZIP = h2b(
  "1f8b08000000000002ff9dd6c711c2400c40d13b55a8049448dd101630182f184caa9e810ef867cd3fe9cdaedaa62b325ec86d5fe43234eba3acfafae8645b9f72184ee7abd47be97fe376f97ec9a6ee46edb751d018681c34019a04cd043453d0cc4033273b45108804251494585082418906251c9478500242890823220cbd0d4484111146441811614484111146441811e1448413118ebe0b22c2890827229c887022c2890827228288082222888840170411114444101141440411114444121149442411914444a2a3928848222289882422f24f111fa94d10c3620c0000",
);
const DEFLATE = h2b(
  "789c9dd6c711c2400c40d13b55a8049448dd101630182f184caa9e810ef867cd3fe9cdaedaa62b325ec86d5fe43234eba3acfafae8645b9f72184ee7abd47be97fe376f97ec9a6ee46edb751d018681c34019a04cd043453d0cc4033273b45108804251494585082418906251c9478500242890823220cbd0d4484111146441811614484111146441811e1448413118ebe0b22c2890827229c887022c2890827228288082222888840170411114444101141440411114444121149442411914444a2a3928848222289882422f24f111f95ef572d",
);

function listen(): { listener: string; port: string } {
  const L = JSON.parse(ops.tcp_listen("127.0.0.1", "0"));
  assert(L.success === true, "listen failed");
  return { listener: String(L.resourceId), port: L.localAddr.split(":").pop() };
}

async function drainHead(conn: string) {
  for (let i = 0; i < 50; i++) {
    const hex = await ops.tcp_read_async_hex(conn, "4096");
    if (!hex || hex.length === 0) return;
    if (hex.includes("0d0a0d0a")) return; // CRLFCRLF (head terminator)
  }
}

// === A. gzip Content-Length response, split across writes, decoded correctly ===
{
  G.__poolClear?.();
  const { listener, port } = listen();
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    await drainHead(conn);
    const head = `HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\n` +
      `Content-Length: ${GZIP.length}\r\nConnection: close\r\n\r\n`;
    const mid = Math.floor(GZIP.length / 2);
    await ops.tcp_write_async_hex(conn, b2h(cat([enc(head), GZIP.subarray(0, mid)])));
    await sleep(40);
    await ops.tcp_write_async_hex(conn, b2h(GZIP.subarray(mid)));
    ops.tcp_close(conn);
  })().catch(() => {});

  const r = await fetch(`http://127.0.0.1:${port}/gz`, { cache: "no-store" });
  assert(r.body instanceof ReadableStream, "A: body should be a ReadableStream");
  // A decompressed stream drops Content-Encoding and the (compressed) length.
  assert(r.headers.get("content-encoding") === null, "A: Content-Encoding must be stripped");
  assert(r.headers.get("content-length") === null, "A: Content-Length must be dropped for a decoded stream");
  const t = await r.text();
  await srv;
  ops.tcp_listener_close(listener);
  assert(t === EXPECTED, `A: decoded body mismatch (len ${t.length} vs ${EXPECTED.length})`);
}

// === B. gzip over chunked transfer-encoding decodes + dechunks together ===
{
  G.__poolClear?.();
  const { listener, port } = listen();
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    await drainHead(conn);
    const head = `HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\n` +
      `Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n`;
    await ops.tcp_write_async_hex(conn, b2h(enc(head)));
    // Two chunks of the gzip bytes, then the terminator.
    const mid = Math.floor(GZIP.length / 2);
    const frame = (data: Uint8Array) =>
      cat([enc(`${data.length.toString(16)}\r\n`), data, enc("\r\n")]);
    await ops.tcp_write_async_hex(conn, b2h(frame(GZIP.subarray(0, mid))));
    await sleep(30);
    await ops.tcp_write_async_hex(conn, b2h(frame(GZIP.subarray(mid))));
    await ops.tcp_write_async_hex(conn, b2h(enc("0\r\n\r\n")));
    ops.tcp_close(conn);
  })().catch(() => {});

  const r = await fetch(`http://127.0.0.1:${port}/gzchunked`, { cache: "no-store" });
  const t = await r.text();
  await srv;
  ops.tcp_listener_close(listener);
  assert(t === EXPECTED, `B: chunked gzip decoded mismatch (len ${t.length})`);
}

// === C. Fallback: deflate uses the buffered decode path and decodes correctly ===
{
  G.__poolClear?.();
  const { listener, port } = listen();
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    await drainHead(conn);
    const head = `HTTP/1.1 200 OK\r\nContent-Encoding: deflate\r\n` +
      `Content-Length: ${DEFLATE.length}\r\nConnection: close\r\n\r\n`;
    await ops.tcp_write_async_hex(conn, b2h(cat([enc(head), DEFLATE])));
    ops.tcp_close(conn);
  })().catch(() => {});

  const r = await fetch(`http://127.0.0.1:${port}/df`, { cache: "no-store" });
  const t = await r.text();
  await srv;
  ops.tcp_listener_close(listener);
  assert(t === EXPECTED, `C: deflate (buffered fallback) decoded mismatch (len ${t.length})`);
  // The buffered path also strips Content-Encoding after decoding.
  assert(r.headers.get("content-encoding") === null, "C: buffered decode strips Content-Encoding");
}

// === D. Corrupt gzip surfaces as an error, not a hang ===
{
  G.__poolClear?.();
  const { listener, port } = listen();
  const garbage = enc("this is definitely not a valid gzip stream at all!!");
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    await drainHead(conn);
    const head = `HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\n` +
      `Content-Length: ${garbage.length}\r\nConnection: close\r\n\r\n`;
    await ops.tcp_write_async_hex(conn, b2h(cat([enc(head), garbage])));
    ops.tcp_close(conn);
  })().catch(() => {});

  const r = await fetch(`http://127.0.0.1:${port}/bad`, { cache: "no-store" });
  let errored = false;
  try {
    await r.text();
  } catch (_e) {
    errored = true;
  }
  await srv;
  ops.tcp_listener_close(listener);
  assert(errored, "D: corrupt gzip body should error the stream");
}

// === E. Cancelling a partial decompressed stream closes the conn (no leak) ===
{
  G.__poolClear?.();
  const { listener, port } = listen();
  let clientClosed = false;
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    await drainHead(conn);
    // Declare a larger Content-Length than sent so the stream stays open.
    const head = `HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\n` +
      `Content-Length: ${GZIP.length + 5000}\r\nConnection: keep-alive\r\n\r\n`;
    await ops.tcp_write_async_hex(conn, b2h(cat([enc(head), GZIP])));
    // Wait for the client to close after cancelling.
    for (let i = 0; i < 50; i++) {
      const hex = await ops.tcp_read_async_hex(conn, "1024");
      if (!hex || hex.length === 0) {
        clientClosed = true;
        break;
      }
    }
    try {
      ops.tcp_close(conn);
    } catch (_e) { /* ignore */ }
  })().catch(() => {});

  const origin = `http://127.0.0.1:${port}`;
  const r = await fetch(`${origin}/cancelgz`, { cache: "no-store" });
  const reader = (r.body as ReadableStream<Uint8Array>).getReader();
  // Read one chunk so no read is in flight, then cancel.
  const first = await reader.read();
  assert(!first.done && (first.value as Uint8Array).length > 0, "E: expected a decoded chunk before cancel");
  await reader.cancel();
  await sleep(120);
  const pooled = G.__poolSize?.(origin) ?? -1;
  await srv;
  ops.tcp_listener_close(listener);
  assert(pooled === 0, `E: cancelled decompressed stream must not pool, got ${pooled}`);
  assert(clientClosed, "E: cancelling must close the socket (frees the decoder too)");
}

G.__poolClear?.();
G.__cacheClear?.();
console.log("stream_decompress.test: all checks passed");
