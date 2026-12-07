// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// deno-lint-ignore-file no-explicit-any

__andromeda__.internal_initialize_event_target(globalThis);
const selfEventTarget = {
  addEventListener: EventTarget.prototype.addEventListener.bind(globalThis),
  removeEventListener: EventTarget.prototype.removeEventListener.bind(globalThis),
  dispatchEvent: EventTarget.prototype.dispatchEvent.bind(globalThis),
};
const parentStreamTransport = {
  prefix: "parent",
  send(json: string, shared: any[]): void {
    __andromeda__.op_worker_post_to_parent(json, ...shared);
  },
};

(globalThis as any).__andromeda_dispatch_self_event = function (
  kind: string,
  arg1?: string,
  arg2?: unknown,
): void {
  if (kind === "message") {
    let data: unknown;
    try {
      if (
        (globalThis as any).__andromeda_stream_transfer?.dispatch(
          arg1 ?? "",
          (arg2 as any[]) ?? [],
          parentStreamTransport,
        )
      ) return;
      data = (globalThis as any).__andromeda_structured_deserialize(
        arg1 ?? "",
        [],
        (arg2 as unknown[]) ?? [],
        parentStreamTransport,
      );
    } catch (_e) {
      selfEventTarget.dispatchEvent(
        (globalThis as any).__andromeda_make_message_event(
          "messageerror",
          null,
        ),
      );
      return;
    }
    selfEventTarget.dispatchEvent(
      (globalThis as any).__andromeda_make_message_event("message", data),
    );
  } else if (kind === "messageerror") {
    selfEventTarget.dispatchEvent(
      (globalThis as any).__andromeda_make_message_event("messageerror", null),
    );
  }
};

(globalThis as any).__andromeda_init_worker_globals = function (
  workerName: string,
): void {
  let onmessage_handler: ((event: Event) => void) | null = null;
  let onmessageerror_handler: ((event: Event) => void) | null = null;

  function workerPostMessage(message: unknown, transferOrOptions?: any): void {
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
        parentStreamTransport,
      );
    __andromeda__.op_worker_post_to_parent(json, ...sharedValues);
  }

  function workerClose(): void {
    (globalThis as any).__andromeda_stream_transfer?.disconnect(
      parentStreamTransport,
    );
    __andromeda__.op_worker_close_self();
  }

  // @ts-ignore add EventTarget surface to globalThis
  globalThis.addEventListener = (type: string, listener: any, options?: any) =>
    selfEventTarget.addEventListener(type, listener, options);
  // @ts-ignore add EventTarget surface to globalThis
  globalThis.removeEventListener = (
    type: string,
    listener: any,
    options?: any,
  ) => selfEventTarget.removeEventListener(type, listener, options);
  // @ts-ignore add EventTarget surface to globalThis
  globalThis.dispatchEvent = (event: Event) =>
    selfEventTarget.dispatchEvent(event);

  // @ts-ignore add worker-specific globals
  globalThis.postMessage = workerPostMessage;
  // @ts-ignore add worker-specific globals
  globalThis.close = workerClose;
  // @ts-ignore add worker-specific globals
  globalThis.name = workerName;

  Object.defineProperty(globalThis, "onmessage", {
    get() {
      return onmessage_handler;
    },
    set(value: ((event: Event) => void) | null) {
      if (onmessage_handler) {
        selfEventTarget.removeEventListener("message", onmessage_handler);
      }
      onmessage_handler = value;
      if (value) selfEventTarget.addEventListener("message", value);
    },
    configurable: true,
    enumerable: true,
  });

  Object.defineProperty(globalThis, "onmessageerror", {
    get() {
      return onmessageerror_handler;
    },
    set(value: ((event: Event) => void) | null) {
      if (onmessageerror_handler) {
        selfEventTarget.removeEventListener(
          "messageerror",
          onmessageerror_handler,
        );
      }
      onmessageerror_handler = value;
      if (value) selfEventTarget.addEventListener("messageerror", value);
    },
    configurable: true,
    enumerable: true,
  });

  Object.defineProperty(globalThis, "self", {
    get() {
      return globalThis;
    },
    configurable: true,
    enumerable: true,
  });
};
