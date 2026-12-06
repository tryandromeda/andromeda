// AbortSignal with fetch. Hermetic: fetch rejects before any network I/O.

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`abort.test: ${msg}`);
}

// 1. Aborted before fetch starts: immediate AbortError.
{
  const c = new AbortController();
  c.abort();
  let err: any = null;
  try {
    await fetch("http://127.0.0.1:9/never", { signal: c.signal });
  } catch (e) {
    err = e;
  }
  assert(err !== null, "pre-aborted fetch should reject");
  assert(err.name === "AbortError", `expected AbortError, got ${err?.name}`);
}

// 2. A custom abort reason is propagated.
{
  const c = new AbortController();
  const reason = new Error("custom-reason");
  c.abort(reason);
  let err: any = null;
  try {
    await fetch("http://127.0.0.1:9/never", { signal: c.signal });
  } catch (e) {
    err = e;
  }
  assert(err === reason, "custom abort reason should be the rejection value");
}

// 3. An already-elapsed timeout signal aborts with TimeoutError.
{
  const signal = AbortSignal.timeout(0);
  // Give the 0ms timer a microtask turn to fire.
  await new Promise((r) => setTimeout(r, 10));
  let err: any = null;
  try {
    await fetch("http://127.0.0.1:9/never", { signal });
  } catch (e) {
    err = e;
  }
  assert(err !== null, "timed-out fetch should reject");
  assert(
    err.name === "TimeoutError",
    `expected TimeoutError, got ${err?.name}`,
  );
}

console.log("abort.test: all checks passed");
