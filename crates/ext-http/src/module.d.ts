// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare module "andromeda:http" {
  /**
   * The handler function for incoming HTTP requests.
   */
  export interface ServeHandler {
    (request: Request): Response | Promise<Response>;
  }

  /**
   * Options for the HTTP server.
   */
  export interface ServeOptions {
    /** The port to listen on. Default is 8080. */
    port?: number;
    /** The hostname to listen on. Default is "127.0.0.1". */
    hostname?: string;
    /** An AbortSignal to close the server. */
    signal?: AbortSignal;
    /**
     * Whether to enable SO_REUSEPORT so multiple sockets can bind the
     * same address. Implicitly enabled when `parallel` is set.
     */
    reusePort?: boolean;
    /** TLS private key for HTTPS. */
    key?: string;
    /** TLS certificate for HTTPS. */
    cert?: string;
    /** Callback for when an error occurs during connection handling. */
    onError?: (error: unknown) => Response | Promise<Response>;
    /** Callback for when the server starts listening. */
    onListen?: (params: { hostname: string; port: number }) => void;
    /** The request handler. */
    handler?: ServeHandler;
    /**
     * Number of OS threads to serve from. When >= 2, the runtime spawns
     * `parallel - 1` additional Worker instances of `entry` and all
     * instances bind the same port via SO_REUSEPORT; the kernel
     * load-balances accepts across them.
     */
    parallel?: number;
    /**
     * The URL of the entry script to run in each parallel worker.
     * Required when `parallel` >= 2 in the main thread; ignored inside
     * workers.
     */
    entry?: string | URL;
  }

  /**
   * Starts an HTTP server.
   *
   * @example
   * ```ts
   * serve((req) => new Response("Hello World"));
   * ```
   *
   * @example
   * ```ts
   * serve({
   *   port: 3000,
   *   handler: (req) => new Response("Hello World on port 3000"),
   * });
   * ```
   *
   * @example Parallel server across multiple OS threads.
   * ```ts
   * serve(
   *   (req) => new Response("hi"),
   *   { parallel: 4, entry: import.meta.url },
   * );
   * ```
   */
  export function serve(handler: ServeHandler, options?: ServeOptions): Promise<void>;
  export function serve(options: ServeOptions): Promise<void>;

  export interface UpgradeWebSocketOptions {
    /** Selected subprotocol from the client's Sec-WebSocket-Protocol header. */
    protocol?: string;
    /** Close idle connections after this many seconds (0 disables). */
    idleTimeout?: number;
  }

  export interface WebSocketUpgrade {
    socket: WebSocket;
    response: Response;
  }

  /**
   * Upgrades an incoming HTTP Request to a WebSocket connection, matching
   * Deno.upgradeWebSocket.
   */
  export function upgradeWebSocket(
    request: Request,
    options?: UpgradeWebSocketOptions,
  ): WebSocketUpgrade;
}
