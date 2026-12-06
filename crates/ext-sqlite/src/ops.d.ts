// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  /**
   * The `sqlite_database_sync_constructor` function initializes a new SQLite database.
   */
  export function sqlite_database_sync_constructor(
    filename: string,
    options?: DatabaseSyncOptions,
  ): number;

  /**
   * The `sqlite_database_sync_close` function closes a SQLite database.
   */
  export function sqlite_database_sync_close(dbId: number): void;

  /**
   * The `sqlite_database_sync_enable_load_extension` function enables or disables extension loading.
   */
  export function sqlite_database_sync_enable_load_extension(
    dbId: number,
    enabled: boolean,
  ): void;

  /**
   * The `sqlite_database_sync_exec` function executes SQL on a database.
   */
  export function sqlite_database_sync_exec(dbId: number, sql: string): void;

  /**
   * The `sqlite_database_sync_function` function registers a custom function with SQLite.
   */
  export function sqlite_database_sync_function(
    dbId: number,
    name: string,
    // deno-lint-ignore no-explicit-any
    fn: any,
    options?: FunctionOptions,
  ): void;

  /**
   * The `sqlite_database_sync_load_extension` function loads an extension into SQLite.
   */
  export function sqlite_database_sync_load_extension(
    dbId: number,
    path: string,
    entryPoint?: string,
  ): void;

  /**
   * The `sqlite_database_sync_open` function opens a SQLite database.
   */
  export function sqlite_database_sync_open(
    dbId: number,
    filename: string,
    options?: DatabaseSyncOptions,
  ): void;

  /**
   * The `sqlite_database_sync_prepare` function prepares a SQL statement.
   */
  export function sqlite_database_sync_prepare(
    dbId: number,
    sql: string,
  ): number;

  /**
   * The `sqlite_statement_sync_all` function executes a statement and returns all rows.
   */
  export function sqlite_statement_sync_all(
    dbId: number,
    stmtId: number,
    ...params: SQLInputValue[]
  ): unknown[];

  /**
   * The `sqlite_statement_sync_expanded_sql` function returns the expanded SQL of a prepared statement.
   */
  export function sqlite_statement_sync_expanded_sql(stmtId: number): string;

  /**
   * The `sqlite_statement_sync_get` function executes a statement and returns the first row.
   */
  export function sqlite_statement_sync_get(
    dbId: number,
    stmtId: number,
    ...params: SQLInputValue[]
  ): unknown;

  /**
   * The `sqlite_statement_sync_iterate` function executes a statement and returns an iterator of rows.
   */
  export function sqlite_statement_sync_iterate(
    dbId: number,
    stmtId: number,
    ...params: SQLInputValue[]
  ): unknown[];

  /**
   * The `sqlite_statement_sync_run` function executes a statement that modifies the database.
   */
  export function sqlite_statement_sync_run(
    dbId: number,
    stmtId: number,
    ...params: SQLInputValue[]
  ): unknown;

  /**
   * The `sqlite_statement_sync_set_allow_bare_named_parameters` function configures named parameter handling.
   */
  export function sqlite_statement_sync_set_allow_bare_named_parameters(
    stmtId: number,
    allowBare: boolean,
  ): void;

  /**
   * The `sqlite_statement_sync_set_read_bigints` function configures bigint return handling.
   */
  export function sqlite_statement_sync_set_read_bigints(
    stmtId: number,
    readBigInts: boolean,
  ): void;

  /**
   * The `sqlite_statement_sync_source_sql` function returns the original SQL of a prepared statement.
   */
  export function sqlite_statement_sync_source_sql(stmtId: number): string;

  /**
   * The `sqlite_statement_sync_finalize` function finalizes a prepared statement.
   */
  export function sqlite_statement_sync_finalize(stmtId: number): void;
}
