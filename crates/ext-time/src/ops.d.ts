// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  /**
   * The `internal_sleep` function returns a Promise to be resolved after the specified time un milliseconds.
   */
  export function internal_sleep(duration: number): Promise<void>;
}
