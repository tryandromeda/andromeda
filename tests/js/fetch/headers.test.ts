// Headers conformance: validation, combined values, Set-Cookie, guards.

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`headers.test: ${msg}`);
}

// 1. Combined values: duplicate names join with ", " on get().
{
  const h = new Headers();
  h.append("X-Test", "a");
  h.append("X-Test", "b");
  assert(h.get("x-test") === "a, b", "combined values should join with ', '");
}

// 2. Set-Cookie is never combined; getSetCookie returns each value.
{
  const h = new Headers();
  h.append("Set-Cookie", "a=1");
  h.append("Set-Cookie", "b=2");
  const sc = h.getSetCookie();
  assert(
    sc.length === 2 && sc[0] === "a=1" && sc[1] === "b=2",
    "getSetCookie should return individual values",
  );
}

// 3. Invalid header name/value throws TypeError.
{
  let threwName = false;
  try {
    new Headers().set("bad name", "x");
  } catch (e) {
    threwName = e instanceof TypeError;
  }
  assert(threwName, "invalid header name should throw TypeError");

  let threwValue = false;
  try {
    new Headers().set("X-Ok", "bad\nvalue");
  } catch (e) {
    threwValue = e instanceof TypeError;
  }
  assert(threwValue, "invalid header value should throw TypeError");
}

// 4. "none"-guard Headers (user-created) has no forbidden-name restriction.
{
  const h = new Headers();
  h.set("Cookie", "session=1");
  assert(h.get("cookie") === "session=1", "none guard allows Cookie");
}

// 5. Request ("request" guard) drops forbidden request headers silently.
{
  const req = new Request("https://example.com/", {
    headers: { "X-Allowed": "1", "Host": "evil.com", "Sec-Foo": "x" },
  });
  assert(req.headers.get("x-allowed") === "1", "allowed header kept");
  assert(req.headers.get("host") === null, "forbidden Host dropped under request guard");
  assert(req.headers.get("sec-foo") === null, "sec- prefixed header dropped under request guard");
}

// 6. Request keeps Cookie, Origin and Referer, which server runtimes send.
{
  const req = new Request("https://example.com/", {
    headers: { "Cookie": "a=1", "Origin": "https://o.test", "Referer": "https://o.test/" },
  });
  assert(req.headers.get("cookie") === "a=1", "Cookie kept under request guard");
  assert(req.headers.get("origin") === "https://o.test", "Origin kept under request guard");
  assert(req.headers.get("referer") === "https://o.test/", "Referer kept under request guard");
}

console.log("headers.test: all checks passed");
