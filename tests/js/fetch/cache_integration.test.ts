// HTTP cache against an in-process server. A cache hit shows up as no new connection.

const ops: any = (globalThis as any).__andromeda__;
const G = globalThis as any;

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`cache_integration.test: ${msg}`);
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
async function readReq(conn: string): Promise<string> {
  const CR = [13, 10, 13, 10];
  const cs: Uint8Array[] = [];
  let buf = new Uint8Array(0), he = -1, cl = 0;
  while (true) {
    const hx = await ops.tcp_read_async_hex(conn, "4096");
    if (!hx || hx.length === 0) break;
    cs.push(h2b(hx));
    buf = cat(cs);
    if (he < 0) {
      he = idx(buf, CR);
      if (he >= 0) {
        const h = new TextDecoder().decode(buf.subarray(0, he));
        const m = h.match(/content-length:\s*(\d+)/i);
        cl = m ? parseInt(m[1], 10) : 0;
      }
    }
    if (he >= 0 && buf.length >= he + 4 + cl) break;
  }
  return new TextDecoder().decode(buf);
}
async function send(conn: string, status: number, extra: string, body: string) {
  const head = `HTTP/1.1 ${status} S\r\n` +
    (body.length || status === 304 ? `Content-Length: ${body.length}\r\n` : "") +
    extra + `Connection: close\r\n\r\n`;
  await ops.tcp_write_async_hex(conn, b2h(new TextEncoder().encode(head + body)));
  ops.tcp_close(conn);
}

// Accept up to `n` connections, passing each to `handler`, and count them.
function acceptN(
  listener: string,
  n: number,
  handler: (req: string, i: number, conn: string) => Promise<void>,
): { done: Promise<void>; countRef: { n: number } } {
  const countRef = { n: 0 };
  const done = (async () => {
    for (let i = 0; i < n; i++) {
      const raw = await ops.tcp_accept_async(listener);
      const a = JSON.parse(raw);
      if (!a || a.success !== true) return;
      countRef.n++;
      await handler(await readReq(String(a.resourceId)), i, String(a.resourceId));
    }
  })().catch(() => {});
  return { done, countRef };
}

function listen(): { listener: string; port: string } {
  const L = JSON.parse(ops.tcp_listen("127.0.0.1", "0"));
  assert(L.success === true, "listen failed");
  return { listener: String(L.resourceId), port: L.localAddr.split(":").pop() };
}

// === A. max-age: two GETs, one connection ===
{
  G.__cacheClear();
  const { listener, port } = listen();
  // The second fetch is a cache hit.
  const srv = acceptN(listener, 1, async (_req, _i, conn) => {
    await send(conn, 200, "Cache-Control: max-age=300\r\n", "payload-v1");
  });
  const r1 = await fetch(`http://127.0.0.1:${port}/a`);
  const b1 = await r1.text();
  const r2 = await fetch(`http://127.0.0.1:${port}/a`);
  const b2 = await r2.text();
  ops.tcp_listener_close(listener);
  await srv.done;
  assert(b1 === "payload-v1", `A: first body ${b1}`);
  assert(b2 === "payload-v1", `A: cached body ${b2}`);
  assert(srv.countRef.n === 1, `A: expected 1 connection, got ${srv.countRef.n}`);
}

// === B. ETag revalidation: stale entry, server replies 304, body reused ===
{
  G.__cacheClear();
  const { listener, port } = listen();
  let secondHadINM = false;
  const srv = acceptN(listener, 2, async (req, i, conn) => {
    if (i === 0) {
      // Immediately stale (max-age=0) but has a validator.
      await send(conn, 200, 'ETag: "v1"\r\nCache-Control: max-age=0\r\n', "etag-body");
    } else {
      secondHadINM = /if-none-match:\s*"v1"/i.test(req);
      await send(conn, 304, 'ETag: "v1"\r\nCache-Control: max-age=0\r\n', "");
    }
  });
  const r1 = await fetch(`http://127.0.0.1:${port}/b`);
  const b1 = await r1.text();
  const r2 = await fetch(`http://127.0.0.1:${port}/b`);
  const b2 = await r2.text();
  ops.tcp_listener_close(listener);
  await srv.done;
  assert(b1 === "etag-body", `B: first body ${b1}`);
  assert(secondHadINM, "B: second request sent If-None-Match");
  assert(b2 === "etag-body", `B: 304 reused stored body, got ${b2}`);
  assert(srv.countRef.n === 2, `B: expected 2 connections, got ${srv.countRef.n}`);
}

// === C. cache: "no-store" always hits the network ===
{
  G.__cacheClear();
  const { listener, port } = listen();
  const srv = acceptN(listener, 2, async (_req, i, conn) => {
    await send(conn, 200, "Cache-Control: max-age=300\r\n", "ns-" + i);
  });
  const r1 = await fetch(`http://127.0.0.1:${port}/c`, { cache: "no-store" });
  const b1 = await r1.text();
  const r2 = await fetch(`http://127.0.0.1:${port}/c`, { cache: "no-store" });
  const b2 = await r2.text();
  ops.tcp_listener_close(listener);
  await srv.done;
  assert(b1 === "ns-0" && b2 === "ns-1", `C: bodies ${b1},${b2}`);
  assert(srv.countRef.n === 2, `C: no-store expected 2 connections, got ${srv.countRef.n}`);
}

// === D. cache: "only-if-cached" on a miss -> network error ===
{
  G.__cacheClear();
  const { listener, port } = listen();
  // Expect zero connections.
  const srv = acceptN(listener, 0, async (_req, _i, conn) => {
    await send(conn, 200, "Cache-Control: max-age=300\r\n", "should-not-serve");
  });
  let threw = false;
  try {
    await fetch(`http://127.0.0.1:${port}/d`, { cache: "only-if-cached" });
  } catch (e) {
    threw = e instanceof TypeError;
  }
  ops.tcp_listener_close(listener);
  await srv.done;
  assert(threw, "D: only-if-cached miss should reject with TypeError");
  assert(srv.countRef.n === 0, `D: only-if-cached miss must not connect, got ${srv.countRef.n}`);
}

G.__cacheClear();
console.log("cache_integration.test: all checks passed");
