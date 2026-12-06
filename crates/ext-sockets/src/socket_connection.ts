// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { disposable, errors, exactBytes, ioError } from "andromeda-internal:io";

type Addr =
  | { transport: "tcp"; hostname: string; port: number }
  | { transport: "unix"; path: string };

/** "127.0.0.1:22" or "[::1]:22" → a NetAddr. */
function parseNetAddr(text: string): Addr {
  const colon = text.lastIndexOf(":");
  const host = text.slice(0, colon);
  return {
    transport: "tcp",
    hostname: host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host,
    port: Number(text.slice(colon + 1)),
  };
}

function checkPort(port: unknown): number {
  if (!Number.isInteger(port) || (port as number) < 0 || (port as number) > 65535) {
    throw new TypeError(`Invalid port: ${String(port)}`);
  }
  return port as number;
}

interface SocketJson {
  rid: number;
  localAddr: string;
  remoteAddr: string;
  alpn: string | null;
}

async function socketOp<T>(op: string, ...args: unknown[]): Promise<T> {
  try {
    return await __andromeda__[op](...args);
  } catch (error) {
    throw ioError(error);
  }
}

const kConn = Symbol("Conn");
const kRid = Symbol("rid");
const kDetach = Symbol("detach");

/**
 * A connection: TCP or Unix-domain, optionally TLS.
 */
class Conn {
  #rid: number;
  #closed = false;
  #alpn: string | null;
  #tls: boolean;
  #readable: ReadableStream<Uint8Array> | null = null;
  #writable: WritableStream<Uint8Array> | null = null;
  /** This end's address. */
  readonly localAddr: Addr;
  /** The peer's address. */
  readonly remoteAddr: Addr;

  constructor(token: symbol, info: SocketJson, transport: "tcp" | "unix", tls: boolean, path?: string) {
    if (token !== kConn) {
      throw new TypeError("Conn cannot be constructed; use connectConnection or listen");
    }
    this.#rid = info.rid;
    this.#alpn = info.alpn;
    this.#tls = tls;
    if (transport === "unix") {
      this.localAddr = { transport: "unix", path: info.localAddr };
      this.remoteAddr = { transport: "unix", path: info.remoteAddr || path || "" };
    } else {
      this.localAddr = parseNetAddr(info.localAddr);
      this.remoteAddr = parseNetAddr(info.remoteAddr);
    }
  }

  get [kRid](): number {
    return this.#rid;
  }

  /** Hands the connection over (startTls): this object stops using it. */
  [kDetach](): void {
    this.#closed = true;
  }

  /**
   * Reads up to `p.length` bytes into `p`. Resolves with how many were read,
   * or null once the peer has finished sending (or the connection was closed).
   */
  async read(p: Uint8Array): Promise<number | null> {
    if (this.#closed) return null;
    if (p.length === 0) return 0;
    let chunk: Uint8Array;
    try {
      chunk = await __andromeda__.socket_read(this.#rid, p.length);
    } catch (error) {
      if (this.#closed) return null;
      throw ioError(error);
    }
    if (chunk.length === 0) return null;
    p.set(chunk);
    return chunk.length;
  }

  /** Writes all of `p`, resolving with its length once it's sent. */
  async write(p: Uint8Array): Promise<number> {
    if (this.#closed) throw new errors.BadResource("The connection is closed");
    if (p.length === 0) return 0;
    return Number(await socketOp("socket_write", this.#rid, exactBytes(p)));
  }

  /** Stops sending (half-close); the peer sees end of stream, and reading still works. */
  async closeWrite(): Promise<void> {
    await socketOp("socket_close_write", this.#rid);
  }

  /** Closes the connection. Safe to call more than once. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    __andromeda__.socket_close(this.#rid);
  }

  /**
   * Turns Nagle's algorithm off (true, the default) or on. Plain TCP only;
   * TLS and Unix connections ignore it.
   */
  setNoDelay(noDelay = true): void {
    __andromeda__.socket_set_nodelay(this.#rid, noDelay);
  }

  /** TLS connections: the result of the handshake (already complete when connected). */
  handshake(): Promise<{ alpnProtocol: string | null }> {
    if (!this.#tls) return Promise.reject(new TypeError("Not a TLS connection"));
    return Promise.resolve({ alpnProtocol: this.#alpn });
  }

  /** The bytes the peer sends. Closes when the peer stops sending; cancelling closes the connection. */
  get readable(): ReadableStream<Uint8Array> {
    this.#readable ??= new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        const buffer = new Uint8Array(65536);
        const n = await this.read(buffer);
        if (n === null) controller.close();
        else controller.enqueue(buffer.subarray(0, n));
      },
      cancel: () => this.close(),
    });
    return this.#readable;
  }

  /**
   * Chunks written here go to the peer. Closing or aborting it closes the
   * connection (use `closeWrite()` to half-close).
   */
  get writable(): WritableStream<Uint8Array> {
    this.#writable ??= new WritableStream<Uint8Array>({
      write: async (chunk) => {
        await this.write(chunk);
      },
      close: () => this.close(),
      abort: () => this.close(),
    });
    return this.#writable;
  }
}
disposable(Conn);

/** A listening socket. Iterate it to accept connections until it's closed. */
class Listener {
  #rid: number;
  #closed = false;
  #transport: "tcp" | "unix";
  /** The address it's listening on (with the real port when 0 was asked for). */
  readonly addr: Addr;

  constructor(token: symbol, rid: number, addr: string, transport: "tcp" | "unix") {
    if (token !== kConn) {
      throw new TypeError("Listener cannot be constructed; use listen");
    }
    this.#rid = rid;
    this.#transport = transport;
    this.addr = transport === "unix" ? { transport: "unix", path: addr } : parseNetAddr(addr);
  }

  /** Waits for the next connection. Rejects with BadResource once the listener is closed. */
  async accept(): Promise<Conn> {
    if (this.#closed) throw new errors.BadResource("Listener has been closed");
    const info: SocketJson = JSON.parse(await socketOp("socket_accept", this.#rid));
    const path = this.#transport === "unix" ? (this.addr as { path: string }).path : undefined;
    return new Conn(kConn, info, this.#transport, false, path);
  }

  /** Stops listening; a pending accept rejects and iteration ends. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    __andromeda__.socket_listener_close(this.#rid);
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Conn> {
    while (!this.#closed) {
      try {
        yield await this.accept();
      } catch (error) {
        if (this.#closed) return;
        throw error;
      }
    }
  }
}
disposable(Listener);

/** TLS settings shared by `connectTls` and `startTls`. */
interface TlsSettings {
  /** Extra trusted CA certificates (PEM), on top of the bundled Mozilla roots. */
  caCerts?: string[];
  /** ALPN protocols to offer, e.g. ["h2", "http/1.1"]. */
  alpnProtocols?: string[];
  /**
   * Name to verify the certificate against and send as SNI, when it differs
   * from `hostname`.
   */
  serverName?: string;
}

function tlsJson(settings: TlsSettings): string {
  return JSON.stringify({
    serverName: settings.serverName,
    alpn: settings.alpnProtocols ?? [],
    caCerts: settings.caCerts ?? [],
  });
}

const connections = {
  /**
   * Opens a TCP or Unix-domain connection.
   *
   * @example
   * ```ts
   * const conn = await connectConnection({ hostname: "example.com", port: 80 });
   * const unix = await connectConnection({ transport: "unix", path: "/tmp/app.sock" });
   * ```
   */
  async connect(
    options:
      | { hostname?: string; port: number; transport?: "tcp" }
      | { transport: "unix"; path: string },
  ): Promise<Conn> {
    if (options.transport === "unix") {
      const { path } = options as { path: string };
      const info: SocketJson = JSON.parse(
        await socketOp("socket_connect", JSON.stringify({ transport: "unix", path })),
      );
      return new Conn(kConn, info, "unix", false, path);
    }
    if (options.transport !== undefined && options.transport !== "tcp") {
      throw new TypeError(`Unsupported transport: ${options.transport}`);
    }
    const { hostname = "127.0.0.1", port } = options as { hostname?: string; port: number };
    const info: SocketJson = JSON.parse(
      await socketOp("socket_connect", JSON.stringify({ transport: "tcp", hostname, port: checkPort(port) })),
    );
    return new Conn(kConn, info, "tcp", false);
  },

  /**
   * Opens a TLS connection. The certificate is checked
   * against the bundled Mozilla roots plus any `caCerts`.
   *
   * @example
   * ```ts
   * const conn = await connectTls({ hostname: "example.com", port: 443 });
   * ```
   */
  async connectTls(
    options: { hostname?: string; port: number } & TlsSettings,
  ): Promise<Conn> {
    const { hostname = "127.0.0.1", port } = options;
    const info: SocketJson = JSON.parse(
      await socketOp(
        "socket_connect",
        JSON.stringify({
          transport: "tcp",
          hostname,
          port: checkPort(port),
          tls: true,
          ...JSON.parse(tlsJson(options)),
        }),
      ),
    );
    return new Conn(kConn, info, "tcp", true);
  },

  /**
   * Upgrades an open TCP connection to TLS (STARTTLS).
   * The original connection object stops working; use the one returned.
   *
   * @example
   * ```ts
   * const plain = await connectConnection({ hostname: "mail.example.com", port: 587 });
   * // ... EHLO / STARTTLS ...
   * const tls = await startTls(plain, { hostname: "mail.example.com" });
   * ```
   */
  async startTls(conn: Conn, options: { hostname?: string } & TlsSettings = {}): Promise<Conn> {
    const rid = conn[kRid];
    conn[kDetach]();
    const info: SocketJson = JSON.parse(
      await socketOp("socket_start_tls", rid, options.hostname ?? "127.0.0.1", tlsJson(options)),
    );
    return new Conn(kConn, info, "tcp", true);
  },

  /**
   * Listens for TCP or Unix-domain connections. Port 0
   * picks a free port (see `addr`).
   *
   * @example
   * ```ts
   * const listener = listen({ port: 8080 });
   * for await (const conn of listener) {
   *   conn.readable.pipeTo(conn.writable); // echo
   * }
   * ```
   */
  listen(
    options:
      | { hostname?: string; port: number; transport?: "tcp"; reusePort?: boolean }
      | { transport: "unix"; path: string },
  ): Listener {
    let request: Record<string, unknown>;
    let transport: "tcp" | "unix";
    if (options.transport === "unix") {
      transport = "unix";
      request = { transport, path: (options as { path: string }).path };
    } else {
      if (options.transport !== undefined && options.transport !== "tcp") {
        throw new TypeError(`Unsupported transport: ${options.transport}`);
      }
      const tcp = options as { hostname?: string; port: number; reusePort?: boolean };
      transport = "tcp";
      request = {
        transport,
        hostname: tcp.hostname ?? "0.0.0.0",
        port: checkPort(tcp.port),
        reusePort: tcp.reusePort === true,
      };
    }
    const result = JSON.parse(__andromeda__.socket_listen(JSON.stringify(request)));
    if (result.error) throw ioError(result.error);
    return new Listener(kConn, result.rid, result.addr, transport);
  },
};

export const {
  connect: connectConnection,
  connectTls,
  startTls,
  listen,
} = connections;

export { Conn, Listener };
export type { Addr, TlsSettings };
