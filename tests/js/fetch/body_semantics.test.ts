// Body mixin and Response statics, on constructed objects (no network).

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`body_semantics.test: ${msg}`);
}

// 1. bodyUsed flips after consumption.
{
  const res = new Response("hello world");
  assert(res.bodyUsed === false, "bodyUsed should start false");
  await res.text();
  assert(res.bodyUsed === true, "bodyUsed should be true after text()");
}

// 2. Double consume rejects with TypeError.
{
  const res = new Response("abc");
  await res.text();
  let threw = false;
  try {
    await res.text();
  } catch (e) {
    threw = e instanceof TypeError;
  }
  assert(threw, "second consume should throw TypeError");
}

// 3. Each consume method returns the right type/content.
{
  assert((await new Response("hi").text()) === "hi", "text()");
  const buf = await new Response("hi").arrayBuffer();
  assert(buf instanceof ArrayBuffer && buf.byteLength === 2, "arrayBuffer()");
  const bytes = await new Response("hi").bytes();
  assert(bytes instanceof Uint8Array && bytes.length === 2, "bytes()");
  const json = await new Response('{"a":1}').json();
  assert(json.a === 1, "json()");
  const blob = await new Response("hi").blob();
  assert(blob instanceof Blob && blob.size === 2, "blob()");
}

// 4. json() on invalid JSON rejects.
{
  let threw = false;
  try {
    await new Response("not json").json();
  } catch (_e) {
    threw = true;
  }
  assert(threw, "json() on invalid input should reject");
}

// 5. Response statics.
{
  const j = Response.json({ a: 1 });
  assert(j.status === 200, "Response.json default status 200");
  assert(
    (j.headers.get("content-type") || "").includes("application/json"),
    "Response.json sets Content-Type",
  );
  assert((await j.json()).a === 1, "Response.json body round-trips");

  const e = Response.error();
  assert(e.type === "error" && e.status === 0, "Response.error()");

  const r = Response.redirect("https://example.com/x", 301);
  assert(r.status === 301, "Response.redirect status");
  assert(
    (r.headers.get("location") || "") === "https://example.com/x",
    "Response.redirect sets Location",
  );

  let threw = false;
  try {
    Response.redirect("https://example.com/", 200);
  } catch (e) {
    threw = e instanceof RangeError;
  }
  assert(threw, "Response.redirect with non-redirect status throws RangeError");
}

console.log("body_semantics.test: all checks passed");
