// HTTP fixture server for manual fetch testing (redirects, body echo, /slow):
//
//   andromeda run tests/js/fetch/fixture_server.ts            # terminal 1
//   andromeda run <your-fetch-script>.ts                      # terminal 2
//
// Decompression is covered by the Rust tests in ext/fetch/decompress.rs.

import { env } from "andromeda:process";
import { serve } from "andromeda:http";

const PORT = Number(env.get("FIXTURE_PORT") ?? "8799");

async function handler(req: any): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;

  // /echo: method and body length as JSON.
  if (path === "/echo") {
    return Response.json({ method: req.method, ok: true });
  }

  // /echo-body: the request body bytes, unchanged.
  if (path === "/echo-body") {
    const bytes = new Uint8Array(await req.arrayBuffer());
    return new Response(bytes, {
      headers: { "Content-Type": "application/octet-stream" },
    });
  }

  // Big enough to expose quadratic serialization; includes non-UTF-8 bytes.
  if (path === "/large-response") {
    const bytes = new Uint8Array(16 * 1024);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 131 + 7) & 0xff;
    return new Response(bytes, {
      headers: { "Content-Type": "application/octet-stream" },
    });
  }

  // /redirect/N: 302 chain down to /final.
  if (path.startsWith("/redirect/")) {
    const n = parseInt(path.slice("/redirect/".length), 10) || 0;
    const loc = n > 0 ? `/redirect/${n - 1}` : "/final";
    return new Response(null, { status: 302, headers: { Location: loc } });
  }

  // /redirect-303, /redirect-307: method rewriting cases.
  if (path === "/redirect-303") {
    return new Response(null, { status: 303, headers: { Location: "/final" } });
  }
  if (path === "/redirect-307") {
    return new Response(null, { status: 307, headers: { Location: "/final" } });
  }

  // /loop: infinite redirect (hits the 20-redirect cap).
  if (path === "/loop") {
    return new Response(null, { status: 302, headers: { Location: "/loop" } });
  }

  if (path === "/final") {
    return Response.json({
      method: req.method,
      auth: req.headers.get("authorization") ?? "<none>",
    });
  }

  return new Response("ok", { status: 200 });
}

console.log(`fixture server listening on http://127.0.0.1:${PORT}`);
await serve({ port: PORT, handler });
