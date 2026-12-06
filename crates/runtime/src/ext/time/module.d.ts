// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare module "andromeda:time" {
  /**
   * Returns a Promise to be resolved after the specified time in milliseconds.
   *
   * @example
   * ```ts
   * sleep(1000).then(() => {
   *  console.log("Hello, World!");
   * });
   */
  export function sleep(duration: number): Promise<void>;
}
