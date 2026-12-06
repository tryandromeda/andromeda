// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The WinterTC Sockets API (https://sockets-api.proposal.wintertc.org/), served as "andromeda:sockets".

import { connectConnection, connectTls, startTls } from "andromeda-internal:connection";
import type { Addr, Conn } from "andromeda-internal:connection";

export { Conn, Listener, connectConnection, connectTls, listen, startTls } from "andromeda-internal:connection";
export type { Addr, TlsSettings } from "andromeda-internal:connection";
export { errors } from "andromeda-internal:io";

export interface SocketAddress {
  hostname: string;
  port: number;
}

export type AnySocketAddress = string | SocketAddress;

export interface SocketOptions {
  secureTransport?: "off" | "on" | "starttls";
  allowHalfOpen?: boolean;
  sni?: string | null;
  alpn?: string[];
}

export interface SocketInfo {
  remoteAddress: string | null;
  localAddress: string | null;
  alpn: string | null;
}

interface NormalizedOptions {
  secureTransport: "off" | "on" | "starttls";
  allowHalfOpen: boolean;
  sni: string | null;
  alpn: string[];
}

/**
 * Raised for socket failures. A TypeError whose message starts with
 * "SocketError: ", as the spec requires.
 */
export class SocketError extends TypeError {
  constructor(message: string) {
    super(`SocketError: ${message}`);
    this.name = "SocketError";
  }
}

const kCreate = Symbol("create");

/** "host:port" or "[v6]:port" or { hostname, port } → { hostname, port }. */
function parseAddress(address: AnySocketAddress): SocketAddress {
  let hostname: string;
  let port: number;
  if (typeof address === "string") {
    const colon = address.lastIndexOf(":");
    if (colon <= 0) throw new SocketError(`invalid address "${address}", expected "host:port"`);
    hostname = address.slice(0, colon);
    port = Number(address.slice(colon + 1));
    if (hostname.startsWith("[") && hostname.endsWith("]")) hostname = hostname.slice(1, -1);
  } else if (address && typeof address === "object") {
    hostname = address.hostname;
    port = address.port;
  } else {
    throw new SocketError("address must be a string or a SocketAddress");
  }
  if (typeof hostname !== "string" || hostname === "") throw new SocketError("hostname is required");
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new SocketError(`invalid port ${port}`);
  return { hostname, port };
}

function normalizeOptions(options: SocketOptions = {}): NormalizedOptions {
  const secureTransport = options.secureTransport ?? "off";
  if (!["off", "on", "starttls"].includes(secureTransport)) {
    throw new SocketError(`invalid secureTransport "${secureTransport}"`);
  }
  const sni = options.sni ?? null;
  const alpn = options.alpn ?? [];
  if (secureTransport === "off" && (sni !== null || alpn.length > 0)) {
    throw new SocketError('sni and alpn need secureTransport "on" or "starttls"');
  }
  return { secureTransport, allowHalfOpen: options.allowHalfOpen === true, sni, alpn: [...alpn] };
}

function toSocketError(error: unknown): SocketError {
  if (error instanceof SocketError) return error;
  return new SocketError((error as { message?: string; } | null)?.message ?? String(error));
}

/** Chunks the writable accepts: bytes in any BufferSource form, or text. */
function toBytes(chunk: BufferSource | string): Uint8Array {
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (typeof chunk === "string") return new TextEncoder().encode(chunk);
  throw new TypeError("Socket writable chunks must be a BufferSource or a string");
}

/** "host:port" (or "[v6]:port") for TCP, the path for Unix sockets. */
function formatAddr(addr: Addr): string {
  if (addr.transport !== "tcp") return addr.path;
  return addr.hostname.includes(":") ? `[${addr.hostname}]:${addr.port}` : `${addr.hostname}:${addr.port}`;
}

/** A connection made by `connect()`. */
export class Socket {
  #address: SocketAddress;
  #options: NormalizedOptions;
  #conn: Promise<Conn>;
  #readable: ReadableStream<Uint8Array>;
  #writable: WritableStream<BufferSource | string>;
  #readController!: ReadableStreamDefaultController<Uint8Array>;
  #writeController!: WritableStreamDefaultController;
  #opened: Promise<SocketInfo>;
  #closed: Promise<void>;
  #resolveClosed!: () => void;
  #rejectClosed!: (reason: unknown) => void;
  #rejectOpened!: (reason: unknown) => void;
  #settled = false;
  #upgraded = false;
  #readEnded = false;
  #writeEnded = false;

  constructor(
    token: symbol,
    address: SocketAddress,
    options: NormalizedOptions,
    conn: Promise<Conn>,
  ) {
    if (token !== kCreate) throw new TypeError("Illegal constructor; use connect()");
    this.#address = address;
    this.#options = options;
    this.#conn = conn;

    let resolveOpened!: (info: SocketInfo) => void;
    this.#opened = new Promise((resolve, reject) => {
      resolveOpened = resolve;
      this.#rejectOpened = reject;
    });
    this.#closed = new Promise((resolve, reject) => {
      this.#resolveClosed = resolve;
      this.#rejectClosed = reject;
    });
    // Marked as handled: a failed connection nobody awaits isn't an unhandled rejection
    this.#opened.catch(() => {});
    this.#closed.catch(() => {});

    conn.then(
      (c) => {
        const info = (alpn: string | null): SocketInfo => ({
          remoteAddress: formatAddr(c.remoteAddr),
          localAddress: formatAddr(c.localAddr),
          alpn,
        });
        c.handshake().then(
          (h) => resolveOpened(info(h.alpnProtocol ?? null)),
          () => resolveOpened(info(null)),
        );
      },
      (error) => this.#fail(toSocketError(error)),
    );

    this.#readable = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.#readController = controller;
      },
      pull: async (controller) => {
        let c: Conn;
        try {
          c = await this.#conn;
        } catch {
          return; // #fail already errored the stream
        }
        const buffer = new Uint8Array(65536);
        let n: number | null;
        try {
          n = await c.read(buffer);
        } catch (error) {
          this.#fail(toSocketError(error));
          return;
        }
        if (this.#settled) return;
        if (n === null) {
          this.#readEnded = true;
          controller.close();
          // Without allowHalfOpen the peer's FIN closes the socket too
          if (!this.#options.allowHalfOpen || this.#writeEnded) this.#finish();
          return;
        }
        controller.enqueue(buffer.slice(0, n));
      },
      cancel: () => {
        this.#readEnded = true;
      },
    });

    this.#writable = new WritableStream<BufferSource | string>({
      start: (controller) => {
        this.#writeController = controller;
      },
      write: async (chunk) => {
        const c = await this.#conn.catch((error) => {
          throw toSocketError(error);
        });
        try {
          await c.write(toBytes(chunk));
        } catch (error) {
          throw toSocketError(error);
        }
      },
      close: async () => {
        this.#writeEnded = true;
        const c = await this.#conn.catch(() => null);
        if (c && !this.#settled) await c.closeWrite().catch(() => {});
        if (this.#readEnded) this.#finish();
      },
      abort: () => {
        this.#writeEnded = true;
      },
    });
  }

  /** Data from the peer. */
  get readable(): ReadableStream<Uint8Array> {
    return this.#readable;
  }

  /** Data to the peer. */
  get writable(): WritableStream<BufferSource | string> {
    return this.#writable;
  }

  /** Resolves with SocketInfo once connected (after the TLS handshake for TLS). */
  get opened(): Promise<SocketInfo> {
    return this.#opened;
  }

  /** Resolves once the socket is closed; rejects if it never connected. */
  get closed(): Promise<void> {
    return this.#closed;
  }

  /** True once `startTls()` has handed this connection over. */
  get upgraded(): boolean {
    return this.#upgraded;
  }

  /** Closes the socket, cancelling the readable and aborting the writable. Returns `closed`. */
  close(reason?: unknown): Promise<void> {
    if (!this.#settled) {
      this.#rejectOpened(reason ?? new SocketError("socket was closed before it opened"));
      this.#endStreams(reason);
      this.#conn.then((c) => c.close(), () => {});
      this.#settled = true;
      this.#resolveClosed();
    }
    return this.#closed;
  }

  /**
   * Upgrades a `secureTransport: "starttls"` socket to TLS. This socket is
   * closed (without closing the connection) and a new one is returned.
   */
  startTls(): Socket {
    if (this.#options.secureTransport !== "starttls") {
      throw new SocketError('startTls() needs secureTransport: "starttls"');
    }
    if (this.#upgraded || this.#settled) {
      throw new SocketError("this socket can no longer be upgraded");
    }
    this.#upgraded = true;
    this.#settled = true;
    this.#endStreams();
    this.#resolveClosed();
    const options: NormalizedOptions = { ...this.#options, secureTransport: "on" };
    const tls = this.#conn.then((c) =>
      startTls(c, {
        hostname: this.#address.hostname,
        serverName: options.sni ?? undefined,
        alpnProtocols: options.alpn,
      })
    );
    return new Socket(kCreate, this.#address, options, tls);
  }

  #endStreams(reason?: unknown): void {
    try {
      if (reason === undefined) this.#readController.close();
      else this.#readController.error(reason);
    } catch {
      // already closed or errored
    }
    try {
      this.#writeController.error(reason ?? new SocketError("socket is closed"));
    } catch {
      // already closed or errored
    }
  }

  #finish(): void {
    if (this.#settled) return;
    this.#settled = true;
    this.#conn.then((c) => c.close(), () => {});
    this.#resolveClosed();
  }

  #fail(error: SocketError): void {
    if (this.#settled) return;
    this.#settled = true;
    this.#rejectOpened(error);
    this.#rejectClosed(error);
    try {
      this.#readController.error(error);
    } catch {
      // already closed or errored
    }
    try {
      this.#writeController.error(error);
    } catch {
      // already closed or errored
    }
    this.#conn.then((c) => c.close(), () => {});
  }
}

/**
 * Opens a socket to `address` ("host:port" or { hostname, port }). Returns
 * at once; `opened` resolves when the connection (and TLS handshake) is up.
 */
export function connect(address: AnySocketAddress, options?: SocketOptions): Socket {
  const target = parseAddress(address);
  const normalized = normalizeOptions(options);
  const conn = normalized.secureTransport === "on" ?
    connectTls({
      hostname: target.hostname,
      port: target.port,
      serverName: normalized.sni ?? undefined,
      alpnProtocols: normalized.alpn,
    }) :
    connectConnection({ hostname: target.hostname, port: target.port });
  // The Socket reports a failed connection through opened/closed and the streams
  conn.catch(() => {});
  return new Socket(kCreate, target, normalized, conn);
}
