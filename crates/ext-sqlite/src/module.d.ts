// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Auto-generated from Rust native module. Do not edit by hand.

declare module "andromeda:sqlite" {
  export type SQLInputValue = null | number | bigint | string | Uint8Array;
  export type SQLOutputValue = null | number | bigint | string | Uint8Array;

  export interface DatabaseSyncOptions {
    readonly open?: boolean;
    readonly readOnly?: boolean;
    readonly allowExtension?: boolean;
    readonly enableForeignKeyConstraints?: boolean;
    readonly enableDoubleQuotedStringLiterals?: boolean;
  }

  export interface StatementResultingChanges {
    readonly changes: number;
    readonly lastInsertRowid: number | bigint;
  }

  export const Database: typeof DatabaseSync;

  export const constants: {
    readonly SQLITE_CHANGESET_ABORT: 2;
    readonly SQLITE_CHANGESET_CONFLICT: 3;
    readonly SQLITE_CHANGESET_DATA: 4;
    readonly SQLITE_CHANGESET_FOREIGN_KEY: 5;
    readonly SQLITE_CHANGESET_NOTFOUND: 1;
    readonly SQLITE_CHANGESET_OMIT: 0;
    readonly SQLITE_CHANGESET_REPLACE: 1;
  };

  /** A synchronous SQLite database connection. */
  export class DatabaseSync {
    /** Opens or creates a SQLite database at `filename` (or `:memory:`). */
    constructor(filename: string, options?: DatabaseSyncOptions);
    /** Executes one or more SQL statements without returning rows. */
    exec(sql: string): void;
    /** Compiles a SQL query into a reusable `StatementSync`. */
    prepare(sql: string): StatementSync;
    /** Closes the database connection. */
    close(): void;
    /** Opens or re-opens the database connection at `filename`. */
    open(filename: string, options?: DatabaseSyncOptions): void;
    /** Enables or disables loading of SQLite extensions. */
    enableLoadExtension(enabled: boolean): void;
    /** Loads a SQLite extension library. */
    loadExtension(path: string, entryPoint?: string): void;
    /** Applies a SQLite changeset (not yet implemented). */
    applyChangeset(changeset: Uint8Array, options?: unknown): void;
    /** Creates a SQLite session (not yet implemented). */
    createSession(options?: unknown): unknown;
    /** Registers a user-defined SQL function. */
    function(name: string, fn: (...args: SQLInputValue[]) => SQLOutputValue, options?: unknown): void;
  }

  /** A prepared SQL statement bound to a `DatabaseSync`. */
  export class StatementSync {
    /** Executes the statement and returns all resulting rows as objects. */
    all(): Record<string, SQLOutputValue>[];
    /** Executes the statement and returns the first resulting row or undefined. */
    get(): Record<string, SQLOutputValue> | undefined;
    /** Executes the statement and returns an iterator over the resulting rows. */
    iterate(): IterableIterator<Record<string, SQLOutputValue>>;
    /** Executes the statement and returns the number of changes and last insert rowid. */
    run(): StatementResultingChanges;
    /** Configures whether bare named parameters are accepted. */
    setAllowBareNamedParameters(allowBare: boolean): this;
    /** Configures whether integer columns are returned as BigInt values. */
    setReadBigInts(readBigInts: boolean): this;
    /** Marks the statement as finalized so further execution fails. */
    finalize(): void;
    /** Returns the expanded SQL text for this statement. */
    readonly expandedSQL: string;
    /** Returns the original SQL text used to prepare this statement. */
    readonly sourceSQL: string;
  }
}
