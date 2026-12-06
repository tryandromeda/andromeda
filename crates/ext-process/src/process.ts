// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Signal type definition
type Signal =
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

// Internal signal listener storage
const signalListeners: Map<Signal, Set<() => void>> = new Map();

const process = {
  /**
   * The arguments passed to the script: everything after its path on
   * `andromeda run`.
   */
  args: __andromeda__.internal_get_args(),

  /** The Andromeda runtime version from Cargo.toml. */
  version: __andromeda__.internal_get_version() as string,

  /** Locate the executable running this process. */
  execPath(): string {
    return __andromeda__.internal_get_exec_path() as string;
  },

  /**
   * The cwd function returns the current working directory as an absolute path.
   *
   * @example
   * ```ts
   * console.log(cwd());
   * ```
   */
  cwd(): string {
    const result = __andromeda__.internal_get_cwd() as string;
    if (result.startsWith("Error:")) {
      throw new Error(result);
    }
    return result;
  },

  /**
   * The `exit` function exits the program with an optional exit code.
   *
   * @example
   * ```ts
   * exit(0);
   * ```
   */
  exit(code?: number): void {
    __andromeda__.internal_exit(code || 0);
  },

  env: {
    /**
     * The `get` function gets the environment variable.
     *
     * @example
     * ```ts
     * const value = env.get("PATH");
     * console.log(value);
     * ```
     */
    get(key: string): string {
      return __andromeda__.internal_get_env(key);
    },

    /**
     * The `set` function sets the environment variable.
     *
     * @example
     * ```ts
     * env.set("HI", "Hello, World!");
     * ```
     */
    set(key: string, value: string): void {
      __andromeda__.internal_set_env(key, value);
    },

    /**
     * The `remove` function deletes the environment variable.
     *
     * @example
     * ```ts
     * env.delete("HI");
     * ```
     */
    remove(key: string): void {
      __andromeda__.internal_delete_env(key);
    }, /**
     * The `keys` function gets the environment variable keys.
     *
     * @example
     * ```ts
     * const keys = env.keys();
     * console.log(keys);
     * ```
     */
    keys(): string[] {
      return __andromeda__.internal_get_env_keys();
    },
  },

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
  addSignalListener(signal: Signal, handler: () => void): void {
    if (typeof handler !== "function") {
      throw new TypeError("Handler must be a function");
    }

    // Get or create the set of listeners for this signal
    let listeners = signalListeners.get(signal);
    if (!listeners) {
      listeners = new Set();
      signalListeners.set(signal, listeners);
    }

    // Add the handler to the set
    listeners.add(handler);

    // Register with the native signal handler (only once per signal type)
    if (listeners.size === 1) {
      const result = __andromeda__.internal_add_signal_listener(signal, () => {
        // Call all registered handlers for this signal
        const currentListeners = signalListeners.get(signal);
        if (currentListeners) {
          for (const listener of currentListeners) {
            try {
              listener();
            } catch (error) {
              console.error(`Error in signal handler for ${signal}:`, error);
            }
          }
        }
      });

      if (typeof result === "string") {
        throw new Error(result);
      }
    }
  },

  /**
   * Removes the given function as a listener of the given signal event.
   *
   * @example
   * ```ts
   * removeSignalListener("SIGTERM", myHandler);
   * ```
   */
  removeSignalListener(signal: Signal, handler: () => void): void {
    const listeners = signalListeners.get(signal);
    if (listeners) {
      listeners.delete(handler);

      // If no more listeners, unregister the native handler
      if (listeners.size === 0) {
        signalListeners.delete(signal);
        __andromeda__.internal_remove_signal_listener(signal, () => {});
      }
    }
  },
};

export const {
  args,
  version,
  execPath,
  cwd,
  exit,
  env,
  addSignalListener,
  removeSignalListener,
} = process;

export type { Signal };
