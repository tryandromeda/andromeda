const ops: any = (globalThis as any).__andromeda__;
const listener = JSON.parse(ops.tcp_listen("127.0.0.1", "0"));
if (!listener.success) throw new Error("Could not open cache test server");
(globalThis as any).postMessage({ port: Number(listener.localAddr.split(":").pop()) });
function encode(text: string) { let result = ""; for (const byte of new TextEncoder().encode(text)) result += byte.toString(16).padStart(2, "0"); return result; }
function decode(hex: string) { const bytes = new Uint8Array(hex.length / 2); for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16); return new TextDecoder().decode(bytes); }
let hangStarted: (() => void) | undefined;
const hanging = new Promise<void>(resolve => hangStarted = resolve);
async function handle(connection: string) {
  let request = "";
  while (!request.includes("\r\n\r\n")) { const part = await ops.tcp_read_async_hex(connection, "4096"); if (!part) break; request += decode(part); }
  const path = request.split(" ")[1];
  if (path === "/hang") {
    await ops.tcp_write_async_hex(connection, encode("HTTP/1.1 200 OK\r\nContent-Length: 1000000\r\nCache-Control: no-store\r\nConnection: close\r\n\r\nx"));
    hangStarted?.();
    (globalThis as any).postMessage({ hanging: true });
    const data = await ops.tcp_read_async_hex(connection, "4096");
    (globalThis as any).postMessage({ canceled: !data });
    ops.tcp_close(connection);
    return;
  }
  if (path === "/missing-after-hang") await hanging;
  const status = path.includes("missing") ? 404 : 200;
  const body = `network ${path}`;
  await ops.tcp_write_async_hex(connection, encode(`HTTP/1.1 ${status} OK\r\nContent-Length: ${new TextEncoder().encode(body).length}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n${body}`));
  ops.tcp_close(connection);
}
while (true) {
  const accepted = JSON.parse(await ops.tcp_accept_async(String(listener.resourceId)));
  if (!accepted?.success) break;
  handle(String(accepted.resourceId)).catch(error => (globalThis as any).postMessage({ error: String(error) }));
}
