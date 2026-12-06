// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  /**
   *  The `internal_print` function to log messages to the console.
   */
  export function internal_print(message: string): void;

  /**
   * The `internal_print_err` function to log error messages to the console.
   */
  export function internal_print_err(message: string): void;

  /**
   * Reads a single line from stdin, returning null on EOF.
   */
  export function internal_read_line(): string | null;

  /**
   * The `clear_console` function clears the console.
   */
  export function clear_console(): void;

  /**
   * The `get_stack_trace` function returns the current stack trace.
   */
  export function get_stack_trace(): string;

  /**
   * The `time_start` function starts a timer with the given label.
   * Returns a warning message if timer already exists, undefined otherwise.
   */
  export function time_start(label?: string): string | undefined;

  /**
   * The `time_log` function logs the current time for a timer.
   */
  export function time_log(label: string, data?: string): string;

  /**
   * The `time_end` function ends a timer and returns the elapsed time.
   */
  export function time_end(label?: string): string;

  /**
   * The `count` function increments a counter for the given label.
   */
  export function count(label?: string): string;

  /**
   * The `count_reset` function resets a counter for the given label.
   */
  export function count_reset(label?: string): string;

  /**
   * The `group_start` function starts a console group.
   */
  export function group_start(label?: string): string;

  /**
   * The `group_end` function ends a console group.
   */
  export function group_end(): void;

  /**
   * The `internal_css_to_ansi` function converts CSS styling to ANSI escape codes.
   */
  export function internal_css_to_ansi(cssText: string): string;

  /**
   * The `get_group_indent` function returns the current console group indentation level.
   */
  export function get_group_indent(): number;
}
