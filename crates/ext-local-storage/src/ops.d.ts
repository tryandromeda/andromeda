// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  /**
   * The `localStorage_length` function returns the number of items in localStorage.
   */
  export function localStorage_length(): number;

  /**
   * The `localStorage_key` function returns the key at the specified index in localStorage.
   */
  export function localStorage_key(index: number): string | null;

  /**
   * The `localStorage_getItem` function retrieves an item from localStorage by key.
   */
  export function localStorage_getItem(key: string): string | null;

  /**
   * The `localStorage_setItem` function stores an item in localStorage with the specified key and value.
   */
  export function localStorage_setItem(key: string, value: string): void;

  /**
   * The `localStorage_removeItem` function removes an item from localStorage by key.
   */
  export function localStorage_removeItem(key: string): void;

  /**
   * The `localStorage_clear` function removes all items from localStorage.
   */
  export function localStorage_clear(): void;

  /**
   * The `localStorage_keys` function returns an array of all keys in localStorage.
   */
  export function localStorage_keys(): string[];

  // sessionStorage operations
  /**
   * The `sessionStorage_length` function returns the number of items in sessionStorage.
   */
  export function sessionStorage_length(): number;

  /**
   * The `sessionStorage_key` function returns the key at the specified index in sessionStorage.
   */
  export function sessionStorage_key(index: number): string | null;

  /**
   * The `sessionStorage_getItem` function retrieves an item from sessionStorage by key.
   */
  export function sessionStorage_getItem(key: string): string | null;

  /**
   * The `sessionStorage_setItem` function stores an item in sessionStorage with the specified key and value.
   */
  export function sessionStorage_setItem(key: string, value: string): void;

  /**
   * The `sessionStorage_removeItem` function removes an item from sessionStorage by key.
   */
  export function sessionStorage_removeItem(key: string): void;

  /**
   * The `sessionStorage_clear` function removes all items from sessionStorage.
   */
  export function sessionStorage_clear(): void;

  /**
   * The `sessionStorage_keys` function returns an array of all keys in sessionStorage.
   */
  export function sessionStorage_keys(): string[];

  /**
   * Creates a new storage instance.
   */
  export function storage_new(persistent: boolean): boolean;

  /**
   * Deletes the storage instance.
   */
  export function storage_delete(storageType: boolean): boolean;

  /**
   * Returns the number of items in the storage.
   */
  export function storage_length(storageType: boolean): number;

  /**
   * Returns the key at the specified index in the storage.
   */
  export function storage_key(
    storageType: boolean,
    index: number,
  ): string | null;

  /**
   * Retrieves an item from the storage.
   */
  export function storage_getItem(
    storageType: boolean,
    key: string,
  ): string | null;

  /**
   * Stores an item in the storage.
   */
  export function storage_setItem(
    storageType: boolean,
    key: string,
    value: string,
  ): void;

  /**
   * Removes an item from the storage.
   */
  export function storage_removeItem(storageType: boolean, key: string): void;

  /**
   * Clears the storage.
   */
  export function storage_clear(storageType: boolean): void;

  /**
   * Returns an array of all keys in the storage.
   */
  export function storage_iterate_keys(storageType: boolean): string[];
}
