// Keep-alive pooling: same-origin GETs reuse a connection, `Connection: close`
// forces a reconnect, and origins don't share connections.

const ops: any = (globalThis as any).__andromeda__;
const G = globalThis as any;

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`keepalive.test: ${msg}`);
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

// Read one request head up to CRLFCRLF. Null on EOF.
async function readHead(conn: string): Promise<string | null> {
  const CRLFCRLF = [0x0d, 0x0a, 0x0d, 0x0a];
  const chunks: Uint8Array[] = [];
  let buf = new Uint8Array(0);
  while (true) {
    const hex = await ops.tcp_read_async_hex(conn, "4096");
    if (!hex || hex.length === 0) return chunks.length ? new TextDecoder().decode(buf) : null;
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

async function writeFramed(conn: string, body: string, connection: string) {
  const head = `HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n` +
    `Connection: ${connection}\r\n\r\n`;
  await ops.tcp_write_async_hex(conn, b2h(new TextEncoder().encode(head + body)));
}

// === A. keep-alive: one connection serves two sequential requests ===
{
  G.__poolClear?.();
  const { listener, port } = listen();
  let accepts = 0;
  let served = 0;
  const srv = (async () => {
    // One connection, up to two responses.
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    if (!a || a.success !== true) return;
    accepts++;
    const conn = String(a.resourceId);
    for (let i = 0; i < 2; i++) {
      const head = await readHead(conn);
      if (head === null) break;
      served++;
      await writeFramed(conn, "resp-" + i, "keep-alive");
    }
    ops.tcp_close(conn);
  })().catch(() => {});

  const origin = `http://127.0.0.1:${port}`;
  const r1 = await fetch(`http://127.0.0.1:${port}/x`);
  const b1 = await r1.text();
  const pooledAfter1 = G.__poolSize?.(origin) ?? -1;
  const r2 = await fetch(`http://127.0.0.1:${port}/x`);
  const b2 = await r2.text();
  await srv;
  ops.tcp_listener_close(listener);

  assert(b1 === "resp-0", `A: first body ${b1}`);
  assert(b2 === "resp-1", `A: second body ${b2}`);
  assert(accepts === 1, `A: expected 1 connection (keep-alive reuse), got ${accepts}`);
  assert(served === 2, `A: expected 2 requests served, got ${served}`);
  assert(pooledAfter1 === 1, `A: connection should be pooled after first response, got ${pooledAfter1}`);
}

// === B. server Connection: close forces a reconnect ===
{
  G.__poolClear?.();
  const { listener, port } = listen();
  let accepts = 0;
  const srv = (async () => {
    for (let c = 0; c < 2; c++) {
      const a = JSON.parse(await ops.tcp_accept_async(listener));
      if (!a || a.success !== true) return;
      accepts++;
      const conn = String(a.resourceId);
      await readHead(conn);
      await writeFramed(conn, "c-" + c, "close");
      ops.tcp_close(conn);
    }
  })().catch(() => {});

  const r1 = await fetch(`http://127.0.0.1:${port}/y`);
  const b1 = await r1.text();
  const r2 = await fetch(`http://127.0.0.1:${port}/y`);
  const b2 = await r2.text();
  await srv;
  ops.tcp_listener_close(listener);

  assert(b1 === "c-0" && b2 === "c-1", `B: bodies ${b1},${b2}`);
  assert(accepts === 2, `B: Connection: close should reconnect, got ${accepts} accepts`);
  assert((G.__poolSize?.(`http://127.0.0.1:${port}`) ?? 0) === 0, "B: nothing pooled after close");
}

// === C. different origins (ports) do not share a pooled connection ===
{
  G.__poolClear?.();
  const s1 = listen();
  const s2 = listen();
  let a1 = 0, a2 = 0;
  const srv1 = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(s1.listener));
    if (a?.success) { a1++; const c = String(a.resourceId); await readHead(c); await writeFramed(c, "one", "keep-alive"); ops.tcp_close(c); }
  })().catch(() => {});
  const srv2 = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(s2.listener));
    if (a?.success) { a2++; const c = String(a.resourceId); await readHead(c); await writeFramed(c, "two", "keep-alive"); ops.tcp_close(c); }
  })().catch(() => {});

  const r1 = await fetch(`http://127.0.0.1:${s1.port}/`);
  const b1 = await r1.text();
  const r2 = await fetch(`http://127.0.0.1:${s2.port}/`);
  const b2 = await r2.text();
  await srv1;
  await srv2;
  ops.tcp_listener_close(s1.listener);
  ops.tcp_listener_close(s2.listener);

  assert(b1 === "one" && b2 === "two", `C: bodies ${b1},${b2}`);
  assert(a1 === 1 && a2 === 1, `C: each origin connected once, got ${a1},${a2}`);
}

// === D. bodiless 304 over a kept-alive connection does not hang ===
// A 304 has no Content-Length, so the reader must stop at the head instead of waiting for EOF.
{
  G.__poolClear?.();
  G.__cacheClear?.();
  const s = listen();
  let acc = 0;
  const srv2 = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(s.listener));
    if (!a?.success) return;
    acc++;
    const conn = String(a.resourceId);
    await readHead(conn);
    const first = 'HTTP/1.1 200 OK\r\nContent-Length: 8\r\nETag: "z"\r\n' +
      "Cache-Control: max-age=0\r\nConnection: keep-alive\r\n\r\nrev-body";
    await ops.tcp_write_async_hex(conn, b2h(new TextEncoder().encode(first)));
    await readHead(conn);
    const notModified = 'HTTP/1.1 304 Not Modified\r\nETag: "z"\r\n' +
      "Cache-Control: max-age=0\r\nConnection: keep-alive\r\n\r\n";
    await ops.tcp_write_async_hex(conn, b2h(new TextEncoder().encode(notModified)));
    ops.tcp_close(conn);
  })().catch(() => {});

  const r1 = await fetch(`http://127.0.0.1:${s.port}/r`);
  const b1 = await r1.text();
  const r2 = await fetch(`http://127.0.0.1:${s.port}/r`); // revalidate -> 304 (bodiless, keep-alive)
  const b2 = await r2.text();
  await srv2;
  ops.tcp_listener_close(s.listener);

  assert(b1 === "rev-body", `D: first body ${b1}`);
  assert(b2 === "rev-body", `D: 304 over keep-alive reused stored body, got ${b2}`);
  assert(acc === 1, `D: keep-alive reuse expected 1 connection, got ${acc}`);
}

G.__poolClear?.();
G.__cacheClear?.();
console.log("keepalive.test: all checks passed");
