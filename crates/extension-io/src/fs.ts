// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { disposable, exactBytes, ioError } from "andromeda-internal:io";

function bytesToBinaryString(data: Uint8Array): string {
  let out = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < data.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, data.length);
    for (let j = i; j < end; j++) {
      out += String.fromCharCode(data[j]);
    }
  }
  return out;
}

// VirtualFS still returns its file bytes as hex while the native filesystem
// returns Uint8Array directly. Keep the decoder as a compatibility fallback.
function hexToBytes(hex: string): Uint8Array {
  const len = hex.length >> 1;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return out;
}

function fileReadResultToBytes(result: Uint8Array | string): Uint8Array {
  return result instanceof Uint8Array ? result : hexToBytes(result);
}

async function fsOp<T = string>(op: string, ...args: unknown[]): Promise<T> {
  try {
    return await __andromeda__.fs_op(op, ...args);
  } catch (error) {
    throw ioError(error);
  }
}

function fsOpSync<T = string>(op: string, ...args: unknown[]): T {
  try {
    return __andromeda__.fs_op_sync(op, ...args);
  } catch (error) {
    throw ioError(error);
  }
}

/** Where `seek` counts from (with reverse lookup). */
const SeekMode = Object.freeze({
  Start: 0,
  Current: 1,
  End: 2,
  0: "Start",
  1: "Current",
  2: "End",
}) as {
  readonly Start: 0;
  readonly Current: 1;
  readonly End: 2;
  readonly [n: number]: string;
};

/** Information about a file. */
interface FileInfo {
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

function fileInfo(json: string): FileInfo {
  const raw = JSON.parse(json);
  const date = (ms: number | null) => ms === null ? null : new Date(ms);
  return {
    ...raw,
    mtime: date(raw.mtime),
    atime: date(raw.atime),
    birthtime: date(raw.birthtime),
    ctime: date(raw.ctime),
  };
}

/** An entry from `readDir`. */
interface DirEntry {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  isSymlink: boolean;
}

/** Options for `open`. With no options a file opens for reading. */
interface OpenOptions {
  read?: boolean;
  write?: boolean;
  append?: boolean;
  truncate?: boolean;
  create?: boolean;
  createNew?: boolean;
  mode?: number;
}

/** Seconds since the epoch, from seconds or a Date. */
function epochSeconds(time: number | Date): number {
  return time instanceof Date ? time.getTime() / 1000 : time;
}

const kFile = Symbol("FsFile");

/** An open file. Get one from `open`. */
class FsFile {
  #rid: number;
  #readable: ReadableStream<Uint8Array> | null = null;
  #writable: WritableStream<Uint8Array> | null = null;

  constructor(token: symbol, rid: number) {
    if (token !== kFile) {
      throw new TypeError("FsFile cannot be constructed; use open");
    }
    this.#rid = rid;
  }

  /**
   * Reads up to `p.length` bytes into `p`. Resolves with how many were read
   * (which may be fewer, and 0 isn't the end), or null at end of file.
   */
  async read(p: Uint8Array): Promise<number | null> {
    if (p.length === 0) return 0;
    const chunk = await fsOp<Uint8Array>("read", this.#rid, p.length);
    if (chunk.length === 0) return null;
    p.set(chunk);
    return chunk.length;
  }

  readSync(p: Uint8Array): number | null {
    if (p.length === 0) return 0;
    const chunk = fsOpSync<Uint8Array>("read", this.#rid, p.length);
    if (chunk.length === 0) return null;
    p.set(chunk);
    return chunk.length;
  }

  /** Writes from `p`, resolving with how many bytes were written (maybe fewer). */
  async write(p: Uint8Array): Promise<number> {
    return Number(await fsOp("write", this.#rid, exactBytes(p)));
  }

  writeSync(p: Uint8Array): number {
    return Number(fsOpSync("write", this.#rid, exactBytes(p)));
  }

  /** Moves the file position; resolves with the new position from the start. */
  async seek(offset: number | bigint, whence: number): Promise<number> {
    return Number(await fsOp("seek", this.#rid, String(offset), whence));
  }

  seekSync(offset: number | bigint, whence: number): number {
    return Number(fsOpSync("seek", this.#rid, String(offset), whence));
  }

  async stat(): Promise<FileInfo> {
    return fileInfo(await fsOp("fstat", this.#rid));
  }

  statSync(): FileInfo {
    return fileInfo(fsOpSync("fstat", this.#rid));
  }

  /** Truncates (or extends) the file to `len` bytes; no `len` empties it. */
  async truncate(len = 0): Promise<void> {
    await fsOp("ftruncate", this.#rid, len);
  }

  truncateSync(len = 0): void {
    fsOpSync("ftruncate", this.#rid, len);
  }

  /** Flushes data and metadata to disk. */
  async sync(): Promise<void> {
    await fsOp("fsync", this.#rid);
  }

  syncSync(): void {
    fsOpSync("fsync", this.#rid);
  }

  /** Flushes data (not metadata) to disk. */
  async syncData(): Promise<void> {
    await fsOp("fdatasync", this.#rid);
  }

  syncDataSync(): void {
    fsOpSync("fdatasync", this.#rid);
  }

  /** Sets access and modification times (seconds since the epoch, or Dates). */
  async utime(atime: number | Date, mtime: number | Date): Promise<void> {
    await fsOp("futime", this.#rid, epochSeconds(atime), epochSeconds(mtime));
  }

  utimeSync(atime: number | Date, mtime: number | Date): void {
    fsOpSync("futime", this.#rid, epochSeconds(atime), epochSeconds(mtime));
  }

  /** Closes the file. */
  close(): void {
    fsOpSync("close", this.#rid);
  }

  /** The file's contents as a stream. Reading to the end or cancelling closes the file. */
  get readable(): ReadableStream<Uint8Array> {
    this.#readable ??= new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        const buffer = new Uint8Array(65536);
        const n = await this.read(buffer);
        if (n === null) {
          this.close();
          controller.close();
        } else {
          controller.enqueue(buffer.subarray(0, n));
        }
      },
      cancel: () => this.close(),
    });
    return this.#readable;
  }

  /** A stream whose chunks are written to the file. Closing or aborting it closes the file. */
  get writable(): WritableStream<Uint8Array> {
    this.#writable ??= new WritableStream<Uint8Array>({
      write: async (chunk) => {
        let written = 0;
        while (written < chunk.length) {
          written += await this.write(chunk.subarray(written));
        }
      },
      close: () => this.close(),
      abort: () => this.close(),
    });
    return this.#writable;
  }
}
disposable(FsFile);

/** Legacy `openSync(path, "r" | "w" | "a" | "r+" ...)` mode strings. */
function legacyOpenOptions(mode: string): OpenOptions {
  switch (mode) {
    case "r":
      return { read: true };
    case "r+":
      return { read: true, write: true };
    case "w":
      return { write: true, create: true, truncate: true };
    case "w+":
      return { read: true, write: true, create: true, truncate: true };
    case "a":
      return { append: true, create: true };
    case "a+":
      return { read: true, append: true, create: true };
    default:
      throw new TypeError(`Invalid open mode: ${mode}`);
  }
}

function openOptionsJson(options: OpenOptions | string | undefined): string {
  const resolved = typeof options === "string" ?
    legacyOpenOptions(options) :
    options ?? { read: true };
  return JSON.stringify(resolved);
}

/** A socket address: TCP host and port, or a Unix socket path. */

const filesystem = {
  /**
   * The readTextFileSync function reads a text file from the filesystem.
   *
   * @example
   * ```ts
   * const data = readTextFileSync("hello.txt");
   * console.log(data);
   * ```
   */
  readTextFileSync(path: string): string {
    if (typeof __andromeda__.fs_op_sync === "function") {
      return fsOpSync("readTextFile", path);
    }
    return __andromeda__.internal_read_text_file(path);
  },

  /**
   * The readTextFile function asynchronously reads a text file from the filesystem.
   *
   * @example
   * ```ts
   * const data = await readTextFile("hello.txt");
   * console.log(data);
   * ```
   */
  async readTextFile(path: string): Promise<string> {
    if (typeof __andromeda__.fs_op === "function") {
      return await fsOp("readTextFile", path);
    }
    return await __andromeda__.internal_read_text_file_async(path);
  },

  /**
   * The writeTextFileSync function writes text data to a file on the filesystem.
   *
   * @example
   * ```ts
   * writeTextFileSync("hello.txt", "Hello, World!");
   * ```
   */
  writeTextFileSync(path: string, data: string): void {
    if (typeof __andromeda__.fs_op_sync === "function") {
      fsOpSync("writeTextFile", path, data);
      return;
    }
    __andromeda__.internal_write_text_file(path, data);
  },

  /**
   * The writeTextFile function asynchronously writes text data to a file on the filesystem.
   *
   * @example
   * ```ts
   * await writeTextFile("hello.txt", "Hello, World!");
   * ```
   */
  async writeTextFile(path: string, data: string): Promise<void> {
    if (typeof __andromeda__.fs_op === "function") {
      await fsOp("writeTextFile", path, data);
      return;
    }
    await __andromeda__.internal_write_text_file_async(path, data);
  },

  /**
   * The readFileSync function reads a file as binary data from the filesystem.
   *
   * @example
   * ```ts
   * const data = readFileSync("image.png");
   * console.log(data);
   * ```
   */
  readFileSync(path: string): Uint8Array {
    if (typeof __andromeda__.fs_op_sync === "function") {
      return fsOpSync<Uint8Array>("readFile", path);
    }
    const result = __andromeda__.internal_read_file(path);
    if (typeof result === "string" && result.startsWith("Error:")) {
      throw new Error(result);
    }
    return fileReadResultToBytes(result);
  },

  /**
   * The readFile function asynchronously reads a file as binary data from the filesystem.
   *
   * @example
   * ```ts
   * const data = await readFile("image.png");
   * console.log(data);
   * ```
   */
  async readFile(path: string): Promise<Uint8Array> {
    if (typeof __andromeda__.fs_op === "function") {
      return await fsOp<Uint8Array>("readFile", path);
    }
    const result = await __andromeda__.internal_read_file_async(path);
    if (typeof result === "string" && result.startsWith("Error:")) {
      throw new Error(result);
    }
    return fileReadResultToBytes(result);
  },

  /**
   * The writeFileSync function writes binary data to a file on the filesystem.
   *
   * @example
   * ```ts
   * const data = new Uint8Array([72, 101, 108, 108, 111]);
   * writeFileSync("data.bin", data);
   * ```
   */
  writeFileSync(path: string, data: Uint8Array): void {
    if (typeof __andromeda__.fs_op_sync === "function") {
      fsOpSync("writeFile", path, exactBytes(data));
      return;
    }
    __andromeda__.internal_write_file(path, bytesToBinaryString(data));
  },

  /**
   * The writeFile function asynchronously writes binary data to a file on the filesystem.
   *
   * @example
   * ```ts
   * const data = new Uint8Array([72, 101, 108, 108, 111]);
   * await writeFile("data.bin", data);
   * ```
   */
  async writeFile(path: string, data: Uint8Array): Promise<void> {
    if (typeof __andromeda__.fs_op === "function") {
      await fsOp("writeFile", path, exactBytes(data));
      return;
    }
    await __andromeda__.internal_write_file_async(
      path,
      bytesToBinaryString(data),
    );
  },

  /**
   * Opens a file. With no options the file opens for
   * reading. (The old mode strings, "r", "w", "a", "r+"…, still work.)
   *
   * @example
   * ```ts
   * using file = openSync("log.txt", { append: true, create: true });
   * file.writeSync(new TextEncoder().encode("hello\n"));
   * ```
   */
  openSync(path: string, options?: OpenOptions | string): FsFile {
    return new FsFile(kFile, Number(fsOpSync("open", path, openOptionsJson(options))));
  },

  /**
   * Opens a file. With no options the file opens for reading.
   *
   * @example
   * ```ts
   * const file = await open("data.bin");
   * const buffer = new Uint8Array(16);
   * await file.seek(100, SeekMode.Start);
   * const n = await file.read(buffer);
   * file.close();
   * ```
   */
  async open(path: string, options?: OpenOptions): Promise<FsFile> {
    return new FsFile(kFile, Number(await fsOp("open", path, openOptionsJson(options))));
  },

  /**
   * Creates (or truncates) a file and opens it for reading and writing.
   */
  createSync(path: string): FsFile {
    return filesystem.openSync(path, { read: true, write: true, create: true, truncate: true });
  },

  /**
   * Creates (or truncates) a file and opens it for reading and writing.
   *
   * @example
   * ```ts
   * const file = await create("hello.txt");
   * await file.write(new TextEncoder().encode("hi"));
   * file.close();
   * ```
   */
  async create(path: string): Promise<FsFile> {
    return await filesystem.open(path, { read: true, write: true, create: true, truncate: true });
  },

  /**
   * The copyFileSync function copies a file in the file system.
   *
   * @example
   * ```ts
   * copyFileSync("hello.txt", "world.txt");
   * ```
   */
  copyFileSync(source: string, destination: string): void {
    if (typeof __andromeda__.fs_op_sync === "function") {
      fsOpSync("copyFile", source, destination);
      return;
    }
    __andromeda__.internal_copy_file(source, destination);
  },

  /**
   * The copyFile function asynchronously copies a file in the file system.
   *
   * @example
   * ```ts
   * await copyFile("hello.txt", "world.txt");
   * ```
   */
  async copyFile(source: string, destination: string): Promise<void> {
    if (typeof __andromeda__.fs_op === "function") {
      await fsOp("copyFile", source, destination);
      return;
    }
    await __andromeda__.internal_copy_file_async(source, destination);
  },

  /**
   * Removes a file or directory. A non-empty
   * directory needs `{ recursive: true }`.
   */
  removeSync(path: string, options: { recursive?: boolean } = {}): void {
    if (typeof __andromeda__.fs_op_sync === "function") {
      fsOpSync("remove", path, options.recursive === true);
      return;
    }
    if (options.recursive) {
      __andromeda__.internal_remove_all(path);
    } else {
      __andromeda__.internal_remove(path);
    }
  },

  /**
   * Removes a file or directory. A non-empty directory
   * needs `{ recursive: true }`.
   *
   * @example
   * ```ts
   * await remove("hello.txt");
   * await remove("build", { recursive: true });
   * ```
   */
  async remove(path: string, options: { recursive?: boolean } = {}): Promise<void> {
    if (typeof __andromeda__.fs_op === "function") {
      await fsOp("remove", path, options.recursive === true);
      return;
    }
    if (options.recursive) {
      __andromeda__.internal_remove_all(path);
    } else {
      __andromeda__.internal_remove(path);
    }
  },

  /**
   * The removeAllSync function recursively removes a file or directory from the file system.
   *
   * @example
   * ```ts
   * removeAllSync("my_directory");
   * ```
   */
  removeAllSync(path: string): void {
    if (typeof __andromeda__.fs_op_sync === "function") {
      fsOpSync("remove", path, true);
      return;
    }
    __andromeda__.internal_remove_all(path);
  },

  /**
   * The removeAll function asynchronously removes a file or directory recursively from the file system.
   *
   * @example
   * ```ts
   * await removeAll("my_directory");
   * ```
   */
  async removeAll(path: string): Promise<void> {
    if (typeof __andromeda__.fs_op === "function") {
      await fsOp("remove", path, true);
      return;
    }
    await __andromeda__.internal_remove_all_async(path);
  },

  /** Renames (moves) a file or directory. */
  renameSync(oldPath: string, newPath: string): void {
    if (typeof __andromeda__.fs_op_sync === "function") {
      fsOpSync("rename", oldPath, newPath);
      return;
    }
    __andromeda__.internal_rename(oldPath, newPath);
  },

  /**
   * Renames (moves) a file or directory.
   *
   * @example
   * ```ts
   * await rename("old.txt", "new.txt");
   * ```
   */
  async rename(oldPath: string, newPath: string): Promise<void> {
    if (typeof __andromeda__.fs_op === "function") {
      await fsOp("rename", oldPath, newPath);
      return;
    }
    __andromeda__.internal_rename(oldPath, newPath);
  },

  /**
   * The existsSync function checks if a file or directory exists in the file system.
   *
   * @example
   * ```ts
   * if (existsSync("hello.txt")) {
   *   console.log("File exists!");
   * }
   * ```
   */
  existsSync(path: string): boolean {
    if (typeof __andromeda__.fs_op_sync === "function") {
      return fsOpSync("exists", path) === "true";
    }
    const v = __andromeda__.internal_exists(path) as unknown;
    return v === true || v === "true";
  },

  /**
   * The exists function asynchronously checks if a file or directory exists in the file system.
   *
   * @example
   * ```ts
   * if (await exists("hello.txt")) {
   *   console.log("File exists!");
   * }
   * ```
   */
  async exists(path: string): Promise<boolean> {
    if (typeof __andromeda__.fs_op === "function") {
      return (await fsOp("exists", path)) === "true";
    }
    const v = (await __andromeda__.internal_exists_async(path)) as unknown;
    return v === true || v === "true";
  },

  /** Truncates (or extends) a file to `len` bytes. No `len` empties it. */
  truncateSync(path: string, len = 0): void {
    fsOpSync("truncate", path, len);
  },

  /** Truncates (or extends) a file to `len` bytes. No `len` empties it. */
  async truncate(path: string, len = 0): Promise<void> {
    await fsOp("truncate", path, len);
  },

  /** Changes a file's permission bits (e.g. `0o644`). */
  chmodSync(path: string, mode: number): void {
    fsOpSync("chmod", path, mode);
  },

  /** Changes a file's permission bits (e.g. `0o644`). */
  async chmod(path: string, mode: number): Promise<void> {
    await fsOp("chmod", path, mode);
  },

  /** Sets access and modification times (seconds since the epoch, or Dates). */
  utimeSync(path: string, atime: number | Date, mtime: number | Date): void {
    fsOpSync("utime", path, epochSeconds(atime), epochSeconds(mtime));
  },

  /** Sets access and modification times (seconds since the epoch, or Dates). */
  async utime(path: string, atime: number | Date, mtime: number | Date): Promise<void> {
    await fsOp("utime", path, epochSeconds(atime), epochSeconds(mtime));
  },

  /** Creates a symbolic link at `newpath` pointing to `oldpath`. */
  symlinkSync(oldpath: string, newpath: string, options?: { type: "file" | "dir" }): void {
    fsOpSync("symlink", oldpath, newpath, options?.type ?? "file");
  },

  /** Creates a symbolic link at `newpath` pointing to `oldpath`. */
  async symlink(oldpath: string, newpath: string, options?: { type: "file" | "dir" }): Promise<void> {
    await fsOp("symlink", oldpath, newpath, options?.type ?? "file");
  },

  /** Where a symbolic link points. */
  readLinkSync(path: string): string {
    return fsOpSync("readLink", path);
  },

  /** Where a symbolic link points. */
  async readLink(path: string): Promise<string> {
    return await fsOp("readLink", path);
  },

  /** The absolute path with symlinks resolved. */
  realPathSync(path: string): string {
    return fsOpSync("realPath", path);
  },

  /** The absolute path with symlinks resolved. */
  async realPath(path: string): Promise<string> {
    return await fsOp("realPath", path);
  },

  // Directory operations
  /**
   * Creates a directory. `recursive` creates missing
   * parents (and doesn't fail if it exists); `mode` sets permissions.
   */
  mkdirSync(path: string, options: { recursive?: boolean; mode?: number } = {}): void {
    if (typeof __andromeda__.fs_op_sync === "function") {
      fsOpSync("mkdir", path, options.recursive === true, options.mode ?? "");
      return;
    }
    if (options.recursive) {
      __andromeda__.internal_mk_dir_all(path);
    } else {
      __andromeda__.internal_mk_dir(path);
    }
  },

  /**
   * Creates a directory. `recursive` creates missing
   * parents (and doesn't fail if it exists); `mode` sets permissions.
   *
   * @example
   * ```ts
   * await mkdir("a/b/c", { recursive: true });
   * ```
   */
  async mkdir(path: string, options: { recursive?: boolean; mode?: number } = {}): Promise<void> {
    if (typeof __andromeda__.fs_op === "function") {
      await fsOp("mkdir", path, options.recursive === true, options.mode ?? "");
      return;
    }
    if (options.recursive) {
      __andromeda__.internal_mk_dir_all(path);
    } else {
      __andromeda__.internal_mk_dir(path);
    }
  },

  /** A directory's entries. */
  readDirSync(path: string): DirEntry[] {
    return JSON.parse(fsOpSync("readDir", path));
  },

  /**
   * A directory's entries.
   *
   * @example
   * ```ts
   * for await (const entry of readDir(".")) console.log(entry.name);
   * ```
   */
  async *readDir(path: string): AsyncGenerator<DirEntry> {
    const entries: DirEntry[] = JSON.parse(await fsOp("readDir", path));
    yield* entries;
  },

  /** Information about a file, following symlinks. */
  statSync(path: string): FileInfo {
    return fileInfo(fsOpSync("stat", path));
  },

  /**
   * Information about a file, following symlinks.
   *
   * @example
   * ```ts
   * const info = await stat("hello.txt");
   * console.log(info.size, info.mtime);
   * ```
   */
  async stat(path: string): Promise<FileInfo> {
    return fileInfo(await fsOp("stat", path));
  },

  /**
   * The mkdirAllSync function creates a directory and all its parent directories.
   *
   * @example
   * ```ts
   * mkdirAllSync("path/to/deep/directory");
   * ```
   */
  mkdirAllSync(path: string): void {
    if (typeof __andromeda__.fs_op_sync === "function") {
      fsOpSync("mkdir", path, true, "");
      return;
    }
    __andromeda__.internal_mk_dir_all(path);
  },

  /**
   * The mkdirAll function asynchronously creates a directory and all its parent directories.
   *
   * @example
   * ```ts
   * await mkdirAll("path/to/deep/directory");
   * ```
   */
  async mkdirAll(path: string): Promise<void> {
    if (typeof __andromeda__.fs_op === "function") {
      await fsOp("mkdir", path, true, "");
      return;
    }
    await __andromeda__.internal_mk_dir_all_async(path);
  },

  /** Information about a file without following a symlink. */
  lstatSync(path: string): FileInfo {
    return fileInfo(fsOpSync("lstat", path));
  },

  /** Information about a file without following a symlink. */
  async lstat(path: string): Promise<FileInfo> {
    return fileInfo(await fsOp("lstat", path));
  },
};

export const {
  readTextFileSync,
  readTextFile,
  writeTextFileSync,
  writeTextFile,
  readFileSync,
  readFile,
  writeFileSync,
  writeFile,
  openSync,
  open,
  createSync,
  create,
  copyFileSync,
  copyFile,
  removeSync,
  remove,
  removeAllSync,
  removeAll,
  renameSync,
  rename,
  existsSync,
  exists,
  truncateSync,
  truncate,
  chmodSync,
  chmod,
  utimeSync,
  utime,
  symlinkSync,
  symlink,
  readLinkSync,
  readLink,
  realPathSync,
  realPath,
  mkdirSync,
  mkdir,
  readDirSync,
  readDir,
  statSync,
  stat,
  mkdirAllSync,
  mkdirAll,
  lstatSync,
  lstat,
} = filesystem;

export { FsFile, SeekMode };
export { errors } from "andromeda-internal:io";
export type { DirEntry, FileInfo, OpenOptions };
