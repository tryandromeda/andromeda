// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  export function ffi_dlopen(filename: string, symbols: unknown): number;
  export function ffi_dlopen_get_symbol(
    libId: number,
    name: string,
    definition: unknown,
  ): unknown;
  export function ffi_call_symbol(
    libId: number,
    name: string,
    args: unknown[],
  ): unknown;
  export function ffi_dlclose(libId: number): void;
  export function ffi_create_callback(
    definition: unknown,
    callback: unknown,
  ): number;
  export function ffi_get_callback_pointer(
    callbackId: number,
  ): number | bigint;
  export function ffi_callback_close(callbackId: number): void;
  export function ffi_pointer_create(value: number): unknown;
  export function ffi_pointer_equals(a: unknown, b: unknown): boolean;
  export function ffi_pointer_offset(value: unknown, offset: number): unknown;
  export function ffi_pointer_value(value: unknown): number | bigint;
  export function ffi_pointer_of(value: unknown): unknown;
  export function ffi_read_memory(
    ptr: unknown,
    offset: number,
    size: number,
  ): ArrayBuffer;
  export function ffi_write_memory(
    ptr: unknown,
    offset: unknown,
    data: unknown,
  ): void;
}
