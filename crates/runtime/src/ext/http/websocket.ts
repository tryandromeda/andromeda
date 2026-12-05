// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// deno-lint-ignore-file no-explicit-any

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const WS_UPGRADE_SYMBOL = Symbol.for("andromeda.ws.upgrade");
const WS_INTERNAL_TOKEN = Symbol("andromeda.ws.internal");

const OP_CONT = 0x0;
const OP_TEXT = 0x1;
const OP_BINARY = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

const wsEncoder = new TextEncoder();
const wsDecoder = new TextDecoder();

// Synchronous SHA-1 so upgradeWebSocket stays synchronous like Deno.upgradeWebSocket.
function sha1Bytes(input: Uint8Array): Uint8Array {
  const len = input.length;
  const bitLen = len * 8;
  const paddedLen = (((len + 9 + 63) >> 6) << 6);
  const buf = new Uint8Array(paddedLen);
  buf.set(input, 0);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i++) {
      const n = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = ((n << 1) | (n >>> 31)) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i++) {
      let f = 0;
      let k = 0;
      if (i < 20) {
        f = (b & c) | ((~b) & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = ((((a << 5) | (a >>> 27)) >>> 0) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = ((b << 30) | (b >>> 2)) >>> 0;
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function computeWebSocketAccept(key: string): string {
  return bytesToBase64(sha1Bytes(wsEncoder.encode(key + WS_GUID)));
}

function randomBase64Key(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytesToBase64(bytes);
}

function concatUint8(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function encodeWsFrame(opcode: number, payload: Uint8Array, masked: boolean): Uint8Array {
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len <= 0xffff) headerLen += 2;
  else if (len > 0xffff) headerLen += 8;
  if (masked) headerLen += 4;

  const out = new Uint8Array(headerLen + len);
  out[0] = 0x80 | (opcode & 0x0f);
  const maskBit = masked ? 0x80 : 0x00;

  let offset = 2;
  if (len < 126) {
    out[1] = maskBit | len;
  } else if (len <= 0xffff) {
    out[1] = maskBit | 126;
    out[2] = (len >> 8) & 0xff;
    out[3] = len & 0xff;
    offset = 4;
  } else {
    out[1] = maskBit | 127;
    const view = new DataView(out.buffer, out.byteOffset + 2, 8);
    view.setUint32(0, Math.floor(len / 0x100000000), false);
    view.setUint32(4, len >>> 0, false);
    offset = 10;
  }

  if (masked) {
    const mask = new Uint8Array(4);
    crypto.getRandomValues(mask);
    out.set(mask, offset);
    offset += 4;
    for (let i = 0; i < len; i++) {
      out[offset + i] = payload[i] ^ mask[i & 3];
    }
  } else if (len > 0) {
    out.set(payload, offset);
  }

  return out;
}

interface ParsedWsFrame {
  fin: boolean;
  opcode: number;
  masked: boolean;
  payload: Uint8Array;
  consumed: number;
}

function tryDecodeWsFrame(buf: Uint8Array): ParsedWsFrame | null {
  if (buf.length < 2) return null;
  const b0 = buf[0];
  const b1 = buf[1];
  const fin = (b0 & 0x80) !== 0;
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let payloadLen = b1 & 0x7f;
  let offset = 2;

  if (payloadLen === 126) {
    if (buf.length < 4) return null;
    payloadLen = (buf[2] << 8) | buf[3];
    offset = 4;
  } else if (payloadLen === 127) {
    if (buf.length < 10) return null;
    const view = new DataView(buf.buffer, buf.byteOffset + 2, 8);
    const high = view.getUint32(0, false);
    const low = view.getUint32(4, false);
    payloadLen = high * 0x100000000 + low;
    offset = 10;
  }

  const maskOffset = offset;
  if (masked) offset += 4;
  const total = offset + payloadLen;
  if (buf.length < total) return null;

  const payload = new Uint8Array(payloadLen);
  if (masked) {
    const m0 = buf[maskOffset];
    const m1 = buf[maskOffset + 1];
    const m2 = buf[maskOffset + 2];
    const m3 = buf[maskOffset + 3];
    for (let i = 0; i < payloadLen; i++) {
      const m = i & 3;
      const maskByte = m === 0 ? m0 : m === 1 ? m1 : m === 2 ? m2 : m3;
      payload[i] = buf[offset + i] ^ maskByte;
    }
  } else if (payloadLen > 0) {
    payload.set(buf.subarray(offset, total));
  }

  return { fin, opcode, masked, payload, consumed: total };
}

interface WsTransport {
  read(): Promise<Uint8Array | null>;
  write(data: Uint8Array): Promise<void>;
  close(): void;
}

function connToWsTransport(conn: Andromeda.Conn): WsTransport {
  return {
    async read(): Promise<Uint8Array | null> {
      const buf = new Uint8Array(32768);
      const n = await conn.read(buf);
      if (n === null) return null;
      return buf.slice(0, n);
    },
    async write(data: Uint8Array): Promise<void> {
      await conn.write(data);
    },
    close(): void {
      try {
        conn.close();
      } catch {
        // Ignore already closed socket.
      }
    },
  };
}

class WebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  #url = "";
  #readyState = 0;
  #protocol = "";
  #extensions = "";
  #binaryType: "blob" | "arraybuffer" = "blob";
  #bufferedAmount = 0;
  #isServer = false;
  #transport: WsTransport | null = null;
  #writeQueue: Promise<void> = Promise.resolve();
  #closeSent = false;
  #closedDispatched = false;
  #idleTimeoutSec = 0;
  #idleTimer: number | null = null;
  #lastActivity = Date.now();

  #onopen: ((ev: Event) => void) | null = null;
  #onmessage: ((ev: MessageEvent) => void) | null = null;
  #onerror: ((ev: Event) => void) | null = null;
  #onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string | URL | symbol, protocols?: string | string[] | any) {
    super();

    if (url === WS_INTERNAL_TOKEN) {
      this.#isServer = true;
      this.#url = protocols?.url ?? "";
      this.#protocol = protocols?.protocol ?? "";
      this.#idleTimeoutSec = protocols?.idleTimeout ?? 0;
      this.#readyState = WebSocket.CONNECTING;
      return;
    }

    const parsed = url instanceof URL ? url : new URL(String(url));
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      throw new SyntaxError(
        `The URL's scheme must be either 'ws' or 'wss'. '${parsed.protocol}' is not allowed.`,
      );
    }
    this.#url = parsed.href;

    let protoList: string[] = [];
    if (typeof protocols === "string") {
      protoList = [protocols];
    } else if (Array.isArray(protocols)) {
      protoList = protocols.map((p) => String(p));
    }

    this.#connectClient(parsed, protoList);
  }

  get url(): string {
    return this.#url;
  }

  get readyState(): number {
    return this.#readyState;
  }

  get protocol(): string {
    return this.#protocol;
  }

  get extensions(): string {
    return this.#extensions;
  }

  get bufferedAmount(): number {
    return this.#bufferedAmount;
  }

  get binaryType(): "blob" | "arraybuffer" {
    return this.#binaryType;
  }

  set binaryType(value: "blob" | "arraybuffer") {
    if (value === "blob" || value === "arraybuffer") {
      this.#binaryType = value;
    }
  }

  get onopen(): ((ev: Event) => void) | null {
    return this.#onopen;
  }
  set onopen(fn: ((ev: Event) => void) | null) {
    if (this.#onopen) this.removeEventListener("open", this.#onopen as any);
    this.#onopen = typeof fn === "function" ? fn : null;
    if (this.#onopen) this.addEventListener("open", this.#onopen as any);
  }

  get onmessage(): ((ev: MessageEvent) => void) | null {
    return this.#onmessage;
  }
  set onmessage(fn: ((ev: MessageEvent) => void) | null) {
    if (this.#onmessage) this.removeEventListener("message", this.#onmessage as any);
    this.#onmessage = typeof fn === "function" ? fn : null;
    if (this.#onmessage) this.addEventListener("message", this.#onmessage as any);
  }

  get onerror(): ((ev: Event) => void) | null {
    return this.#onerror;
  }
  set onerror(fn: ((ev: Event) => void) | null) {
    if (this.#onerror) this.removeEventListener("error", this.#onerror as any);
    this.#onerror = typeof fn === "function" ? fn : null;
    if (this.#onerror) this.addEventListener("error", this.#onerror as any);
  }

  get onclose(): ((ev: CloseEvent) => void) | null {
    return this.#onclose;
  }
  set onclose(fn: ((ev: CloseEvent) => void) | null) {
    if (this.#onclose) this.removeEventListener("close", this.#onclose as any);
    this.#onclose = typeof fn === "function" ? fn : null;
    if (this.#onclose) this.addEventListener("close", this.#onclose as any);
  }

  send(data: string | ArrayBufferLike | ArrayBufferView | Blob): void {
    if (this.#readyState === WebSocket.CONNECTING) {
      throw new DOMException("WebSocket is still in CONNECTING state.", "InvalidStateError");
    }
    if (this.#readyState !== WebSocket.OPEN) {
      return;
    }

    if (typeof data === "string") {
      const bytes = wsEncoder.encode(data);
      this.#enqueueFrame(OP_TEXT, bytes);
      return;
    }

    if (data instanceof Blob) {
      this.#bufferedAmount += data.size;
      data.arrayBuffer().then((buf) => {
        this.#bufferedAmount = Math.max(0, this.#bufferedAmount - data.size);
        if (this.#readyState === WebSocket.OPEN) {
          this.#enqueueFrame(OP_BINARY, new Uint8Array(buf));
        }
      });
      return;
    }

    let bytes: Uint8Array;
    if (data instanceof Uint8Array) {
      bytes = data;
    } else if (ArrayBuffer.isView(data)) {
      bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    } else if (data instanceof ArrayBuffer) {
      bytes = new Uint8Array(data);
    } else {
      bytes = wsEncoder.encode(String(data));
    }
    this.#enqueueFrame(OP_BINARY, bytes);
  }

  close(code?: number, reason?: string): void {
    if (this.#readyState === WebSocket.CLOSING || this.#readyState === WebSocket.CLOSED) {
      return;
    }

    let statusCode = code;
    if (statusCode !== undefined) {
      if (
        !Number.isInteger(statusCode) ||
        (statusCode !== 1000 && (statusCode < 3000 || statusCode > 4999))
      ) {
        throw new DOMException(
          `The close code must be either 1000, or between 3000 and 4999. ${statusCode} is neither.`,
          "InvalidAccessError",
        );
      }
    }

    const reasonBytes = reason ? wsEncoder.encode(reason) : new Uint8Array(0);
    if (reasonBytes.length > 123) {
      throw new DOMException("Close reason must not exceed 123 bytes.", "SyntaxError");
    }

    const wasConnecting = this.#readyState === WebSocket.CONNECTING;
    this.#readyState = WebSocket.CLOSING;

    if (wasConnecting || !this.#transport) {
      this.#finalizeClose(statusCode ?? 1005, reason ?? "", false);
      return;
    }

    this.#sendCloseFrame(statusCode, reasonBytes);
  }

  /** Internal attachment called by Andromeda.serve after sending HTTP 101. */
  __attachServerTransport(transport: WsTransport, initialBytes: Uint8Array | null): void {
    if (this.#readyState !== WebSocket.CONNECTING) {
      transport.close();
      return;
    }
    this.#transport = transport;
    this.#readyState = WebSocket.OPEN;
    this.#startIdleMonitor();

    // Defer open event so synchronous listeners attached right after upgradeWebSocket receive it.
    queueMicrotask(() => {
      if (this.#readyState === WebSocket.OPEN) {
        this.dispatchEvent(new Event("open"));
      }
      this.#readLoop(initialBytes ?? new Uint8Array(0));
    });
  }

  #startIdleMonitor(): void {
    if (this.#idleTimeoutSec <= 0) return;
    this.#lastActivity = Date.now();
    const intervalMs = Math.max(1000, Math.floor((this.#idleTimeoutSec * 1000) / 2));
    this.#idleTimer = setInterval(() => {
      if (this.#readyState !== WebSocket.OPEN) {
        this.#stopIdleMonitor();
        return;
      }
      const elapsed = Date.now() - this.#lastActivity;
      if (elapsed >= this.#idleTimeoutSec * 1000) {
        this.#finalizeClose(1001, "Idle timeout", false);
      } else {
        this.#enqueueFrame(OP_PING, new Uint8Array(0));
      }
    }, intervalMs) as unknown as number;
  }

  #stopIdleMonitor(): void {
    if (this.#idleTimer !== null) {
      clearInterval(this.#idleTimer);
      this.#idleTimer = null;
    }
  }

  #enqueueFrame(opcode: number, payload: Uint8Array): void {
    if (!this.#transport) return;
    const frame = encodeWsFrame(opcode, payload, !this.#isServer);
    const transport = this.#transport;
    this.#bufferedAmount += frame.length;
    const task = this.#writeQueue.then(async () => {
      try {
        await transport.write(frame);
      } catch (err) {
        this.#emitError((err as Error).message || "WebSocket write failed");
        this.#finalizeClose(1006, "", false);
      } finally {
        this.#bufferedAmount = Math.max(0, this.#bufferedAmount - frame.length);
      }
    });
    this.#writeQueue = task.catch(() => {});
  }

  #sendCloseFrame(code?: number, reasonBytes?: Uint8Array): void {
    if (this.#closeSent || !this.#transport) return;
    this.#closeSent = true;
    let payload: Uint8Array;
    if (code !== undefined) {
      const reason = reasonBytes ?? new Uint8Array(0);
      payload = new Uint8Array(2 + reason.length);
      payload[0] = (code >> 8) & 0xff;
      payload[1] = code & 0xff;
      payload.set(reason, 2);
    } else {
      payload = new Uint8Array(0);
    }
    this.#enqueueFrame(OP_CLOSE, payload);
  }

  #emitError(message: string): void {
    try {
      this.dispatchEvent(new ErrorEvent("error", { message }));
    } catch {
      this.dispatchEvent(new Event("error"));
    }
  }

  #finalizeClose(code: number, reason: string, wasClean: boolean): void {
    if (this.#closedDispatched) return;
    this.#closedDispatched = true;
    this.#readyState = WebSocket.CLOSED;
    this.#stopIdleMonitor();
    const transport = this.#transport;
    this.#transport = null;
    if (transport) {
      this.#writeQueue.finally(() => transport.close());
    }
    this.dispatchEvent(new CloseEvent("close", { code, reason, wasClean }));
  }

  async #connectClient(url: URL, protocols: string[]): Promise<void> {
    const isTls = url.protocol === "wss:";
    const port = url.port ? Number(url.port) : (isTls ? 443 : 80);
    const path = `${url.pathname || "/"}${url.search || ""}`;
    const hostHeader = url.port ? `${url.hostname}:${url.port}` : url.hostname;

    let conn: Andromeda.Conn;
    try {
      conn = isTls ?
        await Andromeda.connectTls({ hostname: url.hostname, port }) :
        await Andromeda.connect({ hostname: url.hostname, port });
      if (!isTls) {
        try {
          conn.setNoDelay(true);
        } catch {
          // Best effort.
        }
      }
    } catch (err) {
      this.#emitError((err as Error).message || "WebSocket connection failed");
      this.#finalizeClose(1006, "", false);
      return;
    }

    if (this.#readyState !== WebSocket.CONNECTING) {
      conn.close();
      return;
    }

    const key = randomBase64Key();
    const expectedAccept = computeWebSocketAccept(key);
    const reqLines = [
      `GET ${path} HTTP/1.1`,
      `Host: ${hostHeader}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Key: ${key}`,
      "Sec-WebSocket-Version: 13",
    ];
    if (protocols.length > 0) {
      reqLines.push(`Sec-WebSocket-Protocol: ${protocols.join(", ")}`);
    }
    const handshakeBytes = wsEncoder.encode(reqLines.join("\r\n") + "\r\n\r\n");

    try {
      await conn.write(handshakeBytes);
    } catch (err) {
      conn.close();
      this.#emitError((err as Error).message || "WebSocket handshake write failed");
      this.#finalizeClose(1006, "", false);
      return;
    }

    let buf = new Uint8Array(0);
    let headEnd = -1;
    const scratch = new Uint8Array(8192);

    try {
      while (headEnd === -1) {
        const n = await conn.read(scratch);
        if (n === null) {
          throw new Error("Connection closed during WebSocket handshake");
        }
        buf = concatUint8(buf, scratch.subarray(0, n));
        for (let i = 0; i <= buf.length - 4; i++) {
          if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) {
            headEnd = i;
            break;
          }
        }
        if (buf.length > 65536 && headEnd === -1) {
          throw new Error("WebSocket handshake response headers too large");
        }
      }
    } catch (err) {
      conn.close();
      this.#emitError((err as Error).message || "WebSocket handshake read failed");
      this.#finalizeClose(1006, "", false);
      return;
    }

    const headText = wsDecoder.decode(buf.subarray(0, headEnd));
    const leftover = buf.slice(headEnd + 4);
    const lines = headText.split("\r\n");
    const statusParts = (lines[0] || "").split(" ");
    const statusCode = Number(statusParts[1]);

    const resHeaders = new Map<string, string>();
    for (let i = 1; i < lines.length; i++) {
      const idx = lines[i].indexOf(":");
      if (idx > 0) {
        resHeaders.set(lines[i].slice(0, idx).trim().toLowerCase(), lines[i].slice(idx + 1).trim());
      }
    }

    const accept = resHeaders.get("sec-websocket-accept");
    if (statusCode !== 101 || accept !== expectedAccept) {
      conn.close();
      this.#emitError(`WebSocket handshake rejected (HTTP ${statusCode || "invalid"})`);
      this.#finalizeClose(1006, "", false);
      return;
    }

    const negotiatedProto = resHeaders.get("sec-websocket-protocol") ?? "";
    if (negotiatedProto) {
      if (protocols.length > 0 && !protocols.includes(negotiatedProto)) {
        conn.close();
        this.#emitError(`Server selected unexpected subprotocol '${negotiatedProto}'`);
        this.#finalizeClose(1006, "", false);
        return;
      }
      this.#protocol = negotiatedProto;
    }

    if (this.#readyState !== WebSocket.CONNECTING) {
      conn.close();
      return;
    }

    this.#transport = connToWsTransport(conn);
    this.#readyState = WebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
    this.#readLoop(leftover);
  }

  async #readLoop(initialBytes: Uint8Array): Promise<void> {
    let buf = initialBytes;
    let fragOpcode: number | null = null;
    let fragChunks: Uint8Array[] = [];

    const processBuffer = (): boolean => {
      while (true) {
        const frame = tryDecodeWsFrame(buf);
        if (!frame) return true;
        buf = buf.slice(frame.consumed);
        this.#lastActivity = Date.now();

        if (this.#isServer && !frame.masked) {
          this.#sendCloseFrame(1002, wsEncoder.encode("Client frames must be masked"));
          this.#finalizeClose(1002, "Client frames must be masked", false);
          return false;
        }
        if (!this.#isServer && frame.masked) {
          this.#sendCloseFrame(1002, wsEncoder.encode("Server frames must not be masked"));
          this.#finalizeClose(1002, "Server frames must not be masked", false);
          return false;
        }

        if (frame.opcode === OP_PING) {
          this.#enqueueFrame(OP_PONG, frame.payload);
          continue;
        }
        if (frame.opcode === OP_PONG) {
          continue;
        }
        if (frame.opcode === OP_CLOSE) {
          let code = 1005;
          let reason = "";
          if (frame.payload.length >= 2) {
            code = (frame.payload[0] << 8) | frame.payload[1];
            reason = wsDecoder.decode(frame.payload.subarray(2));
          }
          if (!this.#closeSent) {
            this.#readyState = WebSocket.CLOSING;
            this.#sendCloseFrame(code === 1005 ? 1000 : code, wsEncoder.encode(reason));
          }
          this.#finalizeClose(code, reason, true);
          return false;
        }

        if (frame.opcode === OP_TEXT || frame.opcode === OP_BINARY) {
          if (frame.fin) {
            this.#dispatchData(frame.opcode, frame.payload);
          } else {
            fragOpcode = frame.opcode;
            fragChunks = [frame.payload];
          }
          continue;
        }

        if (frame.opcode === OP_CONT && fragOpcode !== null) {
          fragChunks.push(frame.payload);
          if (frame.fin) {
            let total = 0;
            for (const c of fragChunks) total += c.length;
            const merged = new Uint8Array(total);
            let off = 0;
            for (const c of fragChunks) {
              merged.set(c, off);
              off += c.length;
            }
            const op = fragOpcode;
            fragOpcode = null;
            fragChunks = [];
            this.#dispatchData(op, merged);
          }
        }
      }
    };

    if (buf.length > 0 && !processBuffer()) return;

    try {
      while (this.#transport && this.#readyState !== WebSocket.CLOSED) {
        const chunk = await this.#transport.read();
        if (chunk === null) {
          this.#finalizeClose(1006, "", false);
          return;
        }
        buf = concatUint8(buf, chunk);
        if (!processBuffer()) return;
      }
    } catch (err) {
      if (!this.#closedDispatched) {
        this.#emitError((err as Error).message || "WebSocket read error");
        this.#finalizeClose(1006, "", false);
      }
    }
  }

  #dispatchData(opcode: number, payload: Uint8Array): void {
    let data: string | ArrayBuffer | Blob;
    if (opcode === OP_TEXT) {
      data = wsDecoder.decode(payload);
    } else if (this.#binaryType === "arraybuffer") {
      data = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
    } else {
      data = new Blob([payload]);
    }
    this.dispatchEvent(new MessageEvent("message", { data, origin: this.#url }));
  }
}

interface UpgradeWebSocketOptions {
  protocol?: string;
  idleTimeout?: number;
}

function upgradeWebSocket(
  request: Request,
  options?: UpgradeWebSocketOptions,
): { socket: WebSocket; response: Response } {
  const upgrade = request.headers.get("upgrade");
  if (!upgrade || upgrade.toLowerCase() !== "websocket") {
    throw new TypeError("Invalid WebSocket upgrade request, missing 'Upgrade: websocket' header.");
  }

  const connection = request.headers.get("connection") ?? "";
  const hasUpgradeToken = connection
    .toLowerCase()
    .split(",")
    .some((part) => part.trim() === "upgrade");
  if (!hasUpgradeToken) {
    throw new TypeError("Invalid WebSocket upgrade request, missing 'Connection: Upgrade' header.");
  }

  const key = request.headers.get("sec-websocket-key")?.trim();
  if (!key) {
    throw new TypeError("Invalid WebSocket upgrade request, missing 'Sec-WebSocket-Key' header.");
  }

  let negotiatedProtocol = "";
  if (options?.protocol) {
    const requested = (request.headers.get("sec-websocket-protocol") ?? "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    if (!requested.includes(options.protocol)) {
      throw new TypeError(
        `Client did not request WebSocket protocol '${options.protocol}'.`,
      );
    }
    negotiatedProtocol = options.protocol;
  }

  const acceptKey = computeWebSocketAccept(key);
  const response = new Response(null, { status: 200 });
  const internalRes = (Response as any).getResponse(response);
  internalRes.status = 101;
  internalRes.statusText = "Switching Protocols";
  response.headers.set("Upgrade", "websocket");
  response.headers.set("Connection", "Upgrade");
  response.headers.set("Sec-WebSocket-Accept", acceptKey);
  if (negotiatedProtocol) {
    response.headers.set("Sec-WebSocket-Protocol", negotiatedProtocol);
  }

  const socket = new WebSocket(WS_INTERNAL_TOKEN, {
    url: request.url,
    protocol: negotiatedProtocol,
    idleTimeout: options?.idleTimeout ?? 0,
  });

  (response as any)[WS_UPGRADE_SYMBOL] = socket;

  return { socket, response };
}

(globalThis as any).WebSocket = WebSocket;
(globalThis as any).__andromeda_upgrade_websocket = upgradeWebSocket;
(globalThis as any).__andromeda_ws_upgrade_symbol = WS_UPGRADE_SYMBOL;
