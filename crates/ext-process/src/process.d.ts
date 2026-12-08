// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Auto-generated from Rust native module. Do not edit by hand.

declare module "andromeda:process" {
  export const args: string[];
  export const version: string;
  export type Signal = "SIGABRT" | "SIGALRM" | "SIGBREAK" | "SIGBUS" | "SIGCHLD" | "SIGCONT" | "SIGEMT" | "SIGFPE" | "SIGHUP" | "SIGILL" | "SIGINFO" | "SIGINT" | "SIGIO" | "SIGPOLL" | "SIGUNUSED" | "SIGKILL" | "SIGPIPE" | "SIGPROF" | "SIGPWR" | "SIGQUIT" | "SIGSEGV" | "SIGSTKFLT" | "SIGSTOP" | "SIGSYS" | "SIGTERM" | "SIGTRAP" | "SIGTSTP" | "SIGTTIN" | "SIGTTOU" | "SIGURG" | "SIGUSR1" | "SIGUSR2" | "SIGVTALRM" | "SIGWINCH" | "SIGXCPU" | "SIGXFSZ";
  export namespace env {
    function get(key: string): string | undefined;
    function set(key: string, value: string): void;
    function remove(key: string): void;
    function keys(): string[];
  }

  /** Locate the executable running this process. */
  export function execPath(): string;

  /** Return the current working directory as an absolute path. */
  export function cwd(): string;

  /** Exit the program with an optional exit code. */
  export function exit(code?: number): void;

  /** Register a listener for the given OS signal. */
  export function addSignalListener(signalName: Signal, handler: () => void): void;

  /** Remove a previously registered signal listener. */
  export function removeSignalListener(signalName: Signal, handler: () => void): void;
}
