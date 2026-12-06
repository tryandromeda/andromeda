// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare module "andromeda:fs" {
  /**
   * readTextFileSync reads a text file from the file system.
   *
   * @example
   * ```ts
   * const data = readTextFileSync("hello.txt");
   * console.log(data);
   * ```
   */
  export function readTextFileSync(path: string): string;

  /**
   * readTextFile asynchronously reads a text file from the file system.
   *
   * @example
   * ```ts
   * const data = await readTextFile("hello.txt");
   * console.log(data);
   * ```
   */
  export function readTextFile(path: string): Promise<string>;

  /**
   * writeTextFileSync writes a text file to the file system.
   *
   * @example
   * ```ts
   * writeTextFileSync("hello.txt", "Hello, World!");
   * ```
   */
  export function writeTextFileSync(path: string, data: string): void;

  /**
   * writeTextFile asynchronously writes a text file to the file system.
   *
   * @example
   * ```ts
   * await writeTextFile("hello.txt", "Hello, World!");
   * ```
   */
  export function writeTextFile(path: string, data: string): Promise<void>;

  // Binary file operations
  /**
   * readFileSync reads a binary file from the file system.
   *
   * @example
   * ```ts
   * const data = readFileSync("image.png");
   * console.log(data);
   * ```
   */
  export function readFileSync(path: string): Uint8Array;

  /**
   * readFile asynchronously reads a binary file from the file system.
   *
   * @example
   * ```ts
   * const data = await readFile("image.png");
   * console.log(data);
   * ```
   */
  export function readFile(path: string): Promise<Uint8Array>;

  /**
   * writeFileSync writes binary data to a file in the file system.
   *
   * @example
   * ```ts
   * const data = new Uint8Array([72, 101, 108, 108, 111]);
   * writeFileSync("data.bin", data);
   * ```
   */
  export function writeFileSync(path: string, data: Uint8Array): void;

  /**
   * writeFile asynchronously writes binary data to a file in the file system.
   *
   * @example
   * ```ts
   * const data = new Uint8Array([72, 101, 108, 108, 111]);
   * await writeFile("data.bin", data);
   * ```
   */
  export function writeFile(path: string, data: Uint8Array): Promise<void>;

  // Async file operations
  /**
   * create asynchronously creates a new empty file in the file system.
   *
   * @example
   * ```ts
   * await create("hello.txt");
   * ```
   */
  export function create(path: string): Promise<FsFile>;

  /**
   * copyFile asynchronously copies a file in the file system.
   *
   * @example
   * ```ts
   * await copyFile("hello.txt", "world.txt");
   * ```
   */
  export function copyFile(source: string, destination: string): Promise<void>;

  /**
   * remove asynchronously removes a file from the file system.
   *
   * @example
   * ```ts
   * await remove("hello.txt");
   * ```
   */
  export function remove(
    path: string,
    options?: { recursive?: boolean },
  ): Promise<void>;

  // Sync file operations
  /**
   * createSync creates a new empty file in the file system.
   *
   * @example
   * ```ts
   * createSync("hello.txt");
   * ```
   */
  export function createSync(path: string): FsFile;

  /**
   * copyFileSync copies a file in the file system.
   *
   * @example
   * ```ts
   * copyFileSync("hello.txt", "world.txt");
   * ```
   */
  export function copyFileSync(source: string, destination: string): void;

  /**
   * removeSync removes a file from the file system.
   *
   * @example
   * ```ts
   * removeSync("hello.txt");
   * ```
   */
  export function removeSync(path: string, options?: { recursive?: boolean }): void;

  /**
   * removeAllSync recursively removes a file or directory from the file system.
   *
   * @example
   * ```ts
   * removeAllSync("my_directory");
   * ```
   */
  export function removeAllSync(path: string): void;

  /**
   * removeAll asynchronously removes a file or directory recursively from the file system.
   *
   * @example
   * ```ts
   * await removeAll("my_directory");
   * ```
   */
  export function removeAll(path: string): Promise<void>;

  /**
   * renameSync renames/moves a file or directory in the file system.
   *
   * @example
   * ```ts
   * renameSync("old_name.txt", "new_name.txt");
   * ```
   */
  export function renameSync(oldPath: string, newPath: string): void;

  /**
   * rename asynchronously renames/moves a file or directory in the file system.
   *
   * @example
   * ```ts
   * await rename("old_name.txt", "new_name.txt");
   * ```
   */
  export function rename(oldPath: string, newPath: string): Promise<void>;

  /**
   * existsSync checks if a file or directory exists in the file system.
   *
   * @example
   * ```ts
   * if (existsSync("hello.txt")) {
   *   console.log("File exists!");
   * }
   * ```
   */
  export function existsSync(path: string): boolean;

  /**
   * exists asynchronously checks if a file or directory exists in the file system.
   *
   * @example
   * ```ts
   * if (await exists("hello.txt")) {
   *   console.log("File exists!");
   * }
   * ```
   */
  export function exists(path: string): Promise<boolean>;

  /**
   * truncateSync truncates a file to a specified length.
   *
   * @example
   * ```ts
   * truncateSync("hello.txt", 100);
   * ```
   */
  export function truncateSync(path: string, len?: number): void;

  /**
   * chmodSync changes the permissions of a file or directory.
   *
   * @example
   * ```ts
   * chmodSync("hello.txt", 0o644);
   * ```
   */
  export function chmodSync(path: string, mode: number): void;

  /**
   * openSync opens a file and returns a file descriptor.
   *
   * @example
   * ```ts
   * const fd = openSync("hello.txt", "r");
   * console.log("File descriptor:", fd);
   * ```
   */
  export function openSync(path: string, options?: OpenOptions | string): FsFile;

  // Directory operations
  /**
   * mkdirSync creates a directory in the file system.
   *
   * @example
   * ```ts
   * mkdirSync("hello");
   * ```
   */
  export function mkdirSync(
    path: string,
    options?: { recursive?: boolean; mode?: number },
  ): void;

  /**
   * mkdir asynchronously creates a directory in the file system.
   *
   * @example
   * ```ts
   * await mkdir("hello");
   * ```
   */
  export function mkdir(
    path: string,
    options?: { recursive?: boolean; mode?: number },
  ): Promise<void>;

  /**
   * mkdirAllSync creates a directory and all its parent directories.
   *
   * @example
   * ```ts
   * mkdirAllSync("path/to/deep/directory");
   * ```
   */
  export function mkdirAllSync(path: string): void;

  /**
   * mkdirAll asynchronously creates a directory and all its parent directories.
   *
   * @example
   * ```ts
   * await mkdirAll("path/to/deep/directory");
   * ```
   */
  export function mkdirAll(path: string): Promise<void>;

  /** Where `seek` counts from. */
  export enum SeekMode {
    Start = 0,
    Current = 1,
    End = 2,
  }

  /** Options for `open`. With none, a file opens for reading. */
  export interface OpenOptions {
    read?: boolean;
    write?: boolean;
    append?: boolean;
    truncate?: boolean;
    create?: boolean;
    createNew?: boolean;
    /** Permissions for a newly created file (Unix), e.g. 0o644. */
    mode?: number;
  }

  /** Information about a file. */
  export interface FileInfo {
    isFile: boolean;
    isDirectory: boolean;
    isSymlink: boolean;
    size: number;
    mtime: Date | null;
    atime: Date | null;
    birthtime: Date | null;
    ctime: Date | null;
    dev: number;
    ino: number | null;
    mode: number | null;
    nlink: number | null;
    uid: number | null;
    gid: number | null;
    rdev: number | null;
    blksize: number | null;
    blocks: number | null;
    isBlockDevice: boolean | null;
    isCharDevice: boolean | null;
    isFifo: boolean | null;
    isSocket: boolean | null;
  }

  /** A directory entry. */
  export interface DirEntry {
    name: string;
    isFile: boolean;
    isDirectory: boolean;
    isSymlink: boolean;
  }

  /** An open file. */
  export class FsFile {
    private constructor();
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<Uint8Array>;
    /** Bytes read into `p`, or null at end of file. */
    read(p: Uint8Array): Promise<number | null>;
    readSync(p: Uint8Array): number | null;
    write(p: Uint8Array): Promise<number>;
    writeSync(p: Uint8Array): number;
    /** Resolves with the new position from the start of the file. */
    seek(offset: number | bigint, whence: SeekMode): Promise<number>;
    seekSync(offset: number | bigint, whence: SeekMode): number;
    stat(): Promise<FileInfo>;
    statSync(): FileInfo;
    truncate(len?: number): Promise<void>;
    truncateSync(len?: number): void;
    sync(): Promise<void>;
    syncSync(): void;
    syncData(): Promise<void>;
    syncDataSync(): void;
    utime(atime: number | Date, mtime: number | Date): Promise<void>;
    utimeSync(atime: number | Date, mtime: number | Date): void;
    close(): void;
  }

  /** Error classes thrown by filesystem and network APIs. */
  export namespace errors {
    class AddrInUse extends Error {}
    class AddrNotAvailable extends Error {}
    class AlreadyExists extends Error {}
    class BadResource extends Error {}
    class BrokenPipe extends Error {}
    class Busy extends Error {}
    class ConnectionAborted extends Error {}
    class ConnectionRefused extends Error {}
    class ConnectionReset extends Error {}
    class FilesystemLoop extends Error {}
    class Http extends Error {}
    class Interrupted extends Error {}
    class InvalidData extends Error {}
    class IsADirectory extends Error {}
    class NetworkUnreachable extends Error {}
    class NotADirectory extends Error {}
    class NotCapable extends Error {}
    class NotConnected extends Error {}
    class NotFound extends Error {}
    class NotSupported extends Error {}
    class PermissionDenied extends Error {}
    class TimedOut extends Error {}
    class UnexpectedEof extends Error {}
    class WouldBlock extends Error {}
    class WriteZero extends Error {}
  }

  /** Opens a file. */
  export function open(path: string, options?: OpenOptions): Promise<FsFile>;
  /** Information about a file (following symlinks). */
  export function stat(path: string): Promise<FileInfo>;
  export function statSync(path: string): FileInfo;
  /** Information about a file without following a symlink. */
  export function lstat(path: string): Promise<FileInfo>;
  export function lstatSync(path: string): FileInfo;
  /** A directory's entries. */
  export function readDir(path: string): AsyncIterable<DirEntry>;
  export function readDirSync(path: string): DirEntry[];
  export function chmod(path: string, mode: number): Promise<void>;
  /** Sets access and modification times (seconds since the epoch, or Dates). */
  export function utime(
    path: string,
    atime: number | Date,
    mtime: number | Date,
  ): Promise<void>;
  export function utimeSync(
    path: string,
    atime: number | Date,
    mtime: number | Date,
  ): void;
  /** Creates a symbolic link at `newpath` pointing to `oldpath`. */
  export function symlink(
    oldpath: string,
    newpath: string,
    options?: { type: "file" | "dir" },
  ): Promise<void>;
  export function symlinkSync(
    oldpath: string,
    newpath: string,
    options?: { type: "file" | "dir" },
  ): void;
  export function readLink(path: string): Promise<string>;
  export function readLinkSync(path: string): string;
  /** The absolute path with symlinks resolved. */
  export function realPath(path: string): Promise<string>;
  export function realPathSync(path: string): string;
  export function truncate(path: string, len?: number): Promise<void>;
}
