// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  export function internal_stream_encoding(label: string): string;
  export function internal_stream_codec_create(kind: string, format: string, fatal: boolean, ignoreBOM: boolean): number;
  export function internal_stream_codec_process(id: number, input: ArrayBuffer, finish: boolean): [Uint8Array | string, boolean];
  export function internal_stream_codec_release(id: number): void;
}
