// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare module "andromeda:process" {
  export function execPath(): string;
  export function cwd(): string;

  /**
   * The arguments passed to the script (everything after its path on
   * `andromeda run`).
   */
  export const args: string[];

  /** The Andromeda runtime version. */
  export const version: string;

  /**
   * exit exits the program with an optional exit code.
   *
   * @example
   * ```ts
   * exit(0);
   * ```
   */
  export function exit(code?: number): void;

  /**
   * env namespace for environment variables.
   */
  export namespace env {
    /**
     * get returns the value of an environment variable.
     *
     * @example
     * ```ts
     * const value = env.get("HOME");
     * console.log(value);
     * ```
     */
    function get(key: string): string;

    /**
     * set sets the value of an environment variable.
     *
     * @example
     * ```ts
     * env.set("HOME", "/home/user");
     * ```
     */
    function set(key: string, value: string): void;

    /**
     * remove deletes an environment variable.
     *
     * @example
     * ```ts
     * env.remove("HOME");
     * ```
     */
    function remove(key: string): void;

    /**
     * keys returns the keys of all environment variables.
     *
     * @example
     * ```ts     * const keys = env.keys();
     * console.log(keys);
     * ```
     */
    function keys(): string[];
  }

  // Signal handling types
  export type Signal =
    | "SIGABRT"
    | "SIGALRM"
    | "SIGBREAK"
    | "SIGBUS"
    | "SIGCHLD"
    | "SIGCONT"
    | "SIGEMT"
    | "SIGFPE"
    | "SIGHUP"
    | "SIGILL"
    | "SIGINFO"
    | "SIGINT"
    | "SIGIO"
    | "SIGPOLL"
    | "SIGUNUSED"
    | "SIGKILL"
    | "SIGPIPE"
    | "SIGPROF"
    | "SIGPWR"
    | "SIGQUIT"
    | "SIGSEGV"
    | "SIGSTKFLT"
    | "SIGSTOP"
    | "SIGSYS"
    | "SIGTERM"
    | "SIGTRAP"
    | "SIGTSTP"
    | "SIGTTIN"
    | "SIGTTOU"
    | "SIGURG"
    | "SIGUSR1"
    | "SIGUSR2"
    | "SIGVTALRM"
    | "SIGWINCH"
    | "SIGXCPU"
    | "SIGXFSZ";

  /**
   * Registers the given function as a listener of the given signal event.
   *
   * @example
   * ```ts
   * addSignalListener(
   *   "SIGTERM",
   *   () => {
   *     console.log("SIGTERM!")
   *   }
   * );
   * ```
   *
   * On Windows only "SIGINT" (Ctrl+C) and "SIGBREAK" (Ctrl+Break) are supported.
   */
  export function addSignalListener(signal: Signal, handler: () => void): void;

  /**
   * Removes the given function as a listener of the given signal event.
   *
   * @example
   * ```ts
   * removeSignalListener("SIGTERM", myHandler);
   * ```
   */
  export function removeSignalListener(signal: Signal, handler: () => void): void;
}
