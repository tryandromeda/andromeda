// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare module "andromeda:ffi" {
  export type NativeNumberType =
    | "u8"
    | "i8"
    | "u16"
    | "i16"
    | "u32"
    | "i32"
    | "f32"
    | "f64";

  export type NativeBigIntType = "u64" | "i64" | "usize" | "isize";
  export type NativeBooleanType = "bool";
  export type NativeVoidType = "void";
  export type NativePointerType = "pointer";
  export type NativeBufferType = "buffer";

  export type NativeType =
    | NativeNumberType
    | NativeBigIntType
    | NativeBooleanType
    | NativeVoidType
    | NativePointerType
    | NativeBufferType;

  export interface PointerObject<T = unknown> {
    readonly __brand: T;
  }

  export type PointerValue<T = unknown> = PointerObject<T> | null;

  export interface ForeignFunction {
    name?: string;
    parameters: readonly NativeType[];
    result: NativeType;
    nonblocking?: boolean;
    optional?: boolean;
  }

  export type ForeignLibraryInterface = Record<string, ForeignFunction>;

  export class UnsafePointer {
    static create<T = unknown>(value: bigint): PointerValue<T>;
    static equals(a: PointerValue, b: PointerValue): boolean;
    static of<T = unknown>(
      value: ArrayBufferView | ArrayBuffer,
    ): PointerValue<T>;
    static offset<T = unknown>(
      pointer: PointerValue,
      offset: number | bigint,
    ): PointerValue<T>;
    static value(pointer: PointerValue): bigint;
  }

  export class UnsafePointerView {
    constructor(pointer: PointerObject);
    readonly pointer: PointerObject;
    getBool(offset?: number): boolean;
    getInt8(offset?: number): number;
    getUint8(offset?: number): number;
    getInt16(offset?: number): number;
    getUint16(offset?: number): number;
    getInt32(offset?: number): number;
    getUint32(offset?: number): number;
    getBigInt64(offset?: number): bigint;
    getBigUint64(offset?: number): bigint;
    getFloat32(offset?: number): number;
    getFloat64(offset?: number): number;
    getPointer<T = unknown>(offset?: number): PointerValue<T>;
    getCString(offset?: number): string;
    getArrayBuffer(byteLength: number, offset?: number): ArrayBuffer;
    copyInto(destination: ArrayBufferView | ArrayBuffer, offset?: number): void;

    static getCString(pointer: PointerObject, offset?: number): string;
    static getArrayBuffer(
      pointer: PointerObject,
      byteLength: number,
      offset?: number,
    ): ArrayBuffer;
    static copyInto(
      pointer: PointerObject,
      destination: ArrayBufferView | ArrayBuffer,
      offset?: number,
    ): void;
  }

  export class UnsafeFnPointer {
    constructor(pointer: PointerObject, definition: ForeignFunction);
    readonly pointer: PointerObject;
    call(...parameters: unknown[]): unknown;
  }

  export class UnsafeCallback {
    constructor(
      definition: ForeignFunction,
      callback: (...parameters: unknown[]) => unknown,
    );
    readonly definition: ForeignFunction;
    readonly callback: (...parameters: unknown[]) => unknown;
    static threadSafe(
      definition: ForeignFunction,
      callback: (...parameters: unknown[]) => unknown,
    ): UnsafeCallback;
    readonly pointer: PointerValue;
    ref(): number;
    unref(): number;
    close(): void;
  }

  export class DynamicLibrary<S extends ForeignLibraryInterface = ForeignLibraryInterface> {
    readonly symbols: {
      [K in keyof S]: (...args: unknown[]) => unknown;
    };
    close(): void;
  }

  export function dlopen<S extends ForeignLibraryInterface>(
    filename: string,
    symbols: S,
  ): DynamicLibrary<S>;
}
