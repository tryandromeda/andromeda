// Tests for HTTP/1.1 keep-alive, chunked request decoding, HEAD responses, and chunked ReadableStream responses.

import { exit } from "andromeda:process";
import { connectConnection } from "andromeda:sockets";
import { serve } from "andromeda:http";
import { sleep } from "andromeda:time";

const PORT = 18202;
let counter = 0;

serve(async (req) => {
  const url = new URL(req.url);
  if (url.pathname === "/count") {
    return new Response(`hit-${++counter}`);
  }
  if (url.pathname === "/echo" && req.method === "POST") {
    return new Response(`echo:${await req.text()}`);
  }
  if (url.pathname === "/sse") {
    const enc = new TextEncoder();
    const events = ["data: alpha\n\n", "data: beta\n\n", "data: gamma\n\n"];
    let idx = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (idx >= events.length) {
          controller.close();
          return;
        }
        if (idx > 0) await sleep(10);
        controller.enqueue(enc.encode(events[idx++]));
      },
    });
    return new Response(stream, {
      headers: { "content-type": "text/event-stream" },
    });
  }
  return new Response("not found", { status: 404 });
}, { hostname: "127.0.0.1", port: PORT });

await sleep(150);

const enc = new TextEncoder();
const dec = new TextDecoder();

// 1. Multiple requests over one keep-alive TCP socket, including HEAD and chunked POST.
const conn = await connectConnection({ hostname: "127.0.0.1", port: PORT });

await conn.write(enc.encode("GET /count HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n"));
const b1 = new Uint8Array(4096);
const n1 = await conn.read(b1);
const r1 = dec.decode(b1.subarray(0, n1 ?? 0));
if (!r1.includes("hit-1") || !r1.toLowerCase().includes("connection: keep-alive")) {
  throw new Error(`Keep-alive GET 1 failed: ${r1}`);
}

await conn.write(enc.encode("HEAD /count HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n"));
const b2 = new Uint8Array(4096);
const n2 = await conn.read(b2);
const r2 = dec.decode(b2.subarray(0, n2 ?? 0));
if (!r2.startsWith("HTTP/1.1 200") || !r2.endsWith("\r\n\r\n")) {
  throw new Error(`Keep-alive HEAD failed: ${r2}`);
}

const chunkedPost =
  "POST /echo HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n" +
  "4;ext=1\r\ntest\r\n" +
  "8\r\n-chunked\r\n" +
  "0\r\n\r\n";
await conn.write(enc.encode(chunkedPost));
const b3 = new Uint8Array(4096);
const n3 = await conn.read(b3);
const r3 = dec.decode(b3.subarray(0, n3 ?? 0));
conn.close();
if (!r3.includes("echo:test-chunked")) {
  throw new Error(`Chunked POST on keep-alive socket failed: ${r3}`);
}

// 2. Streaming chunked ReadableStream response.
const sseRes = await fetch(`http://127.0.0.1:${PORT}/sse`);
const sseText = await sseRes.text();
if (
  sseRes.status !== 200 ||
  !sseText.includes("data: alpha") ||
  !sseText.includes("data: beta") ||
  !sseText.includes("data: gamma")
) {
  throw new Error(`Chunked streaming response failed: ${sseRes.status} ${sseText}`);
}

console.log("keepalive_chunked.test: all checks passed");
exit(0);
