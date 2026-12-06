// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare module "andromeda:sockets" {
  export interface SocketAddress {
    hostname: string;
    port: number;
  }
  export type AnySocketAddress = string | SocketAddress;
  export interface SocketOptions {
    /** "off" (default), "on" (TLS), or "starttls" (plain until startTls()). */
    secureTransport?: "off" | "on" | "starttls";
    /** Keep the writable open after the peer's FIN. Default false. */
    allowHalfOpen?: boolean;
    sni?: string | null;
    alpn?: string[];
  }
  export interface SocketInfo {
    remoteAddress: string | null;
    localAddress: string | null;
    alpn: string | null;
  }
  export class Socket {
    private constructor();
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<BufferSource | string>;
    readonly opened: Promise<SocketInfo>;
    readonly closed: Promise<void>;
    readonly upgraded: boolean;
    close(reason?: unknown): Promise<void>;
    startTls(): Socket;
  }
  /** A TypeError whose message starts with "SocketError: ". */
  export class SocketError extends TypeError {}
  export function connect(address: AnySocketAddress, options?: SocketOptions): Socket;

  /** A network address. */
  export type Addr =
    | { transport: "tcp"; hostname: string; port: number }
    | { transport: "unix"; path: string };

  /** A TCP or Unix-domain connection, optionally TLS. */
  export class Conn {
    private constructor();
    readonly localAddr: Addr;
    readonly remoteAddr: Addr;
    /** The bytes the peer sends. Closes when the peer stops sending. */
    readonly readable: ReadableStream<Uint8Array>;
    /** Chunks written here go to the peer. Closing it closes the connection. */
    readonly writable: WritableStream<Uint8Array>;
    /** Bytes read into `p`, or null once the peer has finished sending. */
    read(p: Uint8Array): Promise<number | null>;
    /** Writes all of `p`. */
    write(p: Uint8Array): Promise<number>;
    /** Stops sending (half-close); reading still works. */
    closeWrite(): Promise<void>;
    /** Turns Nagle's algorithm off (true, the default) or on. Plain TCP only. */
    setNoDelay(noDelay?: boolean): void;
    /** TLS connections: the negotiated ALPN protocol. */
    handshake(): Promise<{ alpnProtocol: string | null }>;
    close(): void;
  }

  /** A listening socket. Iterate it to accept connections until it's closed. */
  export class Listener implements AsyncIterable<Conn> {
    private constructor();
    /** The address it's bound to, with the real port when 0 was asked for. */
    readonly addr: Addr;
    accept(): Promise<Conn>;
    /** Stops listening; a pending accept rejects and iteration ends. */
    close(): void;
    [Symbol.asyncIterator](): AsyncIterator<Conn>;
  }

  /** TLS settings for `connectTls` and `startTls`. */
  export interface TlsSettings {
    /** Extra trusted CA certificates (PEM), on top of the bundled Mozilla roots. */
    caCerts?: string[];
    /** ALPN protocols to offer, e.g. ["h2", "http/1.1"]. */
    alpnProtocols?: string[];
    /** Name to verify and send as SNI, when it differs from `hostname` (Andromeda addition). */
    serverName?: string;
  }

  /** Opens a TCP connection. */
  export function connectConnection(
    options: { hostname?: string; port: number; transport?: "tcp" },
  ): Promise<Conn>;
  /** Opens a Unix-domain connection. */
  export function connectConnection(options: { transport: "unix"; path: string }): Promise<Conn>;
  /** Opens a TLS connection. The handshake completes before it resolves. */
  export function connectTls(
    options: { hostname?: string; port: number } & TlsSettings,
  ): Promise<Conn>;
  /** Upgrades an open TCP connection to TLS (STARTTLS). */
  export function startTls(
    conn: Conn,
    options?: { hostname?: string } & TlsSettings,
  ): Promise<Conn>;
  /** Listens for TCP connections. Port 0 picks a free port. */
  export function listen(
    options: {
      hostname?: string;
      port: number;
      transport?: "tcp";
      reusePort?: boolean;
    },
  ): Listener;
  /** Listens on a Unix-domain socket. The socket file is removed on close. */
  export function listen(options: { transport: "unix"; path: string }): Listener;

  export const errors: typeof import("andromeda:fs").errors;
}
