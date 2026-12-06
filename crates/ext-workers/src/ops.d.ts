// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  /**
   * The `op_worker_post_to_worker` function delivers a structured-clone
   * JSON payload to a worker. SharedArrayBuffers collected by the
   * serializer are spread as trailing arguments (in sharedIndex order).
   */
  export function op_worker_post_to_worker(
    workerId: number,
    payload: string,
    ...sharedValues: SharedArrayBuffer[]
  ): void;

  /**
   * The `op_worker_post_to_parent` function delivers a structured-clone
   * JSON payload from a worker to its parent. SharedArrayBuffers collected
   * by the serializer are spread as trailing arguments (in sharedIndex
   * order).
   */
  export function op_worker_post_to_parent(
    payload: string,
    ...sharedValues: SharedArrayBuffer[]
  ): void;
}
