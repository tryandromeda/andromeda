// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Compliant with WHATWG HTML Living Standard
// https://html.spec.whatwg.org/multipage/structured-data.html#dom-structuredclone

// deno-lint-ignore-file no-explicit-any

/**
 * Options for structuredClone
 */
interface StructuredSerializeOptions {
  /**
   * An array of transferable objects that will be transferred rather than cloned.
   * The objects will be rendered unusable in the sending context after the transfer.
   */
  transfer?: Transferable[];
}

/**
 * Interface for transferable objects
 */
interface Transferable {
  // Marker interface for objects that can be transferred
  readonly __transferable?: never;
}

/**
 * Create a DataCloneError DOMException
 */
const cloneTypedArrays = new Map([
  ["Int8Array", Int8Array],
  ["Uint8Array", Uint8Array],
  ["Uint8ClampedArray", Uint8ClampedArray],
  ["Int16Array", Int16Array],
  ["Uint16Array", Uint16Array],
  ["Int32Array", Int32Array],
  ["Uint32Array", Uint32Array],
  ["Float32Array", Float32Array],
  ["Float64Array", Float64Array],
  ["BigInt64Array", BigInt64Array],
  ["BigUint64Array", BigUint64Array],
] as [string, any][]);
const cloneTypedArrayName = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
)!.get!;

function createDataCloneError(message: string) {
  return new DOMException(message, "DataCloneError");
}

/**
 * Check if a value is transferable
 */
function streamTransferHooks(): any {
  return (globalThis as any).__andromeda_stream_transfer;
}

function isTransferable(value: any): value is Transferable {
  return value instanceof ArrayBuffer || !!streamTransferHooks()?.kind(value);
}

/**
 * Check if a value is a SharedArrayBuffer.
 */
function isSharedArrayBuffer(value: any): value is SharedArrayBuffer {
  return value instanceof SharedArrayBuffer;
}

/**
 * Check if a value is a typed array or DataView backed by a
 * SharedArrayBuffer.
 */
function isSharedArrayBufferView(value: any): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    isSharedArrayBuffer(value.buffer) &&
    typeof value.byteOffset === "number" &&
    typeof value.byteLength === "number" &&
    (typeof value.BYTES_PER_ELEMENT === "number" ||
      typeof value.getInt8 === "function")
  );
}

/**
 * Check if a view value is a DataView. Only called on values already
 * known to be views
 */
function isDataViewLike(value: any): boolean {
  return (
    value instanceof DataView || typeof value.BYTES_PER_ELEMENT !== "number"
  );
}

/**
 * Serialize a value to JSON representation for structured cloning.
 */
function structuredSerialize(
  value: any,
  transferList: Transferable[] = [],
): { json: string; sharedValues: any[] } {
  const memory = new Map();
  const sharedValues: any[] = [];
  const transferSet = new Set(transferList);

  function serializeInternal(val: any): any {
    if (memory.has(val)) {
      return { type: "reference", id: memory.get(val) };
    }

    if (
      typeof val === "number" && (!Number.isFinite(val) || Object.is(val, -0))
    ) {
      return { type: "number", value: Object.is(val, -0) ? "-0" : String(val) };
    }

    if (
      val === null ||
      val === undefined ||
      typeof val === "boolean" ||
      typeof val === "number" ||
      typeof val === "string"
    ) {
      return { type: "primitive", value: val };
    }

    if (typeof val === "bigint") {
      return { type: "bigint", value: val.toString() };
    }

    if (typeof val === "symbol") {
      throw createDataCloneError("Symbol values cannot be cloned");
    }

    if (typeof val === "function") {
      throw createDataCloneError("Function objects cannot be cloned");
    }

    const id = memory.size;
    memory.set(val, id);

    const blobSnapshot = __andromeda__.internal_blob_snapshot(val);
    if (blobSnapshot !== undefined) {
      return { type: "NativeBlob", id, snapshot: blobSnapshot };
    }

    if (streamTransferHooks()?.kind(val)) {
      if (!transferSet.has(val)) {
        throw createDataCloneError("Streams must be transferred");
      }
      return {
        type: "TransferredStream",
        id,
        transferIndex: transferList.indexOf(val),
      };
    }

    if (__andromeda__.internal_is_native_object(val)) {
      throw createDataCloneError("This platform object cannot be cloned");
    }

    if (val instanceof Boolean) {
      return { type: "Boolean", id, value: val.valueOf() };
    }
    if (val instanceof Number) {
      return { type: "Number", id, value: val.valueOf() };
    }
    if (val instanceof String) {
      return { type: "String", id, value: val.valueOf() };
    }
    if (val instanceof BigInt) {
      return { type: "BigInt", id, value: val.toString() };
    }

    if (val instanceof Date) {
      return { type: "Date", id, value: val.getTime() };
    }
    if (val instanceof RegExp) {
      throw createDataCloneError(
        "RegExp objects are not yet supported for cloning in this runtime",
      );
    }
    if (val instanceof ArrayBuffer) {
      if (transferSet.has(val as any)) {
        const transferIndex = transferList.indexOf(val as any);
        return {
          type: "ArrayBuffer",
          id,
          transfer: true,
          transferIndex,
          byteLength: val.byteLength,
        };
      } else {
        try {
          const bytes = Array.from(new Uint8Array(val));
          return { type: "ArrayBuffer", id, transfer: false, bytes };
        } catch (error) {
          throw createDataCloneError(
            `Failed to serialize ArrayBuffer: ${error}`,
          );
        }
      }
    }

    if (isSharedArrayBuffer(val)) {
      const sharedIndex = sharedValues.length;
      sharedValues.push(val);
      return { type: "SharedArrayBuffer", id, sharedIndex };
    }

    if (ArrayBuffer.isView(val) || isSharedArrayBufferView(val)) {
      const buffer = serializeInternal(val.buffer);
      if (isDataViewLike(val)) {
        return {
          type: "DataView",
          id,
          buffer,
          byteOffset: val.byteOffset,
          byteLength: val.byteLength,
        };
      } else {
        // TypedArray
        const typedArray = val as any; // Cast to access length property
        return {
          type: "TypedArray",
          id,
          constructor: Reflect.apply(cloneTypedArrayName, val, []),
          buffer,
          byteOffset: val.byteOffset,
          length: typedArray.length,
        };
      }
    }

    if (val instanceof Map) {
      const entries = [];
      for (const [key, value] of val.entries()) {
        entries.push([serializeInternal(key), serializeInternal(value)]);
      }
      return { type: "Map", id, entries };
    }

    if (val instanceof Set) {
      const values = [];
      for (const value of val.values()) {
        values.push(serializeInternal(value));
      }
      return { type: "Set", id, values };
    }

    if (val instanceof DOMException) {
      return { type: "DOMException", id, name: val.name, message: val.message };
    }
    if (val instanceof Error) {
      const message = Object.getOwnPropertyDescriptor(val, "message");
      const names = [
        "Error",
        "EvalError",
        "RangeError",
        "ReferenceError",
        "SyntaxError",
        "TypeError",
        "URIError",
      ];
      return {
        type: "Error",
        id,
        name: names.includes(val.name) ? val.name : "Error",
        message: message && "value" in message ? String(message.value) : "",
        stack: val.stack,
      };
    }

    if (Array.isArray(val)) {
      const elements = [];
      for (let i = 0; i < val.length; i++) {
        elements[i] = serializeInternal(val[i]);
      }
      return { type: "Array", id, length: val.length, elements };
    }

    if (val.constructor === Object || val.constructor === undefined) {
      const properties: any = {};
      for (const key in val) {
        if (Object.prototype.hasOwnProperty.call(val, key)) {
          properties[key] = serializeInternal(val[key]);
        }
      }
      return { type: "Object", id, properties };
    }

    throw createDataCloneError(
      `${val.constructor?.name || "Object"} objects cannot be cloned`,
    );
  }

  try {
    const serialized = serializeInternal(value);
    return {
      json: JSON.stringify({
        root: serialized,
        transferList: transferList.length,
      }),
      sharedValues,
    };
  } catch (error) {
    if (error instanceof Error && error.name === "DataCloneError") {
      throw error;
    }
    throw createDataCloneError("Failed to serialize value for cloning");
  }
}

/**
 * Deserialize a JSON representation back to JavaScript values.
 */
function structuredDeserialize(
  serializedData: string,
  transferredValues: any[] = [],
  sharedValues: any[] = [],
): any {
  const data = JSON.parse(serializedData);
  const memory = new Map();

  function deserializeInternal(serialized: any): any {
    if (!serialized || typeof serialized !== "object") {
      return serialized;
    }

    if (serialized.type === "reference") {
      if (!memory.has(serialized.id)) {
        throw createDataCloneError("Invalid reference in serialized data");
      }
      return memory.get(serialized.id);
    }

    if (serialized.type === "number") return Number(serialized.value);

    if (serialized.type === "primitive") {
      return serialized.value;
    }

    if (serialized.type === "bigint") {
      return BigInt(serialized.value);
    }

    // Handle objects with IDs
    if (typeof serialized.id === "number") {
      let result: any;

      switch (serialized.type) {
        case "NativeBlob":
          result = __andromeda__.internal_blob_restore(serialized.snapshot);
          break;
        case "TransferredStream":
          result = transferredValues[serialized.transferIndex];
          if (!result) throw createDataCloneError("Missing transferred stream");
          break;
        case "Boolean":
          result = new Boolean(serialized.value);
          break;
        case "Number":
          result = new Number(serialized.value);
          break;
        case "String":
          result = new String(serialized.value);
          break;
        case "BigInt":
          result = Object(BigInt(serialized.value));
          break;
        case "Date":
          result = new Date(serialized.value);
          break;
        case "ArrayBuffer":
          if (serialized.transfer) {
            // Get from transferred values using the correct index
            const transferIndex = serialized.transferIndex;
            if (transferIndex < transferredValues.length) {
              result = transferredValues[transferIndex];
            } else {
              throw createDataCloneError("Missing transferred ArrayBuffer");
            }
          } else {
            try {
              result = new ArrayBuffer(serialized.bytes.length);
              const view = new Uint8Array(result);
              // Use manual copy since TypedArray.set is not implemented in Nova
              for (let i = 0; i < serialized.bytes.length; i++) {
                view[i] = serialized.bytes[i];
              }
            } catch (error) {
              throw createDataCloneError(
                `Failed to deserialize ArrayBuffer: ${error}`,
              );
            }
          }
          break;
        case "SharedArrayBuffer": {
          const sharedIndex = serialized.sharedIndex;
          if (
            typeof sharedIndex !== "number" ||
            sharedIndex < 0 ||
            sharedIndex >= sharedValues.length
          ) {
            throw createDataCloneError("Missing shared SharedArrayBuffer");
          }
          result = __andromeda__.op_structured_clone_new_sab(
            sharedValues[sharedIndex],
          );
          break;
        }
        case "DataView": {
          const buffer = deserializeInternal(serialized.buffer);
          result = new DataView(
            buffer,
            serialized.byteOffset,
            serialized.byteLength,
          );
          break;
        }
        case "TypedArray": {
          const arrayBuffer = deserializeInternal(serialized.buffer);
          const Constructor = cloneTypedArrays.get(serialized.constructor);
          result = new Constructor(
            arrayBuffer,
            serialized.byteOffset,
            serialized.length,
          );
          break;
        }
        case "Map":
          result = new Map();
          memory.set(serialized.id, result);
          for (const [key, value] of serialized.entries) {
            result.set(deserializeInternal(key), deserializeInternal(value));
          }
          return result;
        case "Set":
          result = new Set();
          memory.set(serialized.id, result);
          for (const value of serialized.values) {
            result.add(deserializeInternal(value));
          }
          return result;
        case "DOMException":
          result = new DOMException(serialized.message, serialized.name);
          break;
        case "Error": {
          const ErrorConstructor = globalThis[
            serialized.name as keyof typeof globalThis
          ] as ErrorConstructor || Error;
          result = new ErrorConstructor(serialized.message);
          result.name = serialized.name;
          if (serialized.stack) {
            result.stack = serialized.stack;
          }
          break;
        }
        case "Array":
          result = new Array(serialized.length);
          memory.set(serialized.id, result);
          for (let i = 0; i < serialized.elements.length; i++) {
            result[i] = deserializeInternal(serialized.elements[i]);
          }
          return result;
        case "Object":
          result = {};
          memory.set(serialized.id, result);
          for (const key in serialized.properties) {
            result[key] = deserializeInternal(serialized.properties[key]);
          }
          return result;
        default:
          throw createDataCloneError(
            `Unknown serialized type: ${serialized.type}`,
          );
      }

      memory.set(serialized.id, result);
      return result;
    }

    throw createDataCloneError("Invalid serialized data format");
  }

  return deserializeInternal(data.root);
}

/**
 * The structuredClone() method creates a deep clone of a given value using the structured clone algorithm.
 */
function validateTransferList(transfer: Transferable[]): void {
  const seen = new Set();
  for (const value of transfer) {
    if (!isTransferable(value) || seen.has(value)) {
      throw createDataCloneError("Invalid or duplicate transferable");
    }
    seen.add(value);
    if (
      value instanceof ArrayBuffer &&
      __andromeda__.internal_is_detached_array_buffer(value)
    ) {
      throw createDataCloneError("Cannot transfer a detached ArrayBuffer");
    }
  }
  streamTransferHooks()?.validate(transfer);
}

function serializeForTransport(
  value: any,
  transfer: Transferable[],
  transport: any,
  localValues?: any[],
): { json: string; sharedValues: any[] } {
  transfer = [...transfer];
  validateTransferList(transfer);
  const serialized = structuredSerialize(value, transfer);
  validateTransferList(transfer);
  const packet = JSON.parse(serialized.json);
  const activation: (() => void)[] = [];
  packet.transfers = transfer.map((value, index) => {
    if (value instanceof ArrayBuffer) {
      const buffer = __andromeda__.internal_transfer_array_buffer(value);
      if (localValues) {
        localValues[index] = buffer;
        return { kind: "localBuffer", index };
      }
      return { kind: "buffer", bytes: Array.from(new Uint8Array(buffer)) };
    }
    return streamTransferHooks().export(value, transport, activation);
  });
  const result = {
    json: JSON.stringify(packet),
    sharedValues: serialized.sharedValues,
  };
  for (const activate of activation) activate();
  return result;
}
function deserializeFromTransport(
  payload: string,
  transferredValues: any[],
  sharedValues: any[],
  transport: any,
): any {
  const packet = JSON.parse(payload);
  if (packet.transfers) {
    const localValues = transferredValues;
    transferredValues = packet.transfers.map((descriptor: any) =>
      descriptor.kind === "localBuffer"
        ? localValues[descriptor.index]
        : descriptor.kind === "buffer"
        ? new Uint8Array(descriptor.bytes).buffer
        : streamTransferHooks().import(descriptor, transport)
    );
  }
  return structuredDeserialize(payload, transferredValues, sharedValues);
}
function structuredClone<T = any>(
  value: T,
  options: StructuredSerializeOptions = {},
): T {
  const transport = streamTransferHooks()?.local;
  const localValues: any[] = [];
  const { json, sharedValues } = serializeForTransport(
    value,
    options.transfer || [],
    transport,
    localValues,
  );
  return deserializeFromTransport(
    json,
    localValues,
    sharedValues,
    transport,
  ) as T;
}

// @ts-ignore globalThis is not readonly
globalThis.structuredClone = structuredClone;

(globalThis as any).__andromeda_structured_serialize = function (
  value: any,
  transfer: Transferable[] = [],
  transport = streamTransferHooks()?.local,
): { json: string; sharedValues: any[] } {
  return serializeForTransport(value, transfer, transport);
};

(globalThis as any).__andromeda_structured_deserialize = function (
  payload: string,
  transferredValues: any[] = [],
  sharedValues: any[] = [],
  transport = streamTransferHooks()?.local,
): any {
  if (typeof payload !== "string" || payload.length === 0) return undefined;
  return deserializeFromTransport(
    payload,
    transferredValues,
    sharedValues,
    transport,
  );
};
