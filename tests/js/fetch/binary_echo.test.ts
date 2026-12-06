// A non-UTF-8 request body must reach the server byte for byte. Uses raw TCP
// ops for the echo server since serve reads requests as lossy UTF-8.

import { serve } from "andromeda:http";

const ops: any = (globalThis as any).__andromeda__;

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`binary_echo.test: ${msg}`);
}

function hexToBytes(hex: string): Uint8Array {
  const len = hex.length >> 1;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return out;
}

function indexOfBytes(hay: Uint8Array, needle: number[], from = 0): number {
  outer:
  for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function concat(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

// Accept one connection, read the request, and echo its body bytes back.
async function echoOnce(listenerRid: string): Promise<void> {
  const acceptRaw = await ops.tcp_accept_async(listenerRid);
  const accept = JSON.parse(acceptRaw);
  if (!accept || accept.success !== true) {
    throw new Error(`accept failed: ${acceptRaw}`);
  }
  const conn = String(accept.resourceId);

  const CRLFCRLF = [0x0d, 0x0a, 0x0d, 0x0a];
  const chunks: Uint8Array[] = [];
  let buf = new Uint8Array(0);
  let headEnd = -1;
  let contentLength = 0;

  // Read until the head terminator, then until the full declared body arrives.
  while (true) {
    const hex = await ops.tcp_read_async_hex(conn, "4096");
    if (!hex || hex.length === 0) break; // EOF
    chunks.push(hexToBytes(hex));
    buf = concat(chunks);

    if (headEnd < 0) {
      headEnd = indexOfBytes(buf, CRLFCRLF);
      if (headEnd >= 0) {
        const head = new TextDecoder().decode(buf.subarray(0, headEnd));
        const m = head.match(/content-length:\s*(\d+)/i);
        contentLength = m ? parseInt(m[1], 10) : 0;
      }
    }
    if (headEnd >= 0 && buf.length >= headEnd + 4 + contentLength) break;
  }

  const body = headEnd >= 0 ?
    buf.subarray(headEnd + 4, headEnd + 4 + contentLength) :
    new Uint8Array(0);

  const head = `HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n` +
    `Connection: close\r\n\r\n`;
  const headBytes = new TextEncoder().encode(head);
  const response = concat([headBytes, new Uint8Array(body)]);

  await ops.tcp_write_async_bytes(conn, response);
  ops.tcp_close(conn);
}

const listenRaw = ops.tcp_listen("127.0.0.1", "0");
const listen = JSON.parse(listenRaw);
assert(listen.success === true, `tcp_listen failed: ${listenRaw}`);
const listenerRid = String(listen.resourceId);
const port = listen.localAddr.split(":").pop();

// Await first: top-level throws before the first await aren't reported.
await Promise.resolve();
assert(
  typeof ops.tcp_write_async_bytes === "function",
  "native Uint8Array TCP write op must be available",
);

// Run the server alongside the fetch and surface its errors.
let serverError: unknown = null;
const serverDone = echoOnce(listenerRid).catch((e) => {
  serverError = e;
});

// Invalid UTF-8: 0x80, 0xFF, lone continuation bytes, NUL.
const payload = new Uint8Array([
  0x00,
  0x01,
  0x7f,
  0x80,
  0xff,
  0xfe,
  0xc0,
  0x80,
  0xed,
  0xa0,
  0x80,
  0x42,
]);

const res = await fetch(`http://127.0.0.1:${port}/`, {
  method: "POST",
  body: payload,
});

assert(res.status === 200, `expected 200, got ${res.status}`);

const echoed = new Uint8Array(await res.arrayBuffer());

await serverDone;
if (serverError !== null) {
  throw new Error(`echo server error: ${String(serverError)}`);
}

assert(
  echoed.length === payload.length,
  `length mismatch: sent ${payload.length}, got ${echoed.length}`,
);
for (let i = 0; i < payload.length; i++) {
  assert(
    echoed[i] === payload[i],
    `byte ${i} mismatch: sent 0x${payload[i].toString(16)}, got 0x${
      echoed[i].toString(16)
    }`,
  );
}

ops.tcp_listener_close(listenerRid);

console.log("binary_echo.test: all checks passed");
