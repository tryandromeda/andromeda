// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  /**
   * The `internal_read_text_file` function reads a file from the file system.
   */
  export function internal_read_text_file(path: string): string;

  /**
   * The `internal_read_text_file_async` function asynchronously reads a file from the file system.
   */
  export function internal_read_text_file_async(path: string): Promise<string>;

  /**
   * The `internal_write_text_file` function writes a text file to the file system.
   */
  export function internal_write_text_file(path: string, data: string): void;

  /**
   * The `internal_write_text_file_async` function asynchronously writes a text file to the file system.
   */
  export function internal_write_text_file_async(
    path: string,
    data: string,
  ): Promise<string>;

  /**
   * The `internal_create_file` function creates a file in the file system.
   */
  export function internal_create_file(path: string): void;

  /**
   * The `internal_create_file_async` function asynchronously creates a file in the file system.
   */
  export function internal_create_file_async(path: string): Promise<string>;

  /**
   * The `internal_copy_file` function copies a file in the file system.
   */
  export function internal_copy_file(
    source: string,
    destination: string,
  ): void;

  /**
   * The `internal_copy_file_async` function asynchronously copies a file in the file system.
   */
  export function internal_copy_file_async(
    source: string,
    destination: string,
  ): Promise<string>;

  /**
   * The `internal_mk_dir` function creates a directory in the file system.
   */
  export function internal_mk_dir(path: string): void;

  /**
   * The `internal_mk_dir_all` function creates a directory and all its parent directories in the file system.
   */
  export function internal_mk_dir_all(path: string): void;

  /**
   * The `internal_mk_dir_async` function asynchronously creates a directory in the file system.
   */
  export function internal_mk_dir_async(path: string): Promise<void>;

  /**
   * The `internal_mk_dir_all_async` function asynchronously creates a directory and all its parent directories in the file system.
   */
  export function internal_mk_dir_all_async(path: string): Promise<void>;

  /**
   * The `internal_read_file` function reads a file as binary data from the file system.
   */
  export function internal_read_file(path: string): Uint8Array;

  /**
   * The `internal_read_file_async` function asynchronously reads a file as binary data from the file system.
   */
  export function internal_read_file_async(path: string): Promise<Uint8Array>;

  /**
   * The `internal_write_file` function writes binary data to a file in the file system.
   */
  export function internal_write_file(path: string, data: Uint8Array): void;

  /**
   * The `internal_write_file_async` function asynchronously writes binary data to a file in the file system.
   */
  export function internal_write_file_async(
    path: string,
    data: Uint8Array,
  ): Promise<string>;

  /**
   * The `internal_remove` function removes a file from the file system.
   */
  export function internal_remove(path: string): void;

  /**
   * The `internal_remove_async` function asynchronously removes a file from the file system.
   */
  export function internal_remove_async(path: string): Promise<string>;

  /**
   * The `internal_remove_all` function recursively removes a file or directory from the file system.
   */
  export function internal_remove_all(path: string): void;

  /**
   * The `internal_remove_all_async` function asynchronously removes a file or directory recursively from the file system.
   */
  export function internal_remove_all_async(path: string): Promise<void>;

  /**
   * The `internal_rename` function renames/moves a file or directory in the file system.
   */
  export function internal_rename(oldPath: string, newPath: string): void;

  /**
   * The `internal_rename_async` function asynchronously renames/moves a file or directory in the file system.
   */
  export function internal_rename_async(
    oldPath: string,
    newPath: string,
  ): Promise<void>;

  /**
   * The `internal_exists` function checks if a file or directory exists in the file system.
   */
  export function internal_exists(path: string): boolean;

  /**
   * The `internal_exists_async` function asynchronously checks if a file or directory exists in the file system.
   */
  export function internal_exists_async(path: string): Promise<boolean>;

  /**
   * The `internal_truncate` function truncates a file to a specified length.
   */
  export function internal_truncate(path: string, length: number): void;

  /**
   * The `internal_chmod` function changes the permissions of a file or directory.
   */
  export function internal_chmod(path: string, mode: number): void;

  /**
   * The `internal_symlink` function creates a symbolic link.
   */
  export function internal_symlink(target: string, linkPath: string): void;

  /**
   * The `internal_read_link` function reads the target of a symbolic link.
   */
  export function internal_read_link(path: string): string;

  /**
   * The `internal_real_path` function resolves the absolute path of a file, resolving symbolic links.
   */
  export function internal_real_path(path: string): string;

  /**
   * The `internal_read_dir` function reads the contents of a directory.
   */
  export function internal_read_dir(
    path: string,
  ): Array<
    { name: string; isFile: boolean; isDirectory: boolean; isSymlink: boolean; }
  >;

  /**
   * The `internal_stat` function gets information about a file or directory.
   */
  export function internal_stat(path: string): {
    isFile: boolean;
    isDirectory: boolean;
    isSymlink: boolean;
    size: number;
    modified: number;
    accessed: number;
    created: number;
    mode: number;
  };

  /**
   * The `internal_lstat` function gets information about a file or directory without following symbolic links.
   */
  export function internal_lstat(path: string): {
    isFile: boolean;
    isDirectory: boolean;
    isSymlink: boolean;
    size: number;
    modified: number;
    accessed: number;
    created: number;
    mode: number;
  };

  /**
   * The `internal_open_file` function opens a file and returns a file descriptor.
   */
  export function internal_open_file(path: string, mode: string): number;
}
