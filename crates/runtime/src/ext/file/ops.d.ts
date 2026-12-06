// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  export const internal_blob_create: (
    parts: string,
    options: string,
  ) => string;
  export const internal_blob_slice: (
    blobId: string,
    start: number,
    end: number,
    contentType: string,
  ) => string;
  export const internal_blob_get_data: (blobId: string) => string;
  export const internal_blob_get_size: (blobId: string) => number;
  export const internal_blob_get_type: (blobId: string) => string;
  export const internal_blob_stream: (blobId: string) => string;
  export const internal_blob_array_buffer: (blobId: string) => string;
  export const internal_blob_text: (blobId: string) => string;

  export const internal_formdata_create: () => string;
  export const internal_formdata_append: (
    formDataId: string,
    name: string,
    value: string,
  ) => string;
  export const internal_formdata_delete: (
    formDataId: string,
    name: string,
  ) => string;
  export const internal_formdata_get: (
    formDataId: string,
    name: string,
  ) => string;
  export const internal_formdata_get_all: (
    formDataId: string,
    name: string,
  ) => string;
  export const internal_formdata_has: (
    formDataId: string,
    name: string,
  ) => number;
  export const internal_formdata_set: (
    formDataId: string,
    name: string,
    value: string,
  ) => string;
  export const internal_formdata_keys: (formDataId: string) => string;
  export const internal_formdata_values: (formDataId: string) => string;
  export const internal_formdata_entries: (formDataId: string) => string;
  export const internal_file_create: (
    parts: string,
    name: string,
    options: string,
    lastModified: number,
  ) => string;

  export let internal_abort_signal_aborted: (signal: AbortSignal) => boolean;
  export let internal_abort_signal_reason: (signal: AbortSignal) => unknown;
  export let internal_abort_signal_add: (signal: AbortSignal, algorithm: () => void) => void;
  export let internal_abort_signal_remove: (signal: AbortSignal, algorithm: () => void) => void;
}
