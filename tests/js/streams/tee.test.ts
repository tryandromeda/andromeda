// Both branches must yield the full source independently.

import { exit } from "andromeda:process";

const watchdog = setTimeout(() => {
  console.error("Tee tests timed out");
  exit(1);
}, 15000);

const ops: any = (globalThis as any).__andromeda__;

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`tee.test: ${msg}`);
}

const enc = (s: string) => new TextEncoder().encode(s);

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

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value as Uint8Array);
  }
  return cat(chunks);
}

function eq(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// 1. Happy path (start-only source): drain branch 1 fully, then branch 2 fully.
{
  const src = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(enc("a"));
      c.enqueue(enc("b"));
      c.enqueue(enc("c"));
      c.close();
    },
  });
  const [b1, b2] = src.tee();
  const t1 = new TextDecoder().decode(await readAll(b1));
  const t2 = new TextDecoder().decode(await readAll(b2));
  assert(t1 === "abc", `1: branch1 got ${JSON.stringify(t1)}`);
  assert(t2 === "abc", `1: branch2 got ${JSON.stringify(t2)}`);
}

// 2. Interleaved reads: alternate one chunk from each branch.
{
  const src = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(enc("x"));
      c.enqueue(enc("y"));
      c.enqueue(enc("z"));
      c.close();
    },
  });
  const [b1, b2] = src.tee();
  const r1 = b1.getReader();
  const r2 = b2.getReader();
  const got1: string[] = [];
  const got2: string[] = [];
  for (let i = 0; i < 4; i++) {
    const a = await r1.read();
    if (!a.done) got1.push(new TextDecoder().decode(a.value as Uint8Array));
    const b = await r2.read();
    if (!b.done) got2.push(new TextDecoder().decode(b.value as Uint8Array));
  }
  assert(got1.join("") === "xyz", `2: branch1 ${got1.join("")}`);
  assert(got2.join("") === "xyz", `2: branch2 ${got2.join("")}`);
}

// 3. Pull-driven, binary-safe source: non-UTF-8 bytes, one chunk per pull.
{
  const chunks = [
    new Uint8Array([0x00, 0x80, 0xff]),
    new Uint8Array([0x0d, 0x0a, 0x42, 0x00]),
  ];
  let i = 0;
  const src = new ReadableStream<Uint8Array>({
    pull(c) {
      if (i < chunks.length) c.enqueue(chunks[i++]);
      else c.close();
    },
  });
  const expected = cat(chunks);
  const [b1, b2] = src.tee();
  const got1 = await readAll(b1);
  const got2 = await readAll(b2);
  assert(eq(got1, expected), `3: branch1 bytes mismatch (len ${got1.length})`);
  assert(eq(got2, expected), `3: branch2 bytes mismatch (len ${got2.length})`);
}

// 3b. Overlapping reads on both branches still get the full sequence.
{
  const src = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(enc("p"));
      c.enqueue(enc("q"));
      c.enqueue(enc("r"));
      c.close();
    },
  });
  const [b1, b2] = src.tee();
  const r1 = b1.getReader();
  const r2 = b2.getReader();
  const got1: string[] = [];
  const got2: string[] = [];
  for (let i = 0; i < 4; i++) {
    // Launch both reads before awaiting either (overlapping in flight).
    const [a, b] = await Promise.all([r1.read(), r2.read()]);
    if (!a.done) got1.push(new TextDecoder().decode(a.value as Uint8Array));
    if (!b.done) got2.push(new TextDecoder().decode(b.value as Uint8Array));
  }
  assert(got1.join("") === "pqr", `3b: branch1 concurrent ${JSON.stringify(got1.join(""))}`);
  assert(got2.join("") === "pqr", `3b: branch2 concurrent ${JSON.stringify(got2.join(""))}`);
}

// 3c. Cancelling one branch does not starve the other: drain the live branch.
{
  const src = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(enc("k"));
      c.enqueue(enc("l"));
      c.enqueue(enc("m"));
      c.close();
    },
  });
  const [b1, b2] = src.tee();
  const cancelled = b2.cancel();
  const t1 = new TextDecoder().decode(await readAll(b1));
  await cancelled;
  assert(t1 === "klm", `3c: live branch after sibling cancel ${JSON.stringify(t1)}`);
}

// 4. Empty source: both branches complete with no data.
{
  const src = new ReadableStream<Uint8Array>({
    start(c) {
      c.close();
    },
  });
  const [b1, b2] = src.tee();
  const got1 = await readAll(b1);
  const got2 = await readAll(b2);
  assert(got1.length === 0 && got2.length === 0, "4: empty branches expected");
}

// 5. tee() on a locked stream throws TypeError.
{
  const src = new ReadableStream<Uint8Array>({
    start(c) {
      c.close();
    },
  });
  src.getReader(); // lock it
  let threw = false;
  try {
    src.tee();
  } catch (e) {
    threw = e instanceof TypeError;
  }
  assert(threw, "5: tee() on a locked stream must throw TypeError");
}

// 6. Tee a real fetch response body.
{
  function b2h(b: Uint8Array): string {
    let s = "";
    for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
    return s;
  }
  const payload = "tee-the-response-body-1234567890";
  const L = JSON.parse(ops.tcp_listen("127.0.0.1", "0"));
  assert(L.success === true, "listen failed");
  const port = L.localAddr.split(":").pop();
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(String(L.resourceId)));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    for (let i = 0; i < 20; i++) {
      const h = await ops.tcp_read_async_hex(conn, "4096");
      if (!h || h.length === 0 || h.includes("0d0a0d0a")) break;
    }
    const resp = `HTTP/1.1 200 OK\r\nContent-Length: ${payload.length}\r\n` +
      `Connection: close\r\n\r\n${payload}`;
    await ops.tcp_write_async_hex(conn, b2h(enc(resp)));
    ops.tcp_close(conn);
  })().catch(() => {});

  const r = await fetch(`http://127.0.0.1:${port}/body`, { cache: "no-store" });
  assert(r.body instanceof ReadableStream, "6: response body should be a stream");
  const [b1, b2] = (r.body as ReadableStream<Uint8Array>).tee();
  const t1 = new TextDecoder().decode(await readAll(b1));
  const t2 = new TextDecoder().decode(await readAll(b2));
  await srv;
  ops.tcp_listener_close(String(L.resourceId));
  assert(t1 === payload, `6: branch1 ${JSON.stringify(t1)}`);
  assert(t2 === payload, `6: branch2 ${JSON.stringify(t2)}`);
}

clearTimeout(watchdog);
console.log("tee.test: all checks passed");
