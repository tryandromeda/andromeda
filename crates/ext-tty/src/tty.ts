// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { exactBytes, ioError } from "andromeda-internal:io";

const terminal = {
  /**
   * Standard input: line reads, raw byte reads, and raw
   * mode for interactive programs.
   *
   * @example
   * ```ts
   * stdin.setRaw(true);
   * const key = new Uint8Array(16);
   * const n = await stdin.read(key); // one keypress (or paste)
   * stdin.setRaw(false);
   * ```
   */
  stdin: {
    /** Reads one line (blocking), without the newline. */
    readLine(): string {
      return __andromeda__.tty_read_line();
    },

    /**
     * Reads up to `p.length` bytes into `p`. Resolves with how many were
     * read, or null at end of input. In raw mode each keypress arrives as
     * soon as it's typed.
     */
    async read(p: Uint8Array): Promise<number | null> {
      if (p.length === 0) return 0;
      let chunk: Uint8Array;
      try {
        chunk = await __andromeda__.tty_stdin_read(p.length);
      } catch (error) {
        throw ioError(error);
      }
      if (chunk.length === 0) return null;
      p.set(chunk);
      return chunk.length;
    },

    /** Standard input as a byte stream. */
    get readable(): ReadableStream<Uint8Array> {
      let cancelled = false;
      return new ReadableStream<Uint8Array>({
        pull: async (controller) => {
          if (cancelled) return controller.close();
          const buffer = new Uint8Array(4096);
          const n = await terminal.stdin.read(buffer);
          if (n === null || cancelled) controller.close();
          else controller.enqueue(buffer.slice(0, n));
        },
        // Abandon the pending read so the program can exit without a keypress.
        // The flag stops another read from starting.
        cancel: () => {
          cancelled = true;
          __andromeda__.tty_stdin_cancel();
        },
      });
    },

    /**
     * Turns raw mode on or off: keys arrive one at a time, unechoed and
     * unprocessed. With `cbreak`, Ctrl+C still raises SIGINT. The terminal
     * is restored automatically when the process exits.
     */
    setRaw(mode: boolean, options: { cbreak?: boolean } = {}): void {
      try {
        __andromeda__.tty_set_raw(mode, options.cbreak === true);
      } catch (error) {
        throw ioError(error);
      }
    },

    /** Whether stdin is a terminal. */
    isTerminal(): boolean {
      return __andromeda__.tty_is_terminal(0);
    },
  },

  /** Standard output (plus the text helpers it always had). */
  stdout: {
    /** Writes text, or bytes (flushed immediately). */
    write(message: string | Uint8Array): void {
      __andromeda__.tty_write_bytes(1, message instanceof Uint8Array ? exactBytes(message) : message);
    },

    writeLine(message: string): void {
      terminal.stdout.write(message + "\n");
    },

    /** Writes bytes and flushes; returns how many were written. */
    writeSync(p: Uint8Array): number {
      return __andromeda__.tty_write_bytes(1, exactBytes(p));
    },

    /** Whether stdout is a terminal. */
    isTerminal(): boolean {
      return __andromeda__.tty_is_terminal(1);
    },
  },

  /** Standard error. */
  stderr: {
    /** Writes bytes and flushes; returns how many were written. */
    writeSync(p: Uint8Array): number {
      return __andromeda__.tty_write_bytes(2, exactBytes(p));
    },

    /** Whether stderr is a terminal. */
    isTerminal(): boolean {
      return __andromeda__.tty_is_terminal(2);
    },
  },

  /**
   * The terminal's size. Throws if no standard
   * stream is a terminal. Listen for "SIGWINCH" to hear about resizes.
   */
  consoleSize(): { columns: number; rows: number } {
    let size: string;
    try {
      size = __andromeda__.tty_console_size();
    } catch (error) {
      throw ioError(error);
    }
    const [columns, rows] = size.split(",").map(Number);
    return { columns, rows };
  },
};

export const {
  stdin,
  stdout,
  stderr,
  consoleSize,
} = terminal;
