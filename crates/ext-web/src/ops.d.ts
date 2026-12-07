// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  export function internal_is_native_object(value: unknown): boolean;
  export function internal_initialize_event_target(target: object): void;
  export function internal_blob_snapshot(value: unknown): string | undefined;
  export function internal_blob_restore(snapshot: string): Blob | File;
  /**
   * The `internal_text_encode` function encodes a string into a byte sequence.
   */
  export function internal_text_encode(input: string): string;

  /**
   * The `internal_text_decode` function decodes a byte sequence into a string.
   */
  export function internal_text_decode(
    bytes: string,
    encoding: string,
    fatal: boolean,
  ): string;

  /**
   * The `internal_text_encode_into` function encodes a string into a byte sequence and writes it to a destination buffer.
   */
  export function internal_text_encode_into(
    source: string,
    dest: string,
    destLen: number,
  ): string;

  /**
   * The `internal_performance_now` function returns the current time in milliseconds since the page load.
   */
  export function internal_performance_now(): number;

  /**
   * The `internal_performance_time_origin` function returns the time origin in milliseconds since the Unix epoch.
   * This is the time when the performance timing started for the current page.
   */
  export function internal_performance_time_origin(): number;

  /**
   * The `internal_navigator_user_agent` function returns the user agent string for the browser.
   * This follows the HTML specification for navigator.userAgent.
   */
  export function internal_navigator_user_agent(): string;
  export function internal_battery_info(): string;

  /**
   * The `op_structured_clone_new_sab` function mints a new SharedArrayBuffer
   * object sharing the data block of the given SharedArrayBuffer. Used by
   * structured deserialization (a serialized SAB deserializes to a NEW
   * object backed by the SAME shared memory).
   */
  export function op_structured_clone_new_sab(
    sab: SharedArrayBuffer,
  ): SharedArrayBuffer;

  export function internal_transfer_array_buffer(buffer: ArrayBuffer): ArrayBuffer;
  export function internal_is_detached_array_buffer(buffer: ArrayBuffer): boolean;
}
