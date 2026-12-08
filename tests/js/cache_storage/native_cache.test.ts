function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
function equal(actual: unknown, expected: unknown, message: string) { assert(Object.is(actual, expected), `${message}. Expected ${String(expected)}, got ${String(actual)}`); }
async function rejects(action: Promise<unknown>, kind: string) { try { await action; } catch (error) { equal((error as Error).name, kind, "Unexpected rejection type"); return; } throw new Error(`Expected ${kind}`); }
const prefix = `native-cache-${crypto.randomUUID()}`;
const name = `${prefix}-z`;
const names = [name, `${prefix}-a`];
const worker = new Worker(new URL("./cache_server.worker.ts", import.meta.url), { type: "module" });
const port = await new Promise<number>((resolve, reject) => { worker.onmessage = event => resolve(event.data.port); worker.onerror = reject; });
const base = `http://127.0.0.1:${port}`;
try {
  const cache = await caches.open(name);
  await caches.open(names[1]);
  const lone = prefix + "\ud800";
  await caches.open(lone);
  assert((await caches.keys()).includes(lone), "Cache names preserve lone UTF-16 surrogates");
  assert(!(await caches.keys()).includes(prefix + "\ufffd"), "Cache names do not merge different DOMStrings");
  await caches.delete(lone);
  const listed = await caches.keys();
  assert(listed.indexOf(name) < listed.indexOf(names[1]), "Cache names preserve insertion order");
  const original = new Response("héllo", { headers: { "X-Example": "kept" } });
  await cache.put(`${base}/data#fragment`, original);
  assert(original.bodyUsed, "Cache.put consumes a non-null response body");
  const first = await cache.match(`${base}/data#other`);
  assert(first instanceof Response, "Cache.match returns a Response");
  equal(await first.text(), "héllo", "Cache.put preserves response bytes");
  equal((await cache.match(`${base}/data`))!.headers.get("x-example"), "kept", "Cache stores headers");
  equal(await (await cache.match(`${base}/data`))!.text(), "héllo", "Matching returns independent readable response bodies");
  const keys = await cache.keys();
  equal(keys[0].url, `${base}/data`, "Stored request fragments are removed");
  let immutable = false; try { (await cache.match(`${base}/data`))!.headers.set("x-test", "bad"); } catch (error) { immutable = error instanceof TypeError; }
  assert(immutable, "Cached response headers are immutable");
  const locked = new Response("locked"); locked.body!.getReader();
  await rejects(cache.put(`${base}/locked`, locked), "TypeError");
  await rejects(cache.put(new Request(`${base}/post`, { method: "POST" }), new Response("x")), "TypeError");
  await rejects(cache.put("file:///tmp/test", new Response("x")), "TypeError");
  await rejects(cache.put(`${base}/partial`, new Response("x", { status: 206 })), "TypeError");
  await rejects(cache.put(`${base}/vary-wild`, new Response("x", { headers: { Vary: "accept-language, *" } })), "TypeError");
  const en = new Request(`${base}/vary`, { headers: { "Accept-Language": "en" } });
  const fr = new Request(`${base}/vary`, { headers: { "Accept-Language": "fr" } });
  await cache.put(en, new Response("english", { headers: { Vary: "Accept-Language" } }));
  await cache.put(fr, new Response("french", { headers: { Vary: "Accept-Language" } }));
  equal(await (await cache.match(en))!.text(), "english", "Vary preserves English variant");
  equal(await (await cache.match(fr))!.text(), "french", "Vary preserves French variant");
  equal(await cache.match(`${base}/vary`), undefined, "Vary rejects a mismatching request");
  assert(await cache.match(`${base}/vary`, { ignoreVary: true }), "ignoreVary bypasses Vary matching");
  await cache.put(`${base}/query?x=1`, new Response("query"));
  equal(await (await cache.match(`${base}/query?x=2`, { ignoreSearch: true }))!.text(), "query", "ignoreSearch removes query matching");
  equal(await cache.match(new Request(`${base}/data`, { method: "HEAD" })), undefined, "HEAD does not match by default");
  const usedRequest = new Request(base + "/used", { method: "POST", body: "consumed" });
  await usedRequest.text();
  equal(await cache.match(usedRequest), undefined, "Cache queries accept Request objects with consumed bodies");
  assert(await cache.match(new Request(`${base}/data`, { method: "HEAD" }), { ignoreMethod: true }), "ignoreMethod enables HEAD matching");
  await cache.add(`${base}/ok`);
  equal(await (await cache.match(`${base}/ok`))!.text(), "network /ok", "Cache.add actually fetches and stores body bytes");
  await cache.addAll(new Set([`${base}/one`, `${base}/two`]) as any);
  equal(await (await cache.match(`${base}/two`))!.text(), "network /two", "addAll accepts request iterables");
  const NativeRequest = Request, NativeResponse = Response;
  const protectedRequest = new NativeRequest(base + "/protected");
  const protectedResponse = new NativeResponse("native snapshot");
  Object.defineProperty(protectedRequest, "url", { get() { throw new Error("Public Request getter was invoked"); } });
  Object.defineProperty(protectedResponse, "status", { get() { throw new Error("Public Response getter was invoked"); } });
  Object.defineProperty(protectedResponse, "headers", { get() { throw new Error("Public headers getter was invoked"); } });
  protectedResponse.arrayBuffer = () => { throw new Error("Public body method was invoked"); };
  (globalThis as any).Request = function() { throw new Error("Global Request was invoked"); };
  (globalThis as any).Response = function() { throw new Error("Global Response was invoked"); };
  try {
    await cache.put(protectedRequest, protectedResponse);
    equal(await (await cache.match(base + "/protected"))!.text(), "native snapshot", "Cache uses captured constructors and private metadata/body operations");
  } finally { (globalThis as any).Request = NativeRequest; (globalThis as any).Response = NativeResponse; }
  const then = Promise.prototype.then;
  const unmodifiedResponse = new NativeResponse("intrinsic promise");
  try {
    Promise.prototype.then = () => { throw new Error("Public promise then was invoked"); };
    await cache.put(base + "/promise", unmodifiedResponse);
  } finally { Promise.prototype.then = then; }
  equal(await (await cache.match(base + "/promise"))!.text(), "intrinsic promise", "Cache reactions ignore public promise then");
  const before = (await cache.keys()).length;
  await rejects(cache.addAll([`${base}/atomic`, `${base}/missing`]), "TypeError");
  equal((await cache.keys()).length, before, "Failed addAll commits no partial entries");
  equal(await cache.match(`${base}/atomic`), undefined, "Failed batch leaves successful fetch uncached");
  await rejects(cache.addAll([`${base}/duplicate`, `${base}/duplicate`]), "InvalidStateError");
  equal(await cache.match(`${base}/duplicate`), undefined, "Duplicate batch commits no entries");
  await caches.delete(name);
  await cache.put(`${base}/detached`, new Response("still alive"));
  equal(await (await cache.match(`${base}/detached`))!.text(), "still alive", "Deleted cache handles keep their data");
  equal(await caches.has(name), false, "Writing detached handles does not recreate cache names");
  equal(await caches.match(`${base}/detached`), undefined, "CacheStorage.match skips detached caches");
  const reopened = await caches.open(name);
  equal((await reopened.keys()).length, 0, "Reopening a deleted name creates an empty cache");
  console.log("Native Cache and CacheStorage checks passed");
} finally {
  worker.terminate();
  for (const name of names) await caches.delete(name);
}
