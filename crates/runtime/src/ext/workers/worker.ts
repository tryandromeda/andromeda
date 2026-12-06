// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// deno-lint-ignore-file no-explicit-any

interface WorkerOptions {
  type?: "classic" | "module";
  name?: string;
  credentials?: "omit" | "same-origin" | "include";
}

// Map of worker_id -> Worker instance, used by the dispatcher.
const workerRegistry: Map<number, Worker> = new Map();
const stoppedWorkers = new WeakSet<Worker>();

const workerTransports = new Map<
  number,
  { prefix: string; send(json: string, shared: any[]): void }
>();
function workerTransport(id: number) {
  let transport = workerTransports.get(id);
  if (!transport) {
    transport = {
      prefix: "child",
      send(json: string, shared: any[]) {
        __andromeda__.op_worker_post_to_worker(id, json, ...shared);
      },
    };
    workerTransports.set(id, transport);
  }
  return transport;
}
function disconnectWorkerStreams(id: number): void {
  const transport = workerTransports.get(id);
  if (transport) {
    (globalThis as any).__andromeda_stream_transfer?.disconnect(transport);
  }
  workerTransports.delete(id);
}

class Worker {
  #id: number;
  #name: string;
  #eventTarget: EventTarget;
  #onmessage: ((event: Event) => void) | null = null;
  #onmessageerror: ((event: Event) => void) | null = null;
  #onerror: ((event: Event) => void) | null = null;

  constructor(scriptURL: string | URL, options: WorkerOptions = {}) {
    if (arguments.length < 1) {
      throw new TypeError(
        "Failed to construct 'Worker': 1 argument required, but only 0 present.",
      );
    }

    const type = options.type ?? "classic";
    if (type !== "module") {
      throw new TypeError(
        'Andromeda only supports module workers. Pass { type: "module" }.',
      );
    }

    const name = options.name ?? "";
    this.#name = name;
    this.#eventTarget = new EventTarget();

    let url: string = scriptURL instanceof URL
      ? scriptURL.href
      : String(scriptURL);
    if (url.startsWith("file://")) {
      url = decodeURIComponent(url.slice("file://".length));
      // Strip the leading slash before a Windows drive letter such as /C:/...
      if (/^\/[A-Za-z]:\//.test(url)) {
        url = url.slice(1);
      }
    }

    this.#id = __andromeda__.op_worker_spawn(
      url,
      name,
      type,
    ) as unknown as number;
    workerRegistry.set(this.#id, this);
  }

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    this.#eventTarget.addEventListener(type, listener, options);
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ): void {
    this.#eventTarget.removeEventListener(type, listener, options);
  }

  dispatchEvent(event: Event): boolean {
    return this.#eventTarget.dispatchEvent(event);
  }

  get onmessage(): ((event: Event) => void) | null {
    return this.#onmessage;
  }
  set onmessage(value: ((event: Event) => void) | null) {
    if (this.#onmessage) {
      this.#eventTarget.removeEventListener("message", this.#onmessage);
    }
    this.#onmessage = value;
    if (value) this.#eventTarget.addEventListener("message", value);
  }

  get onmessageerror(): ((event: Event) => void) | null {
    return this.#onmessageerror;
  }
  set onmessageerror(value: ((event: Event) => void) | null) {
    if (this.#onmessageerror) {
      this.#eventTarget.removeEventListener(
        "messageerror",
        this.#onmessageerror,
      );
    }
    this.#onmessageerror = value;
    if (value) this.#eventTarget.addEventListener("messageerror", value);
  }

  get onerror(): ((event: Event) => void) | null {
    return this.#onerror;
  }
  set onerror(value: ((event: Event) => void) | null) {
    if (this.#onerror) {
      this.#eventTarget.removeEventListener("error", this.#onerror);
    }
    this.#onerror = value;
    if (value) this.#eventTarget.addEventListener("error", value);
  }

  postMessage(message: unknown, transferOrOptions?: any): void {
    if (stoppedWorkers.has(this)) return; // silent drop per spec

    let transfer: unknown[] = [];
    if (
      transferOrOptions != null &&
      typeof transferOrOptions[Symbol.iterator] === "function"
    ) {
      transfer = Array.from(transferOrOptions);
    } else if (
      transferOrOptions &&
      typeof transferOrOptions === "object" &&
      transferOrOptions.transfer !== undefined
    ) {
      transfer = [...transferOrOptions.transfer];
    }

    const { json, sharedValues } = (globalThis as any)
      .__andromeda_structured_serialize(
        message,
        transfer,
        workerTransport(this.#id),
      );
    __andromeda__.op_worker_post_to_worker(this.#id, json, ...sharedValues);
  }

  terminate(): void {
    if (stoppedWorkers.has(this)) return;
    stoppedWorkers.add(this);
    disconnectWorkerStreams(this.#id);
    workerRegistry.delete(this.#id);
    __andromeda__.op_worker_terminate(this.#id);
  }
}

(globalThis as any).__andromeda_make_message_event = function (
  type: string,
  data: unknown,
): Event {
  const ev = new Event(type);
  Object.defineProperty(ev, "data", {
    value: data,
    writable: false,
    enumerable: true,
    configurable: false,
  });
  Object.defineProperty(ev, "origin", {
    value: "",
    writable: false,
    enumerable: true,
    configurable: false,
  });
  Object.defineProperty(ev, "lastEventId", {
    value: "",
    writable: false,
    enumerable: true,
    configurable: false,
  });
  Object.defineProperty(ev, "ports", {
    value: Object.freeze([]),
    writable: false,
    enumerable: true,
    configurable: false,
  });
  return ev;
};

(globalThis as any).__andromeda_make_error_event = function (
  message: string,
  filename: string,
  lineno: number,
  colno: number,
): Event {
  const ev = new Event("error");
  Object.defineProperty(ev, "message", {
    value: message,
    writable: false,
    enumerable: true,
    configurable: false,
  });
  Object.defineProperty(ev, "filename", {
    value: filename,
    writable: false,
    enumerable: true,
    configurable: false,
  });
  Object.defineProperty(ev, "lineno", {
    value: lineno,
    writable: false,
    enumerable: true,
    configurable: false,
  });
  Object.defineProperty(ev, "colno", {
    value: colno,
    writable: false,
    enumerable: true,
    configurable: false,
  });
  Object.defineProperty(ev, "error", {
    value: null,
    writable: false,
    enumerable: true,
    configurable: false,
  });
  return ev;
};

(globalThis as any).__andromeda_dispatch_worker_event = function (
  worker_id: number,
  kind: string,
  arg1?: string,
  arg2?: unknown,
  arg3?: string,
  arg4?: string,
): void {
  const worker = workerRegistry.get(Number(worker_id));
  if (kind === "__cleanup__") {
    if (worker) stoppedWorkers.add(worker);
    disconnectWorkerStreams(Number(worker_id));
    workerRegistry.delete(Number(worker_id));
    return;
  }
  if (!worker) return;

  if (kind === "message") {
    let data: unknown;
    try {
      const transport = workerTransport(Number(worker_id));
      if (
        (globalThis as any).__andromeda_stream_transfer?.dispatch(
          arg1 ?? "",
          (arg2 as any[]) ?? [],
          transport,
        )
      ) return;
      data = (globalThis as any).__andromeda_structured_deserialize(
        arg1 ?? "",
        [],
        (arg2 as unknown[]) ?? [],
        transport,
      );
    } catch (_e) {
      worker.dispatchEvent(
        (globalThis as any).__andromeda_make_message_event(
          "messageerror",
          null,
        ),
      );
      return;
    }
    worker.dispatchEvent(
      (globalThis as any).__andromeda_make_message_event("message", data),
    );
  } else if (kind === "messageerror") {
    worker.dispatchEvent(
      (globalThis as any).__andromeda_make_message_event("messageerror", null),
    );
  } else if (kind === "error") {
    worker.dispatchEvent(
      (globalThis as any).__andromeda_make_error_event(
        arg1 ?? "",
        (arg2 as string) ?? "",
        Number(arg3 ?? 0) | 0,
        Number(arg4 ?? 0) | 0,
      ),
    );
  }
};

// @ts-ignore globalThis is not readonly
globalThis.Worker = Worker;
