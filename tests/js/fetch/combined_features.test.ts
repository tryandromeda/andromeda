// Cookie jar, keep-alive pooling and HTTP cache together: /login sets a
// cookie, /data reuses the connection and is cached, the third request hits
// the cache.

const ops: any = (globalThis as any).__andromeda__;
const G = globalThis as any;

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`combined_features.test: ${msg}`);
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
async function write(conn: string, extra: string, body: string, connection: string) {
  const head = `HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n` +
    extra + `Connection: ${connection}\r\n\r\n`;
  await ops.tcp_write_async_hex(conn, b2h(new TextEncoder().encode(head + body)));
}

G.__poolClear?.();
G.__cacheClear?.();
G.__clearAllCookies?.();

const L = JSON.parse(ops.tcp_listen("127.0.0.1", "0"));
assert(L.success === true, "listen failed");
const listener = String(L.resourceId);
const port = L.localAddr.split(":").pop();

let accepts = 0;
let cookieOnData = "<none>";
const srv = (async () => {
  // One connection, two requests (keep-alive): /login then /data.
  const a = JSON.parse(await ops.tcp_accept_async(listener));
  if (!a || a.success !== true) return;
  accepts++;
  const conn = String(a.resourceId);

  // req1: /login -> set cookie, do not cache.
  await readHead(conn);
  await write(conn, "Set-Cookie: sid=1; Path=/\r\nCache-Control: no-store\r\n", "login-ok", "keep-alive");

  // req2: /data -> capture Cookie, cacheable.
  const head2 = await readHead(conn);
  if (head2) {
    const m = head2.match(/\r\ncookie:\s*([^\r\n]*)/i);
    cookieOnData = m ? m[1] : "<none>";
  }
  await write(conn, "Cache-Control: max-age=300\r\n", "data-v1", "keep-alive");

  ops.tcp_close(conn);
})().catch(() => {});

const origin = `http://127.0.0.1:${port}`;

const r1 = await fetch(`${origin}/login`);
assert((await r1.text()) === "login-ok", "req1 body");

const r2 = await fetch(`${origin}/data`);
assert((await r2.text()) === "data-v1", "req2 body");

const r3 = await fetch(`${origin}/data`); // expect cache hit (no network)
const b3 = await r3.text();

await srv;
ops.tcp_listener_close(listener);

assert(cookieOnData.includes("sid=1"), `cookie reached /data, got: ${cookieOnData}`);
assert(accepts === 1, `keep-alive: req1+req2 should share one connection, got ${accepts} accepts`);
assert(b3 === "data-v1", `req3 should be served from cache, got: ${b3}`);

G.__poolClear?.();
G.__cacheClear?.();
G.__clearAllCookies?.();
console.log("combined_features.test: all checks passed");
