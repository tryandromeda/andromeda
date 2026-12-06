// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// deno-lint-ignore-file no-explicit-any

interface WorkerOptions {
  /** Andromeda supports only `"module"` workers. */
  type?: "classic" | "module";
  /** Name of the worker; available as `self.name` inside the worker. */
  name?: string;
  credentials?: "omit" | "same-origin" | "include";
}

/**
 * A Worker runs a script on its own OS thread with its own JavaScript
 * realm. Communication uses `postMessage` and structured cloning. See
 * https://developer.mozilla.org/en-US/docs/Web/API/Worker for general
 * usage; Andromeda supports module workers only (for now?).
 */
declare class Worker {
  constructor(scriptURL: string | URL, options?: WorkerOptions);

  /** Send a structured-clone of `message` to the worker. */
  postMessage(message: unknown, transfer?: unknown[]): void;
  postMessage(message: unknown, options?: { transfer?: unknown[] }): void;

  /** Stop the worker immediately. Subsequent postMessage calls are no-ops. */
  terminate(): void;

  onmessage: ((event: MessageEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;

  addEventListener(
    type: "message" | "messageerror" | "error" | string,
    listener: ((event: any) => void) | null,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: "message" | "messageerror" | "error" | string,
    listener: ((event: any) => void) | null,
    options?: boolean | EventListenerOptions,
  ): void;
  dispatchEvent(event: Event): boolean;
}

/** Two entangled MessagePorts; messages on one are delivered on the other. */
declare class MessageChannel {
  constructor();
  readonly port1: MessagePort;
  readonly port2: MessagePort;
}

declare class MessagePort {
  postMessage(message: unknown, transfer?: unknown[]): void;
  postMessage(message: unknown, options?: { transfer?: unknown[] }): void;
  start(): void;
  close(): void;

  onmessage: ((event: MessageEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;

  addEventListener(
    type: string,
    listener: ((event: any) => void) | null,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: ((event: any) => void) | null,
    options?: boolean | EventListenerOptions,
  ): void;
  dispatchEvent(event: Event): boolean;
}

declare const self: typeof globalThis;
declare function postMessage(
  message: unknown,
  transfer?: unknown[],
): void;
declare function postMessage(
  message: unknown,
  options?: { transfer?: unknown[] },
): void;
declare function close(): void;
declare const name: string;
declare let onmessage: ((event: MessageEvent) => void) | null;
declare let onmessageerror: ((event: MessageEvent) => void) | null;
