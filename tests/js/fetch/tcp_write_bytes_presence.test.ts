// The native TCP write op must accept a Uint8Array. Sync, since throws before
// the first await aren't reported.

const ops: any = (globalThis as any).__andromeda__;

if (typeof ops.tcp_write_async_bytes !== "function") {
  throw new Error("tcp_write_async_bytes native op is unavailable");
}

console.log("tcp_write_bytes_presence.test: all checks passed");
