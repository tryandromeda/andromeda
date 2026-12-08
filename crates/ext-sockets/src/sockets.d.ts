// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Auto-generated from Rust native module. Do not edit by hand.

declare module "andromeda:sockets" {
  export type Addr = { transport: "tcp"; hostname: string; port: number } | { transport: "unix"; path: string };

  export interface TlsSettings {
    caCerts?: string[];
    alpnProtocols?: string[];
    serverName?: string;
  }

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

  export class SocketError extends TypeError {
    constructor(message: string);
  }

  export const errors: Record<string, new (message?: string, options?: ErrorOptions) => Error>;

  /** A TCP, Unix-domain, or TLS network connection. */
  export class Conn {
    /** Reads up to `p.length` bytes into `p`, resolving with bytes read or null on EOF. */
    read(p: Uint8Array): Promise<number | null>;
    /** Writes all bytes of `p` to the connection. */
    write(p: Uint8Array): Promise<number>;
    /** Half-closes the write side of the connection. */
    closeWrite(): Promise<void>;
    /** Closes the connection. */
    close(): void;
    /** Enables or disables Nagle's algorithm on a plain TCP connection. */
    setNoDelay(noDelay?: boolean): void;
    /** Returns the TLS handshake details for a TLS connection. */
    handshake(): Promise<{ alpnProtocol: string | null }>;
    /** This endpoint's local address. */
    readonly localAddr: Addr;
    /** Returns a ReadableStream over bytes sent by the peer. */
    readonly readable: ReadableStream<Uint8Array>;
    /** The remote peer's address. */
    readonly remoteAddr: Addr;
    /** Returns a WritableStream that sends chunks to the peer. */
    readonly writable: WritableStream<Uint8Array>;
  }

  /** A listening TCP or Unix-domain socket. */
  export class Listener {
    /** Waits for and accepts the next incoming connection. */
    accept(): Promise<Conn>;
    /** Stops listening for incoming connections. */
    close(): void;
    /** The address this listener is bound to. */
    readonly addr: Addr;
  }

  /** A WinterTC socket connection created by `connect`. */
  export class Socket {
    /** Closes the socket and returns its `closed` promise. */
    close(): Promise<void>;
    /** Upgrades a `starttls` socket to TLS and returns the new socket. */
    startTls(): Socket;
    /** Resolves once the socket has closed. */
    readonly closed: Promise<void>;
    /** Resolves with `SocketInfo` once the connection is open. */
    readonly opened: Promise<SocketInfo>;
    /** Readable stream of bytes from the peer. */
    readonly readable: ReadableStream<Uint8Array>;
    /** True after `startTls` has handed this connection over. */
    readonly upgraded: boolean;
    /** Writable stream of bytes or strings sent to the peer. */
    readonly writable: WritableStream<BufferSource | string>;
  }

  /** Opens a TCP or Unix-domain connection. */
  export function connectConnection(options: { hostname?: string; port: number; transport?: "tcp" } | { transport: "unix"; path: string }): Promise<Conn>;

  /** Opens a TLS connection over TCP. */
  export function connectTls(options: { hostname?: string; port: number } & TlsSettings): Promise<Conn>;

  /** Upgrades an open TCP `Conn` to TLS. */
  export function startTls(connVal: Conn, options?: { hostname?: string } & TlsSettings): Promise<Conn>;

  /** Listens for incoming TCP or Unix-domain connections. */
  export function listen(options: { hostname?: string; port: number; transport?: "tcp"; reusePort?: boolean } | { transport: "unix"; path: string }): Listener;

  /** Opens a WinterTC socket to `address`. */
  export function connect(address: AnySocketAddress, options?: SocketOptions): Socket;
}
