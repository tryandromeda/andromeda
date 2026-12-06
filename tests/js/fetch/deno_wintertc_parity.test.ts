// End-to-end verification of Deno and WinterTC fetch parity features:
// blob URLs, file URLs, about:blank, cache invalidation, 307 body preservation, and HTTP_PROXY/NO_PROXY.

// 1. about:blank
import { removeSync, writeTextFileSync } from "andromeda:fs";
import { env, exit } from "andromeda:process";
import { listen } from "andromeda:sockets";
import { serve } from "andromeda:http";
import { sleep } from "andromeda:time";

const blankRes = await fetch("about:blank");
if (blankRes.status !== 200 || (await blankRes.text()) !== "") {
  throw new Error(`about:blank failed: ${blankRes.status}`);
}

// 2. blob: URLs via URL.createObjectURL / revokeObjectURL
const blob = new Blob(["hello blob world"], { type: "text/plain" });
const blobUrl = URL.createObjectURL(blob);
const blobRes = await fetch(blobUrl);
if (
  blobRes.status !== 200 ||
  blobRes.headers.get("content-type") !== "text/plain" ||
  (await blobRes.text()) !== "hello blob world"
) {
  throw new Error(`blob fetch failed: ${blobRes.status}`);
}
URL.revokeObjectURL(blobUrl);
let revokedFailed = false;
try {
  await fetch(blobUrl);
} catch {
  revokedFailed = true;
}
if (!revokedFailed) throw new Error("Expected revoked blob URL to reject");
console.log("BLOB_URL OK");

// 3. file:// URL
const tmpFile = `/tmp/andromeda-fetch-file-${Date.now()}.json`;
writeTextFileSync(tmpFile, JSON.stringify({ ok: true }));
const fileRes = await fetch(`file://${tmpFile}`);
const fileJson = await fileRes.json() as { ok: boolean };
removeSync(tmpFile);
if (
  fileRes.status !== 200 ||
  fileRes.headers.get("content-type") !== "application/json" ||
  !fileJson.ok
) {
  throw new Error(`file:// fetch failed: ${fileRes.status}`);
}
console.log("FILE_URL OK");

// 4. Cache invalidation on unsafe methods + 307 redirect preserving POST body.
const SERVER_PORT = 18160;
let version = 1;
serve(async (req) => {
  const url = new URL(req.url);
  if (url.pathname === "/item" && req.method === "GET") {
    return new Response(`v${version}`, {
      headers: { "cache-control": "max-age=60" },
    });
  }
  if (url.pathname === "/item" && req.method === "POST") {
    version += 1;
    return new Response("updated", { status: 200 });
  }
  if (url.pathname === "/redir307" && req.method === "POST") {
    return new Response(null, {
      status: 307,
      headers: { location: `http://127.0.0.1:${SERVER_PORT}/echo` },
    });
  }
  if (url.pathname === "/redir308" && req.method === "PUT") {
    return new Response(null, {
      status: 308,
      headers: { location: `http://127.0.0.1:${SERVER_PORT}/echo-put` },
    });
  }
  if (url.pathname === "/echo" && req.method === "POST") {
    return new Response(`echo:${await req.text()}`);
  }
  if (url.pathname === "/echo-put" && req.method === "PUT") {
    return new Response(`put:${await req.text()}`);
  }
  return new Response("not found", { status: 404 });
}, { hostname: "127.0.0.1", port: SERVER_PORT });

await sleep(150);

const g1 = await (await fetch(`http://127.0.0.1:${SERVER_PORT}/item`)).text();
version = 2; // Mutate server without POST; cached GET must still return v1.
const g2 = await (await fetch(`http://127.0.0.1:${SERVER_PORT}/item`)).text();
if (g1 !== "v1" || g2 !== "v1") {
  throw new Error(`Expected cached v1, got ${g1}, ${g2}`);
}
// Unsafe POST must invalidate the cached GET entry.
await fetch(`http://127.0.0.1:${SERVER_PORT}/item`, { method: "POST" });
const g3 = await (await fetch(`http://127.0.0.1:${SERVER_PORT}/item`)).text();
if (g3 !== "v3") {
  throw new Error(`Expected invalidated fresh v3, got ${g3}`);
}
console.log("CACHE_INVALIDATION OK");

// 307 and 308 redirects must preserve buffered request bodies.
const r307 = await fetch(`http://127.0.0.1:${SERVER_PORT}/redir307`, {
  method: "POST",
  body: "keep-this-payload",
});
const r307Text = await r307.text();
if (r307.status !== 200 || r307Text !== "echo:keep-this-payload") {
  throw new Error(`307 body preservation failed: ${r307.status} ${r307Text}`);
}
const r308 = await fetch(`http://127.0.0.1:${SERVER_PORT}/redir308`, {
  method: "PUT",
  body: "keep-put-payload",
});
const r308Text = await r308.text();
if (r308.status !== 200 || r308Text !== "put:keep-put-payload") {
  throw new Error(`308 body preservation failed: ${r308.status} ${r308Text}`);
}
console.log("REDIRECT_307_308_BODY OK");

// 5. HTTP_PROXY + Proxy-Authorization + NO_PROXY
const proxyListener = listen({ hostname: "127.0.0.1", port: 0 });
const proxyPort = proxyListener.addr.transport === "tcp" ? proxyListener.addr.port : 0;
let seenProxyRequestLine = "";
let seenProxyAuth = "";
const enc = new TextEncoder();
const dec = new TextDecoder();

(async () => {
  for await (const conn of proxyListener) {
    (async () => {
      const buf = new Uint8Array(4096);
      const n = await conn.read(buf);
      if (n !== null) {
        const text = dec.decode(buf.subarray(0, n));
        const lines = text.split("\r\n");
        seenProxyRequestLine = lines[0] ?? "";
        for (const l of lines) {
          if (l.toLowerCase().startsWith("proxy-authorization:")) {
            seenProxyAuth = l.slice(l.indexOf(":") + 1).trim();
          }
        }
        const body = "via-proxy";
        await conn.write(
          enc.encode(
            `HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`,
          ),
        );
      }
      conn.close();
    })().catch(() => {});
  }
})().catch(() => {});

env.set("HTTP_PROXY", `http://alice:secret@127.0.0.1:${proxyPort}`);
env.set("NO_PROXY", "127.0.0.1");

// 127.0.0.1 is in NO_PROXY, so it bypasses the proxy.
const directRes = await fetch(`http://127.0.0.1:${SERVER_PORT}/item`, { cache: "no-store" });
if ((await directRes.text()) !== "v3") {
  throw new Error("NO_PROXY bypass failed");
}

// Non-bypassed host routes through HTTP_PROXY with absolute-form URL and Basic auth.
const proxiedRes = await fetch("http://example.internal:8080/hello?x=1");
const proxiedText = await proxiedRes.text();
if (
  proxiedText !== "via-proxy" ||
  !seenProxyRequestLine.startsWith("GET http://example.internal:8080/hello?x=1 HTTP/1.1") ||
  seenProxyAuth !== `Basic ${btoa("alice:secret")}`
) {
  throw new Error(
    `HTTP_PROXY failed: text=${proxiedText} line=${seenProxyRequestLine} auth=${seenProxyAuth}`,
  );
}
proxyListener.close();
console.log("HTTP_PROXY_AND_NO_PROXY OK");
console.log("FETCH_PARITY_TEST_OK");
exit(0);
