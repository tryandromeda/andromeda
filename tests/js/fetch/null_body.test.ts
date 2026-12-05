// Null bodies read as empty and are never marked disturbed (Fetch "consume body").

const ops: any = (globalThis as any).__andromeda__;

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`null_body.test: ${msg}`);
}

// 1. text/arrayBuffer/bytes/blob on a null body resolve empty.
{
  assert((await new Response(null).text()) === "", "text() should be empty");
  assert((await new Response(null).arrayBuffer()).byteLength === 0, "arrayBuffer() empty");
  assert((await new Response(null).bytes()).length === 0, "bytes() empty");
  const b = await new Response(null).blob();
  assert(b.size === 0, "blob() empty");
}

// 2. blob() on a null body is an empty Blob with type "".
{
  const b = await new Response(null).blob();
  assert(b.size === 0, "null-body blob should be empty");
  assert(b.type === "", `null-body blob type should be "", got ${JSON.stringify(b.type)}`);
}

// 3. json() rejects (SyntaxError on empty input); formData() rejects (TypeError).
{
  let jsonErr = false;
  try {
    await new Response(null).json();
  } catch (e) {
    jsonErr = e instanceof SyntaxError;
  }
  assert(jsonErr, "json() on null body should reject with SyntaxError");

  let fdErr = false;
  try {
    await new Response(null).formData();
  } catch (e) {
    fdErr = e instanceof TypeError;
  }
  assert(fdErr, "formData() on null body should reject with TypeError");
}

// 4. A null body is not disturbed: bodyUsed stays false, repeat reads are empty.
{
  const r = new Response(null);
  assert(r.bodyUsed === false, "null body bodyUsed should be false before consume");
  const t1 = await r.text();
  const t2 = await r.text();
  assert(t1 === "" && t2 === "", "repeat text() on null body returns empty both times");
  assert(r.bodyUsed === false, "null body bodyUsed should remain false after consume");
}

// 5. Non-null body still consumes normally and a second consume rejects.
{
  const r = new Response("hello");
  const t = await r.text();
  assert(t === "hello", `non-null text() should work, got ${t}`);
  let used = false;
  try {
    await r.text();
  } catch (_e) {
    used = true;
  }
  assert(used, "second consume of a non-null body should reject (disturbed)");
}

// 6. A real 204 response consumes to empty.
{
  function b2h(b: Uint8Array): string {
    let s = "";
    for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
    return s;
  }
  const enc = (s: string) => new TextEncoder().encode(s);
  const L = JSON.parse(ops.tcp_listen("127.0.0.1", "0"));
  assert(L.success === true, "listen failed");
  const port = L.localAddr.split(":").pop();
  const srv = (async () => {
    const a = JSON.parse(await ops.tcp_accept_async(String(L.resourceId)));
    if (!a?.success) return;
    const conn = String(a.resourceId);
    // Drain the request head.
    for (let i = 0; i < 20; i++) {
      const hex = await ops.tcp_read_async_hex(conn, "4096");
      if (!hex || hex.length === 0 || hex.includes("0d0a0d0a")) break;
    }
    await ops.tcp_write_async_hex(
      conn,
      b2h(enc("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")),
    );
    ops.tcp_close(conn);
  })().catch(() => {});

  const r = await fetch(`http://127.0.0.1:${port}/no-content`, { cache: "no-store" });
  const t = await r.text();
  const bytes = await new Response(null).bytes(); // sanity
  await srv;
  ops.tcp_listener_close(String(L.resourceId));
  assert(r.status === 204, `204 expected, got ${r.status}`);
  assert(t === "", `204 body should consume to "", got ${JSON.stringify(t)}`);
  assert(bytes.length === 0, "sanity bytes empty");
}

console.log("null_body.test: all checks passed");
