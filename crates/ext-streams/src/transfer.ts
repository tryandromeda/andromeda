// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

type StreamTransport = {
  prefix: string;
  send(json: string, shared: any[]): void;
};
type StreamDescriptor = {
  kind: "readable" | "writable" | "transform";
  id?: string;
  readable?: StreamDescriptor;
  writable?: StreamDescriptor;
};
type StreamBridge = {
  transport: StreamTransport;
  id: string;
  side: "readable" | "writable";
  stream: ReadableStream | WritableStream;
  gate: Deferred;
  ended: boolean;
  failed: boolean;
  reason?: any;
};
let nextStreamTransfer = 0;
type BridgeAddress = Pick<StreamBridge, "transport" | "id" | "side">;
const NativeWeakRef = WeakRef;
const streamBridges = new Map<
  StreamTransport,
  Map<string, StreamBridge | WeakRef<StreamBridge>>
>();
const collectedStreamBridges = new FinalizationRegistry<BridgeAddress>(
  (address) => {
    const connections = streamBridges.get(address.transport);
    if (!connections?.delete(bridgeKey(address.id, address.side))) return;
    if (!connections.size) streamBridges.delete(address.transport);
    try {
      postBridge(
        address,
        "error",
        new TypeError("Transferred stream was collected"),
      );
    } catch { /* The worker may have stopped before collection. */ }
  },
);
function dereferenceBridge(
  value?: StreamBridge | WeakRef<StreamBridge>,
): StreamBridge | undefined {
  return value instanceof NativeWeakRef ? value.deref() : value;
}
const cloneHooks = globalThis as any;
function streamKind(value: any): StreamDescriptor["kind"] | undefined {
  if (!object(value)) return;
  if (readStates.has(value)) return "readable";
  if (writeStates.has(value)) return "writable";
  if (transforms.has(value)) return "transform";
}
function validateStreamTransfers(values: any[]): void {
  const seen = new Set<object>();
  function validate(value: any): void {
    const kind = streamKind(value);
    if (kind === "transform") {
      const state = transforms.get(value)!;
      validate(state.readable);
      validate(state.writable);
    } else if (kind) {
      const locked = kind === "readable"
        ? readStates.get(value)!.reader
        : writeStates.get(value)!.writer;
      if (locked || seen.has(value)) {
        throw new DOMException(
          "Cannot transfer a locked or duplicate stream",
          "DataCloneError",
        );
      }
      seen.add(value);
    }
  }
  for (const value of values) validate(value);
}
function bridgeKey(id: string, side: string): string {
  return id + "/" + side;
}
function forgetBridge(bridge: StreamBridge): void {
  bridge.ended = true;
  collectedStreamBridges.unregister(bridge);
  const connections = streamBridges.get(bridge.transport);
  connections?.delete(bridgeKey(bridge.id, bridge.side));
  if (connections?.size === 0) streamBridges.delete(bridge.transport);
}
function postBridge(bridge: BridgeAddress, op: string, value?: any): void {
  const payload = cloneHooks.__andromeda_structured_serialize(value);
  bridge.transport.send(
    JSON.stringify({
      streamTransfer: {
        id: bridge.id,
        side: bridge.side === "readable" ? "writable" : "readable",
        op,
      },
      payload: payload.json,
    }),
    payload.sharedValues,
  );
}
function failBridge(bridge: StreamBridge, reason: any, notify: boolean): void {
  if (bridge.ended) return;
  bridge.failed = true;
  bridge.reason = reason;
  if (notify) {
    try {
      postBridge(bridge, "error", reason);
    } catch {
      try {
        postBridge(
          bridge,
          "error",
          new DOMException(
            "Stream value could not be cloned",
            "DataCloneError",
          ),
        );
      } catch { /* The peer may already have stopped. */ }
    }
  }
  if (bridge.side === "readable") {
    errorRead(readStates.get(bridge.stream)!, reason);
  } else errorWrite(writeStates.get(bridge.stream)!, reason);
  bridge.gate.resolve();
  forgetBridge(bridge);
}
function cancelBridge(bridge: StreamBridge, reason: any): void {
  if (bridge.ended) return;
  try {
    postBridge(bridge, "error", reason);
  } catch (error) {
    failBridge(bridge, error, true);
    throw error;
  }
  failBridge(bridge, reason, false);
}
function createBridge(
  transport: StreamTransport,
  id: string,
  side: "readable" | "writable",
  receiving = false,
): StreamBridge {
  const bridge: StreamBridge = {
    transport,
    id,
    side,
    stream: undefined!,
    gate: deferred(),
    ended: false,
    failed: false,
  };
  if (side === "readable") {
    bridge.stream = new ReadableStream({
      pull() {
        try {
          postBridge(bridge, "pull");
        } catch (reason) {
          failBridge(bridge, reason, true);
        }
      },
      cancel(reason: any) {
        cancelBridge(bridge, reason);
      },
    }, { highWaterMark: 0 });
  } else {
    bridge.stream = new WritableStream({
      async write(chunk: any) {
        await bridge.gate.promise;
        if (bridge.failed) throw bridge.reason;
        bridge.gate = deferred();
        try {
          postBridge(bridge, "chunk", chunk);
        } catch (reason) {
          failBridge(bridge, reason, true);
          throw reason;
        }
      },
      close() {
        try {
          postBridge(bridge, "close");
        } finally {
          forgetBridge(bridge);
        }
      },
      abort(reason: any) {
        cancelBridge(bridge, reason);
      },
    });
  }
  let connections = streamBridges.get(transport);
  if (!connections) streamBridges.set(transport, connections = new Map());
  if (receiving) {
    connections.set(bridgeKey(id, side), new NativeWeakRef(bridge));
    collectedStreamBridges.register(bridge, { transport, id, side }, bridge);
  } else connections.set(bridgeKey(id, side), bridge);
  return bridge;
}
function exportStream(
  value: any,
  transport: StreamTransport,
  activation: (() => void)[],
): StreamDescriptor {
  const kind = streamKind(value)!;
  if (kind === "transform") {
    const state = transforms.get(value)!;
    return {
      kind,
      readable: exportStream(state.readable, transport, activation),
      writable: exportStream(state.writable, transport, activation),
    };
  }
  const id = transport.prefix + "/" + ++nextStreamTransfer;
  const bridge = createBridge(
    transport,
    id,
    kind === "readable" ? "writable" : "readable",
  );
  const result = kind === "readable"
    ? pipe(value, bridge.stream as WritableStream, {}, activation)
    : pipe(bridge.stream as ReadableStream, value, {}, activation);
  upon(result, noop, (reason) => failBridge(bridge, reason, true));
  return { kind, id };
}
function importStream(
  descriptor: StreamDescriptor,
  transport: StreamTransport,
): any {
  if (descriptor.kind === "transform") {
    const stream = Object.create(TransformStream.prototype);
    transforms.set(stream, {
      readable: importStream(descriptor.readable!, transport),
      writable: importStream(descriptor.writable!, transport),
    } as TransformState);
    return stream;
  }
  return createBridge(transport, descriptor.id!, descriptor.kind, true).stream;
}
function dispatchStreamTransfer(
  json: string,
  shared: any[],
  transport: StreamTransport,
): boolean {
  const packet = JSON.parse(json);
  if (!packet.streamTransfer) return false;
  const { id, side, op } = packet.streamTransfer;
  const bridge = dereferenceBridge(
    streamBridges.get(transport)?.get(bridgeKey(id, side)),
  );
  if (!bridge || bridge.ended) return true;
  try {
    const value = cloneHooks.__andromeda_structured_deserialize(
      packet.payload,
      [],
      shared,
    );
    if (op === "error") failBridge(bridge, value, false);
    else if (side === "writable" && op === "pull") bridge.gate.resolve();
    else if (side === "readable" && op === "chunk") {
      enqueueRead(readStates.get(bridge.stream)!, value);
    } else if (side === "readable" && op === "close") {
      closeRead(readStates.get(bridge.stream)!);
      forgetBridge(bridge);
    }
  } catch (reason) {
    failBridge(bridge, reason, true);
  }
  return true;
}
const localTransferMessages: { json: string; shared: any[] }[] = [];
let localTransferScheduled = false;
function scheduleLocalTransfer(): void {
  if (localTransferScheduled || !localTransferMessages.length) return;
  localTransferScheduled = true;
  setTimeout(() => {
    const message = localTransferMessages.shift()!;
    try {
      dispatchStreamTransfer(
        message.json,
        message.shared,
        localStreamTransport,
      );
    } finally {
      localTransferScheduled = false;
      scheduleLocalTransfer();
    }
  }, 0);
}
const localStreamTransport: StreamTransport = {
  prefix: "local",
  send(json, shared) {
    localTransferMessages.push({ json, shared });
    scheduleLocalTransfer();
  },
};
cloneHooks.__andromeda_stream_transfer = {
  kind: streamKind,
  validate: validateStreamTransfers,
  export: exportStream,
  import: importStream,
  local: localStreamTransport,
  dispatch: dispatchStreamTransfer,
  disconnect(transport: StreamTransport) {
    const connections = streamBridges.get(transport);
    if (!connections) return;
    const reason = new TypeError("Stream transfer worker stopped");
    for (const value of connections.values()) {
      const bridge = dereferenceBridge(value);
      if (bridge) failBridge(bridge, reason, false);
    }
    streamBridges.delete(transport);
  },
};
