// Cookie jar: Set-Cookie is stored and sent back on matching requests, plus
// direct checks of the domain/path/Secure/expiry rules.

const ops: any = (globalThis as any).__andromeda__;
const G = globalThis as any;

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`cookies.test: ${msg}`);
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

// Read one full HTTP/1.1 request (head + Content-Length body) from a connection.
async function readRequest(conn: string): Promise<string> {
  const CRLFCRLF = [0x0d, 0x0a, 0x0d, 0x0a];
  const chunks: Uint8Array[] = [];
  let buf = new Uint8Array(0), headEnd = -1, contentLength = 0;
  while (true) {
    const hex = await ops.tcp_read_async_hex(conn, "4096");
    if (!hex || hex.length === 0) break;
    chunks.push(h2b(hex));
    buf = cat(chunks);
    if (headEnd < 0) {
      headEnd = idx(buf, CRLFCRLF);
      if (headEnd >= 0) {
        const head = new TextDecoder().decode(buf.subarray(0, headEnd));
        const m = head.match(/content-length:\s*(\d+)/i);
        contentLength = m ? parseInt(m[1], 10) : 0;
      }
    }
    if (headEnd >= 0 && buf.length >= headEnd + 4 + contentLength) break;
  }
  return new TextDecoder().decode(buf);
}

async function respond(conn: string, extraHeaders: string, body: string) {
  const head = `HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n` +
    extraHeaders + `Connection: close\r\n\r\n`;
  await ops.tcp_write_async_hex(
    conn,
    b2h(cat([new TextEncoder().encode(head + body)])),
  );
  ops.tcp_close(conn);
}

// === Network round-trip: Set-Cookie stored, then sent back ===
G.__clearAllCookies?.();
const L = JSON.parse(ops.tcp_listen("127.0.0.1", "0"));
assert(L.success === true, "listen failed");
const listener = String(L.resourceId);
const port = L.localAddr.split(":").pop();

// First connection sets a cookie, the second echoes the Cookie header.
let receivedCookieHeader = "<none>";
const server = (async () => {
  // connection 1
  {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    const c = String(a.resourceId);
    await readRequest(c);
    await respond(c, "Set-Cookie: sid=abc123; Path=/\r\n", "set");
  }
  // connection 2
  {
    const a = JSON.parse(await ops.tcp_accept_async(listener));
    const c = String(a.resourceId);
    const req = await readRequest(c);
    const m = req.match(/\r\ncookie:\s*([^\r\n]*)/i);
    receivedCookieHeader = m ? m[1] : "<none>";
    await respond(c, "", "ok");
  }
})().catch((e) => {
  receivedCookieHeader = "SERVER_ERROR:" + String(e);
});

const r1 = await fetch(`http://127.0.0.1:${port}/`);
assert(r1.status === 200, `first status ${r1.status}`);
await r1.text();
const r2 = await fetch(`http://127.0.0.1:${port}/`);
assert(r2.status === 200, `second status ${r2.status}`);
await r2.text();
await server;
ops.tcp_listener_close(listener);

assert(
  receivedCookieHeader.includes("sid=abc123"),
  `second request should carry Cookie sid=abc123, got: ${receivedCookieHeader}`,
);

// === Network round-trip: Cookie, Origin and Referer set by the caller are sent ===
G.__clearAllCookies?.();
{
  const L2 = JSON.parse(ops.tcp_listen("127.0.0.1", "0"));
  assert(L2.success === true, "listen failed");
  const listener2 = String(L2.resourceId);
  const port2 = L2.localAddr.split(":").pop();

  let head = "";
  const server2 = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(listener2));
    const c = String(a.resourceId);
    head = await readRequest(c);
    await respond(c, "", "ok");
  })().catch((e) => {
    head = "SERVER_ERROR:" + String(e);
  });

  const r = await fetch(`http://127.0.0.1:${port2}/`, {
    headers: { "Cookie": "a=1", "Origin": "http://o.test", "Referer": "http://o.test/page" },
  });
  await r.text();
  await server2;
  ops.tcp_listener_close(listener2);

  const sent = (name: string) => head.match(new RegExp(`\r\n${name}:\\s*([^\r\n]*)`, "i"))?.[1] ?? "<none>";
  assert(sent("cookie") === "a=1", `caller Cookie should be sent, got: ${sent("cookie")}`);
  assert(sent("origin") === "http://o.test", `caller Origin should be sent, got: ${sent("origin")}`);
  assert(sent("referer") === "http://o.test/page", `caller Referer should be sent, got: ${sent("referer")}`);
}

// === Matching rules (cookies.ts helpers) ===
G.__clearAllCookies?.();

// Domain mismatch: a cookie for example.com is not sent to other.com.
G.__handleSetCookie("d=1; Domain=example.com; Path=/", "http://example.com/");
assert(
  (G.__generateCookieHeader("http://example.com/") || "").includes("d=1"),
  "cookie sent to matching domain",
);
assert(
  !(G.__generateCookieHeader("http://other.com/") || "").includes("d=1"),
  "cookie withheld from non-matching domain",
);

// Path match: Path=/api cookie only sent under /api.
G.__clearAllCookies?.();
G.__handleSetCookie("p=1; Path=/api", "http://h.test/api/x");
assert(
  (G.__generateCookieHeader("http://h.test/api/y") || "").includes("p=1"),
  "path cookie sent under matching path",
);
assert(
  !(G.__generateCookieHeader("http://h.test/other") || "").includes("p=1"),
  "path cookie withheld outside path",
);

// Secure: Secure cookie set over https not sent over http.
G.__clearAllCookies?.();
G.__handleSetCookie("s=1; Path=/; Secure", "https://sec.test/");
assert(
  (G.__generateCookieHeader("https://sec.test/") || "").includes("s=1"),
  "secure cookie sent over https",
);
assert(
  !(G.__generateCookieHeader("http://sec.test/") || "").includes("s=1"),
  "secure cookie withheld over http",
);

// Expiry: Max-Age=0 removes the cookie.
G.__clearAllCookies?.();
G.__handleSetCookie("e=1; Path=/; Max-Age=0", "http://exp.test/");
assert(
  !(G.__generateCookieHeader("http://exp.test/") || "").includes("e=1"),
  "expired (Max-Age=0) cookie not sent",
);

G.__clearAllCookies?.();
console.log("cookies.test: all checks passed");
