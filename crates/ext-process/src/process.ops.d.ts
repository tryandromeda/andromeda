// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  export function internal_get_exec_path(): string;

  /**
   * The `internal_exit` function exits the program with an optional exit code.
   */
  export function internal_exit(code: number): void;

  /**
   * Reads the arguments provided by the host.
   */
  export function internal_get_args(): string[];

  /**
   * The `internal_get_env` function to get the environment variable.
   */
  export function internal_get_env(key: string): string;

  /**
   * The `internal_set_env` function to set the environment variable.
   */
  export function internal_set_env(key: string, value: string): void;

  /**
   * The `internal_delete_env` function to delete the environment variable.
   */
  export function internal_delete_env(key: string): void;

  /**
   * The `internal_get_env_keys` function to get the environment variable keys.
   */
  export function internal_get_env_keys(): string[];

  export function internal_get_version(): string;

  /**
   * The `internal_add_signal_listener` function adds a signal listener for the specified signal.
   * The signal can be a string like "SIGINT", "SIGTERM", etc.
   */
  export function internal_add_signal_listener(
    signal: string,
    handler: () => void,
  ): string | void;

  /**
   * The `internal_remove_signal_listener` function removes a signal listener for the specified signal.
   * The signal can be a string like "SIGINT", "SIGTERM", etc.
   */
  export function internal_remove_signal_listener(
    signal: string,
    handler: () => void,
  ): string | void;

  // localStorage operations
}
