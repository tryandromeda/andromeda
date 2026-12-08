// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Auto-generated from Rust native module. Do not edit by hand.

declare module "andromeda:tty" {
  export interface ConsoleSize {
    columns: number;
    rows: number;
  }
  export const stdin: {
    readLine(): string;
    read(p: Uint8Array): Promise<number | null>;
    setRaw(mode: boolean, options?: { cbreak?: boolean }): void;
    isTerminal(): boolean;
  };
  export const stdout: {
    write(message: string | Uint8Array): void;
    writeLine(message: string): void;
    writeSync(p: Uint8Array): number;
    isTerminal(): boolean;
  };
  export const stderr: {
    writeSync(p: Uint8Array): number;
    isTerminal(): boolean;
  };

  /** Returns the terminal dimensions in columns and rows. */
  export function consoleSize(): ConsoleSize;
}
