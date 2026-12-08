// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Auto-generated from Rust native module. Do not edit by hand.

declare module "andromeda:fs" {
  export enum SeekMode {
    Start = 0,
    Current = 1,
    End = 2,
  }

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

  export interface DirEntry {
    name: string;
    isFile: boolean;
    isDirectory: boolean;
    isSymlink: boolean;
  }

  export interface OpenOptions {
    read?: boolean;
    write?: boolean;
    append?: boolean;
    truncate?: boolean;
    create?: boolean;
    createNew?: boolean;
    mode?: number;
  }

  export interface RemoveOptions {
    recursive?: boolean;
  }

  export interface MkdirOptions {
    recursive?: boolean;
    mode?: number;
  }

  export interface SymlinkOptions {
    type: "file" | "dir";
  }

  export const errors: Record<string, new (message?: string, options?: ErrorOptions) => Error>;

  /** An open file handle returned by `open` or `openSync`. */
  export class FsFile {
    /** Reads up to `p.length` bytes into `p`, resolving with bytes read or null at EOF. */
    read(p: Uint8Array): Promise<number | null>;
    /** Synchronously reads up to `p.length` bytes into `p`, returning bytes read or null at EOF. */
    readSync(p: Uint8Array): number | null;
    /** Writes bytes from `p`, resolving with the number of bytes written. */
    write(p: Uint8Array): Promise<number>;
    /** Synchronously writes bytes from `p`, returning the number of bytes written. */
    writeSync(p: Uint8Array): number;
    /** Moves the file cursor and resolves with the new position from the start. */
    seek(offset: number | bigint, whence: SeekMode): Promise<number>;
    /** Synchronously moves the file cursor and returns the new position from the start. */
    seekSync(offset: number | bigint, whence: SeekMode): number;
    /** Resolves with metadata about this open file. */
    stat(): Promise<FileInfo>;
    /** Synchronously returns metadata about this open file. */
    statSync(): FileInfo;
    /** Truncates or extends the file to `len` bytes. */
    truncate(len?: number): Promise<void>;
    /** Synchronously truncates or extends the file to `len` bytes. */
    truncateSync(len?: number): void;
    /** Flushes file data and metadata to disk. */
    sync(): Promise<void>;
    /** Synchronously flushes file data and metadata to disk. */
    syncSync(): void;
    /** Flushes file data to disk without flushing metadata. */
    syncData(): Promise<void>;
    /** Synchronously flushes file data to disk without flushing metadata. */
    syncDataSync(): void;
    /** Sets access and modification times on the open file. */
    utime(atime: number | Date, mtime: number | Date): Promise<void>;
    /** Synchronously sets access and modification times on the open file. */
    utimeSync(atime: number | Date, mtime: number | Date): void;
    /** Closes the file handle. */
    close(): void;
    /** Returns a ReadableStream over the file contents. */
    readonly readable: ReadableStream<Uint8Array>;
    /** Returns a WritableStream that writes chunks to the file. */
    readonly writable: WritableStream<Uint8Array>;
  }

  /** Synchronously reads a UTF-8 text file from the filesystem. */
  export function readTextFileSync(path: string): string;

  /** Asynchronously reads a UTF-8 text file from the filesystem. */
  export function readTextFile(path: string): Promise<string>;

  /** Synchronously writes text data to a file on the filesystem. */
  export function writeTextFileSync(path: string, data: string): void;

  /** Asynchronously writes text data to a file on the filesystem. */
  export function writeTextFile(path: string, data: string): Promise<void>;

  /** Synchronously reads binary data from a file. */
  export function readFileSync(path: string): Uint8Array;

  /** Asynchronously reads binary data from a file. */
  export function readFile(path: string): Promise<Uint8Array>;

  /** Synchronously writes binary data to a file. */
  export function writeFileSync(path: string, data: Uint8Array): void;

  /** Asynchronously writes binary data to a file. */
  export function writeFile(path: string, data: Uint8Array): Promise<void>;

  /** Synchronously opens a file and returns an `FsFile` handle. */
  export function openSync(path: string, options?: OpenOptions | string): FsFile;

  /** Asynchronously opens a file and resolves with an `FsFile` handle. */
  export function open(path: string, options?: OpenOptions | string): Promise<FsFile>;

  /** Synchronously creates or truncates a file and opens it for reading and writing. */
  export function createSync(path: string): FsFile;

  /** Asynchronously creates or truncates a file and opens it for reading and writing. */
  export function create(path: string): Promise<FsFile>;

  /** Synchronously copies a file from `source` to `destination`. */
  export function copyFileSync(source: string, destination: string): void;

  /** Asynchronously copies a file from `source` to `destination`. */
  export function copyFile(source: string, destination: string): Promise<void>;

  /** Synchronously removes a file or directory. */
  export function removeSync(path: string, options?: RemoveOptions): void;

  /** Asynchronously removes a file or directory. */
  export function remove(path: string, options?: RemoveOptions): Promise<void>;

  /** Synchronously removes a file or directory recursively. */
  export function removeAllSync(path: string): void;

  /** Asynchronously removes a file or directory recursively. */
  export function removeAll(path: string): Promise<void>;

  /** Synchronously renames a file or directory. */
  export function renameSync(oldPath: string, newPath: string): void;

  /** Asynchronously renames a file or directory. */
  export function rename(oldPath: string, newPath: string): Promise<void>;

  /** Synchronously checks whether a path exists on the filesystem. */
  export function existsSync(path: string): boolean;

  /** Asynchronously checks whether a path exists on the filesystem. */
  export function exists(path: string): Promise<boolean>;

  /** Synchronously truncates or extends a file to `len` bytes. */
  export function truncateSync(path: string, len?: number): void;

  /** Asynchronously truncates or extends a file to `len` bytes. */
  export function truncate(path: string, len?: number): Promise<void>;

  /** Synchronously changes a file's permission bits. */
  export function chmodSync(path: string, mode: number): void;

  /** Asynchronously changes a file's permission bits. */
  export function chmod(path: string, mode: number): Promise<void>;

  /** Synchronously sets access and modification times for a path. */
  export function utimeSync(path: string, atime: number | Date, mtime: number | Date): void;

  /** Asynchronously sets access and modification times for a path. */
  export function utime(path: string, atime: number | Date, mtime: number | Date): Promise<void>;

  /** Synchronously creates a symbolic link at `newpath` pointing to `oldpath`. */
  export function symlinkSync(oldpath: string, newpath: string, options?: SymlinkOptions): void;

  /** Asynchronously creates a symbolic link at `newpath` pointing to `oldpath`. */
  export function symlink(oldpath: string, newpath: string, options?: SymlinkOptions): Promise<void>;

  /** Synchronously reads the target of a symbolic link. */
  export function readLinkSync(path: string): string;

  /** Asynchronously reads the target of a symbolic link. */
  export function readLink(path: string): Promise<string>;

  /** Synchronously resolves the canonical absolute path with symlinks expanded. */
  export function realPathSync(path: string): string;

  /** Asynchronously resolves the canonical absolute path with symlinks expanded. */
  export function realPath(path: string): Promise<string>;

  /** Synchronously creates a directory. */
  export function mkdirSync(path: string, options?: MkdirOptions): void;

  /** Asynchronously creates a directory. */
  export function mkdir(path: string, options?: MkdirOptions): Promise<void>;

  /** Synchronously creates a directory and all missing parent directories. */
  export function mkdirAllSync(path: string): void;

  /** Asynchronously creates a directory and all missing parent directories. */
  export function mkdirAll(path: string): Promise<void>;

  /** Synchronously lists the entries of a directory. */
  export function readDirSync(path: string): DirEntry[];

  /** Returns an async iterable over the entries of a directory. */
  export function readDir(path: string): AsyncIterable<DirEntry>;

  /** Synchronously returns metadata for a path, following symlinks. */
  export function statSync(path: string): FileInfo;

  /** Asynchronously returns metadata for a path, following symlinks. */
  export function stat(path: string): Promise<FileInfo>;

  /** Synchronously returns metadata for a path without following symlinks. */
  export function lstatSync(path: string): FileInfo;

  /** Asynchronously returns metadata for a path without following symlinks. */
  export function lstat(path: string): Promise<FileInfo>;
}
