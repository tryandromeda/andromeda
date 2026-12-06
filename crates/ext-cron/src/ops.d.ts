// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  /**
   * The `cron` function creates a cron job with the specified name, schedule, and handler.
   */
  export function cron(
    name: string,
    schedule: string,
    handler: () => void | Promise<void>,
  ): Promise<void>;
}
