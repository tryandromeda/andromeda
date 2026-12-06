// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare module "andromeda:tty" {
  /**
   * Standard input: line reads, raw byte reads, and raw
   * mode for interactive (full-screen) programs.
   */
  export namespace stdin {
    /**
     * readLine reads a line from standard input.
     *
     * @example
     * ```ts
     * const name = stdin.readLine();
     * console.log(`Hello, ${name}!`);
     * ```
     */
    function readLine(): string;
    /**
     * Reads up to `p.length` bytes into `p`; resolves with how many were
     * read, or null at end of input. In raw mode each keypress arrives as
     * soon as it's typed.
     */
    function read(p: Uint8Array): Promise<number | null>;
    /** Standard input as a byte stream. Cancelling it abandons a pending read. */
    const readable: ReadableStream<Uint8Array>;
    /**
     * Turns raw mode on or off: keys arrive one at a time, unechoed and
     * unprocessed. With `cbreak`, Ctrl+C still raises SIGINT. The terminal
     * is restored when the process exits, however it exits.
     */
    function setRaw(mode: boolean, options?: { cbreak?: boolean }): void;
    /** Whether stdin is a terminal. */
    function isTerminal(): boolean;
  }

  /**
   * stdout namespace for writing to standard output.
   */
  export namespace stdout {
    /**
     * write writes a string, or bytes (flushed immediately), to standard output.
     *
     * @example
     * ```ts
     * stdout.write("Hello, World!");
     * ```
     */
    function write(message: string | Uint8Array): void;
    /** Writes a line. */
    function writeLine(message: string): void;
    /** Writes bytes and flushes; returns how many were written. */
    function writeSync(p: Uint8Array): number;
    /** Whether stdout is a terminal. */
    function isTerminal(): boolean;
  }

  /** Standard error. */
  export namespace stderr {
    /** Writes bytes and flushes; returns how many were written. */
    function writeSync(p: Uint8Array): number;
    /** Whether stderr is a terminal. */
    function isTerminal(): boolean;
  }

  /**
   * The terminal's size. Throws if no standard
   * stream is a terminal. Listen for "SIGWINCH" to hear about resizes.
   *
   * @example
   * ```ts
   * const { columns, rows } = consoleSize();
   * addSignalListener("SIGWINCH", () => console.log(consoleSize()));
   * ```
   */
  export function consoleSize(): { columns: number; rows: number };
}
