// Tests for WHATWG WebSocket client and Deno-compatible upgradeWebSocket server upgrade.

import { exit } from "andromeda:process";
import { serve, upgradeWebSocket } from "andromeda:http";
import { sleep } from "andromeda:time";

const PORT = 18201;

if ("Andromeda" in globalThis || typeof crypto !== "undefined") {
  throw new Error("This test expects only HTTP and socket capabilities");
}
const deadline = setTimeout(() => {
  console.error("WebSocket test timed out");
  exit(1);
}, 15_000);

serve((req) => {
  const url = new URL(req.url);
  if (url.pathname === "/health") {
    return new Response("ok");
  }
  if (url.pathname === "/bad-upgrade") {
    try {
      upgradeWebSocket(req);
      return new Response("should have thrown", { status: 500 });
    } catch (err) {
      return new Response(err instanceof TypeError ? "type-error" : "other", { status: 400 });
    }
  }
  if (url.pathname === "/ws") {
    const { socket, response } = upgradeWebSocket(req, {
      protocol: "echo-v1",
    });
    socket.binaryType = "arraybuffer";
    socket.onopen = () => {
      socket.send("welcome");
    };
    socket.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        socket.send(`echo:${ev.data}`);
      } else if (ev.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(ev.data);
        const out = new Uint8Array(bytes.length);
        for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ 0x55;
        socket.send(out);
      }
    };
    return response;
  }
  return new Response("not found", { status: 404 });
}, { hostname: "127.0.0.1", port: PORT });

await sleep(150);

// 1. Non-upgrade request to upgradeWebSocket throws TypeError.
const badRes = await fetch(`http://127.0.0.1:${PORT}/bad-upgrade`);
if (badRes.status !== 400 || (await badRes.text()) !== "type-error") {
  throw new Error("Expected upgradeWebSocket to throw TypeError on plain HTTP request");
}

// 2. Normal HTTP route works alongside WebSockets.
const health = await fetch(`http://127.0.0.1:${PORT}/health`);
if (health.status !== 200 || (await health.text()) !== "ok") {
  throw new Error("Health endpoint failed");
}

// 3. Full WebSocket lifecycle (subprotocol, text, binary, clean close).
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, ["echo-v1", "other"]);
ws.binaryType = "arraybuffer";

const received: Array<string | Uint8Array> = [];
let closeInfo: { code: number; reason: string; wasClean: boolean } | null = null;

await new Promise<void>((resolve, reject) => {
  ws.onerror = () => reject(new Error("WebSocket error"));
  ws.onopen = () => {
    if (ws.protocol !== "echo-v1") {
      reject(new Error(`Expected protocol echo-v1, got '${ws.protocol}'`));
      return;
    }
    ws.send("hello world");
    // 2 KB binary frame exercising 16-bit extended payload length and client masking.
    const bin = new Uint8Array(2048);
    for (let i = 0; i < bin.length; i++) bin[i] = i & 0xff;
    ws.send(bin);
  };
  ws.onmessage = (ev) => {
    if (typeof ev.data === "string") {
      received.push(ev.data);
    } else if (ev.data instanceof ArrayBuffer) {
      received.push(new Uint8Array(ev.data));
    }
    if (received.length === 3) {
      ws.close(1000, "goodbye");
    }
  };
  ws.onclose = (ev) => {
    closeInfo = { code: ev.code, reason: ev.reason, wasClean: ev.wasClean };
    resolve();
  };
});

if (received[0] !== "welcome") {
  throw new Error(`Expected welcome, got ${String(received[0])}`);
}
if (received[1] !== "echo:hello world") {
  throw new Error(`Expected echo:hello world, got ${String(received[1])}`);
}
const binOut = received[2];
if (!(binOut instanceof Uint8Array) || binOut.length !== 2048 || binOut[0] !== 0x55 || binOut[1] !== 0x54) {
  throw new Error("Binary frame roundtrip mismatch");
}
if (!closeInfo || closeInfo.code !== 1000 || closeInfo.reason !== "goodbye" || !closeInfo.wasClean) {
  throw new Error(`Unexpected CloseEvent: ${JSON.stringify(closeInfo)}`);
}

clearTimeout(deadline);
console.log("websocket.test: all checks passed");
exit(0);
