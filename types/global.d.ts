// deno-lint-ignore-file no-explicit-any
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The `assert` function tests if a condition is true.
 *
 * @example
 * ```ts
 * assert(1 === 1, "The condition is true!");
 * ```
 */
declare function assert(condition: boolean, message: string): void;

/**
 * The `assertEquals` function tests if two values are equal.
 *
 * @example
 * ```ts
 * assertEquals(1, 1, "The values are equal!");
 * ```
 */
declare function assertEquals<T>(value1: T, value2: T, message: string): void;

/**
 * The `assertNotEquals` function tests if two values are not equal.
 *
 * @example
 * ```ts
 * assertNotEquals(1, 2, "The values are not equal!");
 * ```
 */
declare function assertNotEquals<T>(
  value1: T,
  value2: T,
  message: string,
): void;

/**
 * The `assertThrows` function tests if a function throws an error.
 *
 * @example
 * ```ts
 * assertThrows(() => {
 *  throw new Error("Hello, World!");
 * }, "An error occurred!");
 */
declare function assertThrows(fn: () => void, message: string): void;

/**
 * The Andromeda namespace for the Andromeda runtime.
 */
declare namespace Andromeda {
  function execPath(): string;
  function cwd(): string;

  /**
   * The arguments passed to the script (everything after its path on
   * `andromeda run`).
   */
  const args: string[];

  /** The Andromeda runtime version. */
  const version: string;

  // Text file operations
  /**
   * readTextFileSync reads a text file from the file system.
   *
   * @example
   * ```ts
   * const data = Andromeda.readTextFileSync("hello.txt");
   * console.log(data);
   * ```
   */
  function readTextFileSync(path: string): string;

  /**
   * readTextFile asynchronously reads a text file from the file system.
   *
   * @example
   * ```ts
   * const data = await Andromeda.readTextFile("hello.txt");
   * console.log(data);
   * ```
   */
  function readTextFile(path: string): Promise<string>;

  /**
   * writeTextFileSync writes a text file to the file system.
   *
   * @example
   * ```ts
   * Andromeda.writeTextFileSync("hello.txt", "Hello, World!");
   * ```
   */
  function writeTextFileSync(path: string, data: string): void;

  /**
   * writeTextFile asynchronously writes a text file to the file system.
   *
   * @example
   * ```ts
   * await Andromeda.writeTextFile("hello.txt", "Hello, World!");
   * ```
   */
  function writeTextFile(path: string, data: string): Promise<void>;

  // Binary file operations
  /**
   * readFileSync reads a binary file from the file system.
   *
   * @example
   * ```ts
   * const data = Andromeda.readFileSync("image.png");
   * console.log(data);
   * ```
   */
  function readFileSync(path: string): Uint8Array;

  /**
   * readFile asynchronously reads a binary file from the file system.
   *
   * @example
   * ```ts
   * const data = await Andromeda.readFile("image.png");
   * console.log(data);
   * ```
   */
  function readFile(path: string): Promise<Uint8Array>;

  /**
   * writeFileSync writes binary data to a file in the file system.
   *
   * @example
   * ```ts
   * const data = new Uint8Array([72, 101, 108, 108, 111]);
   * Andromeda.writeFileSync("data.bin", data);
   * ```
   */
  function writeFileSync(path: string, data: Uint8Array): void;

  /**
   * writeFile asynchronously writes binary data to a file in the file system.
   *
   * @example
   * ```ts
   * const data = new Uint8Array([72, 101, 108, 108, 111]);
   * await Andromeda.writeFile("data.bin", data);
   * ```
   */
  function writeFile(path: string, data: Uint8Array): Promise<void>;

  // Async file operations
  /**
   * create asynchronously creates a new empty file in the file system.
   *
   * @example
   * ```ts
   * await Andromeda.create("hello.txt");
   * ```
   */
  function create(path: string): Promise<FsFile>;

  /**
   * copyFile asynchronously copies a file in the file system.
   *
   * @example
   * ```ts
   * await Andromeda.copyFile("hello.txt", "world.txt");
   * ```
   */
  function copyFile(source: string, destination: string): Promise<void>;

  /**
   * remove asynchronously removes a file from the file system.
   *
   * @example
   * ```ts
   * await Andromeda.remove("hello.txt");
   * ```
   */
  function remove(
    path: string,
    options?: { recursive?: boolean },
  ): Promise<void>;

  // Sync file operations
  /**
   * createSync creates a new empty file in the file system.
   *
   * @example
   * ```ts
   * Andromeda.createSync("hello.txt");
   * ```
   */
  function createSync(path: string): FsFile;

  /**
   * copyFileSync copies a file in the file system.
   *
   * @example
   * ```ts
   * Andromeda.copyFileSync("hello.txt", "world.txt");
   * ```
   */
  function copyFileSync(source: string, destination: string): void;

  /**
   * removeSync removes a file from the file system.
   *
   * @example
   * ```ts
   * Andromeda.removeSync("hello.txt");
   * ```
   */
  function removeSync(path: string, options?: { recursive?: boolean }): void;

  /**
   * removeAllSync recursively removes a file or directory from the file system.
   *
   * @example
   * ```ts
   * Andromeda.removeAllSync("my_directory");
   * ```
   */
  function removeAllSync(path: string): void;

  /**
   * removeAll asynchronously removes a file or directory recursively from the file system.
   *
   * @example
   * ```ts
   * await Andromeda.removeAll("my_directory");
   * ```
   */
  function removeAll(path: string): Promise<void>;

  /**
   * renameSync renames/moves a file or directory in the file system.
   *
   * @example
   * ```ts
   * Andromeda.renameSync("old_name.txt", "new_name.txt");
   * ```
   */
  function renameSync(oldPath: string, newPath: string): void;

  /**
   * rename asynchronously renames/moves a file or directory in the file system.
   *
   * @example
   * ```ts
   * await Andromeda.rename("old_name.txt", "new_name.txt");
   * ```
   */
  function rename(oldPath: string, newPath: string): Promise<void>;

  /**
   * existsSync checks if a file or directory exists in the file system.
   *
   * @example
   * ```ts
   * if (Andromeda.existsSync("hello.txt")) {
   *   console.log("File exists!");
   * }
   * ```
   */
  function existsSync(path: string): boolean;

  /**
   * exists asynchronously checks if a file or directory exists in the file system.
   *
   * @example
   * ```ts
   * if (await Andromeda.exists("hello.txt")) {
   *   console.log("File exists!");
   * }
   * ```
   */
  function exists(path: string): Promise<boolean>;

  /**
   * truncateSync truncates a file to a specified length.
   *
   * @example
   * ```ts
   * Andromeda.truncateSync("hello.txt", 100);
   * ```
   */
  function truncateSync(path: string, len?: number): void;

  /**
   * chmodSync changes the permissions of a file or directory.
   *
   * @example
   * ```ts
   * Andromeda.chmodSync("hello.txt", 0o644);
   * ```
   */
  function chmodSync(path: string, mode: number): void;

  /**
   * openSync opens a file and returns a file descriptor.
   *
   * @example
   * ```ts
   * const fd = Andromeda.openSync("hello.txt", "r");
   * console.log("File descriptor:", fd);
   * ```
   */
  function openSync(path: string, options?: OpenOptions | string): FsFile;

  // Directory operations
  /**
   * mkdirSync creates a directory in the file system.
   *
   * @example
   * ```ts
   * Andromeda.mkdirSync("hello");
   * ```
   */
  function mkdirSync(
    path: string,
    options?: { recursive?: boolean; mode?: number },
  ): void;

  /**
   * mkdir asynchronously creates a directory in the file system.
   *
   * @example
   * ```ts
   * await Andromeda.mkdir("hello");
   * ```
   */
  function mkdir(
    path: string,
    options?: { recursive?: boolean; mode?: number },
  ): Promise<void>;

  /**
   * mkdirAllSync creates a directory and all its parent directories.
   *
   * @example
   * ```ts
   * Andromeda.mkdirAllSync("path/to/deep/directory");
   * ```
   */
  function mkdirAllSync(path: string): void;

  /**
   * mkdirAll asynchronously creates a directory and all its parent directories.
   *
   * @example
   * ```ts
   * await Andromeda.mkdirAll("path/to/deep/directory");
   * ```
   */
  function mkdirAll(path: string): Promise<void>;

  // System operations
  /**
   * exit exits the program with an optional exit code.
   *
   * @example
   * ```ts
   * Andromeda.exit(0);
   * ```
   */
  function exit(code?: number): void;

  /**
   * Returns a Promise to be resolved after the specified time in milliseconds.
   *
   * @example
   * ```ts
   * Andromeda.sleep(1000).then(() => {
   *  console.log("Hello, World!");
   * });
   */
  function sleep(duration: number): Promise<void>;

  /**
   * Standard input: line reads, raw byte reads, and raw
   * mode for interactive (full-screen) programs.
   */
  namespace stdin {
    /**
     * readLine reads a line from standard input.
     *
     * @example
     * ```ts
     * const name = Andromeda.stdin.readLine();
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
  namespace stdout {
    /**
     * write writes a string, or bytes (flushed immediately), to standard output.
     *
     * @example
     * ```ts
     * Andromeda.stdout.write("Hello, World!");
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
  namespace stderr {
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
   * const { columns, rows } = Andromeda.consoleSize();
   * Andromeda.addSignalListener("SIGWINCH", () => console.log(Andromeda.consoleSize()));
   * ```
   */
  function consoleSize(): { columns: number; rows: number };

  /**
   * env namespace for environment variables.
   */
  namespace env {
    /**
     * get returns the value of an environment variable.
     *
     * @example
     * ```ts
     * const value = Andromeda.env.get("HOME");
     * console.log(value);
     * ```
     */
    function get(key: string): string;

    /**
     * set sets the value of an environment variable.
     *
     * @example
     * ```ts
     * Andromeda.env.set("HOME", "/home/user");
     * ```
     */
    function set(key: string, value: string): void;

    /**
     * remove deletes an environment variable.
     *
     * @example
     * ```ts
     * Andromeda.env.remove("HOME");
     * ```
     */
    function remove(key: string): void;

    /**
     * keys returns the keys of all environment variables.
     *
     * @example
     * ```ts     * const keys = Andromeda.env.keys();
     * console.log(keys);
     * ```
     */
    function keys(): string[];
  }

  // Signal handling types
  type Signal =
    | "SIGABRT"
    | "SIGALRM"
    | "SIGBREAK"
    | "SIGBUS"
    | "SIGCHLD"
    | "SIGCONT"
    | "SIGEMT"
    | "SIGFPE"
    | "SIGHUP"
    | "SIGILL"
    | "SIGINFO"
    | "SIGINT"
    | "SIGIO"
    | "SIGPOLL"
    | "SIGUNUSED"
    | "SIGKILL"
    | "SIGPIPE"
    | "SIGPROF"
    | "SIGPWR"
    | "SIGQUIT"
    | "SIGSEGV"
    | "SIGSTKFLT"
    | "SIGSTOP"
    | "SIGSYS"
    | "SIGTERM"
    | "SIGTRAP"
    | "SIGTSTP"
    | "SIGTTIN"
    | "SIGTTOU"
    | "SIGURG"
    | "SIGUSR1"
    | "SIGUSR2"
    | "SIGVTALRM"
    | "SIGWINCH"
    | "SIGXCPU"
    | "SIGXFSZ";

  /**
   * Registers the given function as a listener of the given signal event.
   *
   * @example
   * ```ts
   * Andromeda.addSignalListener(
   *   "SIGTERM",
   *   () => {
   *     console.log("SIGTERM!")
   *   }
   * );
   * ```
   *
   * On Windows only "SIGINT" (Ctrl+C) and "SIGBREAK" (Ctrl+Break) are supported.
   */
  function addSignalListener(signal: Signal, handler: () => void): void;

  /**
   * Removes the given function as a listener of the given signal event.
   *
   * @example
   * ```ts
   * Andromeda.removeSignalListener("SIGTERM", myHandler);
   * ```
   */
  function removeSignalListener(signal: Signal, handler: () => void): void;

  // Cron API types
  /**
   * CronScheduleExpression defines the different ways to specify a time component in a cron schedule.
   */
  type CronScheduleExpression = number | { exact: number | number[] } | {
    start?: number;
    end?: number;
    every?: number;
  };

  /**
   * CronSchedule is the interface used for JSON format cron schedule.
   */
  interface CronSchedule {
    minute?: CronScheduleExpression;
    hour?: CronScheduleExpression;
    dayOfMonth?: CronScheduleExpression;
    month?: CronScheduleExpression;
    dayOfWeek?: CronScheduleExpression;
  }

  /**
   * Create a cron job that will periodically execute the provided handler
   * callback based on the specified schedule.
   *
   * ```ts
   * Andromeda.cron("sample cron", "20 * * * *", () => {
   *   console.log("cron job executed");
   * });
   * ```
   *
   * ```ts
   * Andromeda.cron("sample cron", { hour: { every: 6 } }, () => {
   *   console.log("cron job executed");
   * });
   * ```
   *
   * `schedule` can be a string in the Unix cron format or in JSON format
   * as specified by interface {@linkcode CronSchedule}, where time is specified
   * using UTC time zone.
   */
  function cron(
    name: string,
    schedule: string | CronSchedule,
    handler: () => Promise<void> | void,
  ): Promise<void>;

  /**
   * Create a cron job that will periodically execute the provided handler
   * callback based on the specified schedule.
   *
   * ```ts
   * Andromeda.cron("sample cron", "20 * * * *", {
   *   backoffSchedule: [100, 1000, 5000],
   *   signal: abortController.signal,
   * }, () => {
   *   console.log("cron job executed");
   * });
   * ```
   */
  function cron(
    name: string,
    schedule: string | CronSchedule,
    options: { backoffSchedule?: number[]; signal?: AbortSignal },
    handler: () => Promise<void> | void,
  ): Promise<void>;

  // Command API

  /**
   * Options for creating a new Command.
   */
  interface CommandOptions {
    /** Arguments to pass to the command. */
    args?: string[];
    /** Working directory for the command. If not specified, the cwd of the parent process is used. */
    cwd?: string;
    /** Environment variables to pass to the subprocess. */
    env?: Record<string, string>;
    /** Clear environmental variables from parent process. */
    clearEnv?: boolean;
    /** How stdin of the spawned process should be handled. Defaults to "null" for output/outputSync and "inherit" for spawn. */
    stdin?: "piped" | "inherit" | "null";
    /** How stdout of the spawned process should be handled. Defaults to "piped". */
    stdout?: "piped" | "inherit" | "null";
    /** How stderr of the spawned process should be handled. Defaults to "piped". */
    stderr?: "piped" | "inherit" | "null";
    /** Sets the child process's user ID (Unix only). */
    uid?: number;
    /** Sets the child process's group ID (Unix only). */
    gid?: number;
    /** Skips quoting and escaping of the arguments on Windows. Ignored on non-Windows platforms. */
    windowsRawArguments?: boolean;
  }

  /**
   * The output of a completed command.
   */
  interface CommandOutput {
    /** Whether the command exited successfully (exit code 0). */
    success: boolean;
    /** The exit code of the command. */
    code: number;
    /** The signal associated with the child process, or null. */
    signal: Signal | null;
    /** The standard output of the command. */
    stdout: string;
    /** The standard error output of the command. */
    stderr: string;
  }

  /**
   * The exit status of a completed command.
   */
  interface CommandStatus {
    /** Whether the command exited successfully (exit code 0). */
    success: boolean;
    /** The exit code of the command. */
    code: number;
    /** The signal associated with the child process, or null. */
    signal: Signal | null;
  }

  /**
   * Represents a spawned child process.
   */
  interface ChildProcess {
    /** The operating system process ID of the child process. */
    readonly pid: number;
    /** A promise that resolves with the exit status when the process completes. */
    readonly status: Promise<CommandStatus>;
    /** Kills the child process with the given signal. Defaults to "SIGTERM". */
    kill(signo?: Signal): void;
    /** Waits for the child to exit completely, returning all its output and status. */
    output(): Promise<CommandOutput>;
  }

  /**
   * A Command is used to configure and spawn subprocesses.
   *
   * @example Run a command and get its output
   * ```ts
   * const command = new Andromeda.Command("echo", { args: ["hello", "world"] });
   * const output = await command.output();
   * console.log(output.stdout); // "hello world\n"
   * ```
   *
   * @example Run a command synchronously
   * ```ts
   * const command = new Andromeda.Command("ls", { args: ["-la"] });
   * const output = command.outputSync();
   * console.log(output.code); // 0
   * ```
   *
   * @example Spawn a long-running process
   * ```ts
   * const command = new Andromeda.Command("sleep", { args: ["10"] });
   * const child = command.spawn();
   * child.kill();
   * ```
   *
   * @example Custom environment and stderr handling
   * ```ts
   * const cmd = new Andromeda.Command("node", {
   *   args: ["-e", "console.error('hi')"],
   *   env: { NODE_ENV: "production" },
   *   stderr: "piped",
   * });
   * const output = await cmd.output();
   * console.log(output.stderr);
   * ```
   */
  class Command {
    constructor(program: string, options?: CommandOptions);
    /** Runs the command and waits for it to complete, returning its output. */
    output(): Promise<CommandOutput>;
    /** Synchronously runs the command and returns its output. */
    outputSync(): CommandOutput;
    /** Spawns the command as a child process without waiting for completion. */
    spawn(): ChildProcess;
  }

  // Files

  /** Where `seek` counts from. */
  enum SeekMode {
    Start = 0,
    Current = 1,
    End = 2,
  }

  /** Options for `open`. With none, a file opens for reading. */
  interface OpenOptions {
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

  /** A directory entry. */
  interface DirEntry {
    name: string;
    isFile: boolean;
    isDirectory: boolean;
    isSymlink: boolean;
  }

  /** An open file. */
  class FsFile {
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
  namespace errors {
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
  function open(path: string, options?: OpenOptions): Promise<FsFile>;
  /** Information about a file (following symlinks). */
  function stat(path: string): Promise<FileInfo>;
  function statSync(path: string): FileInfo;
  /** Information about a file without following a symlink. */
  function lstat(path: string): Promise<FileInfo>;
  function lstatSync(path: string): FileInfo;
  /** A directory's entries. */
  function readDir(path: string): AsyncIterable<DirEntry>;
  function readDirSync(path: string): DirEntry[];
  function chmod(path: string, mode: number): Promise<void>;
  /** Sets access and modification times (seconds since the epoch, or Dates). */
  function utime(
    path: string,
    atime: number | Date,
    mtime: number | Date,
  ): Promise<void>;
  function utimeSync(
    path: string,
    atime: number | Date,
    mtime: number | Date,
  ): void;
  /** Creates a symbolic link at `newpath` pointing to `oldpath`. */
  function symlink(
    oldpath: string,
    newpath: string,
    options?: { type: "file" | "dir" },
  ): Promise<void>;
  function symlinkSync(
    oldpath: string,
    newpath: string,
    options?: { type: "file" | "dir" },
  ): void;
  function readLink(path: string): Promise<string>;
  function readLinkSync(path: string): string;
  /** The absolute path with symlinks resolved. */
  function realPath(path: string): Promise<string>;
  function realPathSync(path: string): string;
  function truncate(path: string, len?: number): Promise<void>;

  // Sockets (see also the WinterTC "andromeda:sockets")

  /** A network address. */
  type Addr =
    | { transport: "tcp"; hostname: string; port: number }
    | { transport: "unix"; path: string };

  /** A TCP or Unix-domain connection, optionally TLS. */
  class Conn {
    private constructor();
    readonly localAddr: Addr;
    readonly remoteAddr: Addr;
    /** The bytes the peer sends. Closes when the peer stops sending. */
    readonly readable: ReadableStream<Uint8Array>;
    /** Chunks written here go to the peer. Closing it closes the connection. */
    readonly writable: WritableStream<Uint8Array>;
    /** Bytes read into `p`, or null once the peer has finished sending. */
    read(p: Uint8Array): Promise<number | null>;
    /** Writes all of `p`. */
    write(p: Uint8Array): Promise<number>;
    /** Stops sending (half-close); reading still works. */
    closeWrite(): Promise<void>;
    /** Turns Nagle's algorithm off (true, the default) or on. Plain TCP only. */
    setNoDelay(noDelay?: boolean): void;
    /** TLS connections: the negotiated ALPN protocol. */
    handshake(): Promise<{ alpnProtocol: string | null }>;
    close(): void;
  }

  /** A listening socket. Iterate it to accept connections until it's closed. */
  class Listener implements AsyncIterable<Conn> {
    private constructor();
    /** The address it's bound to, with the real port when 0 was asked for. */
    readonly addr: Addr;
    accept(): Promise<Conn>;
    /** Stops listening; a pending accept rejects and iteration ends. */
    close(): void;
    [Symbol.asyncIterator](): AsyncIterator<Conn>;
  }

  /** TLS settings for `connectTls` and `startTls`. */
  interface TlsSettings {
    /** Extra trusted CA certificates (PEM), on top of the bundled Mozilla roots. */
    caCerts?: string[];
    /** ALPN protocols to offer, e.g. ["h2", "http/1.1"]. */
    alpnProtocols?: string[];
    /** Name to verify and send as SNI, when it differs from `hostname` (Andromeda addition). */
    serverName?: string;
  }

  /** Opens a TCP connection. */
  function connect(
    options: { hostname?: string; port: number; transport?: "tcp" },
  ): Promise<Conn>;
  /** Opens a Unix-domain connection. */
  function connect(options: { transport: "unix"; path: string }): Promise<Conn>;
  /** Opens a TLS connection. The handshake completes before it resolves. */
  function connectTls(
    options: { hostname?: string; port: number } & TlsSettings,
  ): Promise<Conn>;
  /** Upgrades an open TCP connection to TLS (STARTTLS). */
  function startTls(
    conn: Conn,
    options?: { hostname?: string } & TlsSettings,
  ): Promise<Conn>;
  /** Listens for TCP connections. Port 0 picks a free port. */
  function listen(
    options: {
      hostname?: string;
      port: number;
      transport?: "tcp";
      reusePort?: boolean;
    },
  ): Listener;
  /** Listens on a Unix-domain socket. The socket file is removed on close. */
  function listen(options: { transport: "unix"; path: string }): Listener;

  // HTTP Server API

  /**
   * The handler function for incoming HTTP requests.
   */
  interface ServeHandler {
    (request: Request): Response | Promise<Response>;
  }

  /**
   * Options for the HTTP server.
   */
  interface ServeOptions {
    /** The port to listen on. Default is 8080. */
    port?: number;
    /** The hostname to listen on. Default is "127.0.0.1". */
    hostname?: string;
    /** An AbortSignal to close the server. */
    signal?: AbortSignal;
    /**
     * Whether to enable SO_REUSEPORT so multiple sockets can bind the
     * same address. Implicitly enabled when `parallel` is set.
     */
    reusePort?: boolean;
    /** TLS private key for HTTPS. */
    key?: string;
    /** TLS certificate for HTTPS. */
    cert?: string;
    /** Callback for when an error occurs during connection handling. */
    onError?: (error: unknown) => Response | Promise<Response>;
    /** Callback for when the server starts listening. */
    onListen?: (params: { hostname: string; port: number }) => void;
    /** The request handler. */
    handler?: ServeHandler;
    /**
     * Number of OS threads to serve from. When >= 2, the runtime spawns
     * `parallel - 1` additional Worker instances of `entry` and all
     * instances bind the same port via SO_REUSEPORT; the kernel
     * load-balances accepts across them.
     */
    parallel?: number;
    /**
     * The URL of the entry script to run in each parallel worker.
     * Required when `parallel` >= 2 in the main thread; ignored inside
     * workers.
     */
    entry?: string | URL;
  }

  /**
   * Starts an HTTP server.
   *
   * @example
   * ```ts
   * Andromeda.serve((req) => new Response("Hello World"));
   * ```
   *
   * @example
   * ```ts
   * Andromeda.serve({
   *   port: 3000,
   *   handler: (req) => new Response("Hello World on port 3000"),
   * });
   * ```
   *
   * @example Parallel server across multiple OS threads.
   * ```ts
   * Andromeda.serve(
   *   (req) => new Response("hi"),
   *   { parallel: 4, entry: import.meta.url },
   * );
   * ```
   */
  function serve(handler: ServeHandler, options?: ServeOptions): Promise<void>;
  function serve(options: ServeOptions): Promise<void>;

  interface UpgradeWebSocketOptions {
    /** Selected subprotocol from the client's Sec-WebSocket-Protocol header. */
    protocol?: string;
    /** Close idle connections after this many seconds (0 disables). */
    idleTimeout?: number;
  }

  interface WebSocketUpgrade {
    socket: WebSocket;
    response: Response;
  }

  /**
   * Upgrades an incoming HTTP Request to a WebSocket connection, matching
   * Deno.upgradeWebSocket.
   */
  function upgradeWebSocket(
    request: Request,
    options?: UpgradeWebSocketOptions,
  ): WebSocketUpgrade;
}
/**
 * The `prompt` function prompts the user for input.
 *
 * @example
 * ```ts
 * const name = prompt("What is your name?");
 * console.log(`Hello, ${name}!`);
 * ```
 */
declare function prompt(message: string): string;

/**
 * The `confirm` function prompts the user for confirmation.
 */
declare function confirm(message: string): boolean;

// Extension to Navigator interface for Web Locks API
interface Navigator {
  /** The LockManager for Web Locks API */
  readonly locks: LockManager;
}

/**
 * Options for structuredClone function
 */
interface StructuredSerializeOptions {
  /**
   * An array of transferable objects that will be transferred rather than cloned.
   * The objects will be rendered unusable in the sending context after the transfer.
   */
  // @ts-ignore Deno type issues
  transfer?: any[];
}

/**
 * Creates a deep clone of a given value using the structured clone algorithm.
 *
 * The structured clone algorithm copies complex JavaScript objects. It supports many built-in
 * data types and can handle circular references. However, it cannot clone functions, symbols,
 * or certain platform objects.
 *
 * @param value The object to be cloned
 * @param options Options for the cloning operation, including transferable objects
 * @returns A deep clone of the original value
 * @throws DataCloneError if the value cannot be cloned
 *
 * @example
 * ```ts
 * // Clone a simple object
 * const original = { a: 1, b: [2, 3] };
 * const cloned = structuredClone(original);
 *
 * // Clone with circular references
 * const circular = { self: null };
 * circular.self = circular;
 * const clonedCircular = structuredClone(circular);
 *
 * // Transfer an ArrayBuffer (makes original unusable)
 * const buffer = new ArrayBuffer(8);
 * const transferred = structuredClone(buffer, { transfer: [buffer] });
 * ```
 */
declare function structuredClone<T = any>(
  value: T,
  options?: StructuredSerializeOptions,
): T;

/**
 * An offscreen Canvas implementation.
 */
type CanvasFillRule = "nonzero" | "evenodd";
type CanvasLineCap = "butt" | "round" | "square";
type CanvasLineJoin = "miter" | "round" | "bevel";
type CanvasTextAlign = "start" | "end" | "left" | "right" | "center";
type CanvasTextBaseline =
  | "top"
  | "hanging"
  | "middle"
  | "alphabetic"
  | "ideographic"
  | "bottom";
type CanvasDirection = "ltr" | "rtl" | "inherit";
type CanvasFontKerning = "auto" | "normal" | "none";
type CanvasFontStretch =
  | "ultra-condensed"
  | "extra-condensed"
  | "condensed"
  | "semi-condensed"
  | "normal"
  | "semi-expanded"
  | "expanded"
  | "extra-expanded"
  | "ultra-expanded";
type CanvasFontVariantCaps =
  | "normal"
  | "small-caps"
  | "all-small-caps"
  | "petite-caps"
  | "all-petite-caps"
  | "unicase"
  | "titling-caps";
type CanvasTextRendering =
  | "auto"
  | "optimizeSpeed"
  | "optimizeLegibility"
  | "geometricPrecision";
type ImageSmoothingQuality = "low" | "medium" | "high";
type CanvasPatternRepetition =
  | "repeat"
  | "repeat-x"
  | "repeat-y"
  | "no-repeat";

declare class OffscreenCanvas {
  /**
   * Create a new off-screen canvas with the given dimensions.
   */
  constructor(width: number, height: number);
  /** Internal resource id. Used by `Window.presentCanvas`. */
  readonly rid: number;
  /** Get the width of the canvas. */
  getWidth(): number;
  /** Get the height of the canvas. */
  getHeight(): number;
  /**
   * Returns a 2D rendering context or null if not available.
   */
  getContext(type: "2d"): CanvasRenderingContext2D | null;
  /**
   * Renders the canvas to finalize GPU operations and optionally extract pixel data.
   * Returns true if rendering was successful, false otherwise.
   */
  render(): boolean;
  /**
   * Saves the canvas as a PNG image file.
   * Returns true if save was successful, false otherwise.
   */
  saveAsPng(path: string): boolean;
  /** Encode the canvas to image bytes. Supports "image/png" (default) and "image/jpeg". */
  toBuffer(type?: "image/png" | "image/jpeg", quality?: number): Uint8Array;
  /** Image encoding for embedding canvas output in a data URL. */
  toDataURL(type?: string, quality?: number): string;
  /** Encode the canvas as a Blob. */
  convertToBlob(
    options?: { type?: string; quality?: number },
  ): Promise<Blob>;
}

/**
 * The 2D rendering context for a Canvas.
 */
declare class CanvasRenderingContext2D {
  /**
   * Gets or sets the current fill style for drawing operations.
   * Accepts a CSS color string, a `CanvasGradient`, or a `CanvasPattern`.
   */
  fillStyle: string | CanvasGradient | CanvasPattern;
  /**
   * Gets or sets the current stroke style for drawing operations.
   * Accepts a CSS color string, a `CanvasGradient`, or a `CanvasPattern`.
   */
  strokeStyle: string | CanvasGradient | CanvasPattern;
  /** Gets or sets the line width for drawing operations. Default 1. */
  lineWidth: number;
  /** Gets or sets the line cap style. Default "butt". */
  lineCap: CanvasLineCap;
  /** Gets or sets the line join style. Default "miter". */
  lineJoin: CanvasLineJoin;
  /** Gets or sets the miter limit. Default 10. */
  miterLimit: number;
  /** Gets or sets the line dash offset. Default 0. */
  lineDashOffset: number;
  /** Gets or sets image smoothing. Default true. */
  imageSmoothingEnabled: boolean;
  /** Gets or sets image smoothing quality. Default "low". */
  imageSmoothingQuality: ImageSmoothingQuality;
  /** Gets or sets a CSS filter string. Default "none" (stored but not applied). */
  filter: string;
  /**
   * Gets or sets the global alpha value (transparency) for drawing
   * operations. Values range from 0.0 (transparent) to 1.0 (opaque).
   */
  globalAlpha: number;
  /**
   * Compositing mode for subsequent drawing operations.
   */
  globalCompositeOperation: string;

  // Shadow properties
  /** Gets or sets the blur radius used for shadows. Default 0. */
  shadowBlur: number;
  /** Gets or sets the shadow color. Default `rgba(0, 0, 0, 0)`. */
  shadowColor: string;
  /** Gets or sets the horizontal shadow offset. Default 0. */
  shadowOffsetX: number;
  /** Gets or sets the vertical shadow offset. Default 0. */
  shadowOffsetY: number;

  // Text properties
  /** Gets or sets the current font, e.g. `"18px sans-serif"`. Default `"10px sans-serif"`. */
  font: string;
  /** Gets or sets text alignment. Default `"start"`. */
  textAlign: CanvasTextAlign;
  /** Gets or sets the text baseline. Default `"alphabetic"`. */
  textBaseline: CanvasTextBaseline;
  /** Gets or sets the text direction. Default `"inherit"`. */
  direction: CanvasDirection;
  /** Letter spacing as a CSS `<length>` (e.g. `"2px"`, `"0.5em"`). Default `"0px"`. */
  letterSpacing: string;
  /** Word spacing as a CSS `<length>`. Default `"0px"`. */
  wordSpacing: string;
  /** Font kerning. Default `"auto"`. */
  fontKerning: CanvasFontKerning;
  /** Font stretch (one of the nine CSS keywords). Default `"normal"`. */
  fontStretch: CanvasFontStretch;
  /** Font variant caps. Default `"normal"`. */
  fontVariantCaps: CanvasFontVariantCaps;
  /** Text rendering hint. Default `"auto"`. */
  textRendering: CanvasTextRendering;
  /** BCP 47 language tag, or `"inherit"`. Default `"inherit"`. */
  lang: string;

  /** Resets the context to its default state per HTML spec. */
  reset(): void;
  /** Web-compatible context-loss query. */
  isContextLost(): boolean;
  /** Sets the line dash pattern. */
  setLineDash(segments: number[]): void;
  /** Returns the current line dash pattern. */
  getLineDash(): number[];

  // Path construction
  /** Creates an arc on the current path. */
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  /** Adds an arc-to segment to the current path. */
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void;
  /** Begins a new path. */
  beginPath(): void;
  /** Adds a cubic Bézier curve to the current path. */
  bezierCurveTo(
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number,
  ): void;
  /** Closes the current path. */
  closePath(): void;
  /** Moves the path starting point. */
  moveTo(x: number, y: number): void;
  /** Adds a straight line from the last point to (x, y). */
  lineTo(x: number, y: number): void;
  /** Adds a rectangle sub-path. */
  rect(x: number, y: number, width: number, height: number): void;
  /** Adds a quadratic Bézier curve to the current path. */
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  /** Adds an ellipse sub-path. */
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  /** Adds a rounded rectangle sub-path. */
  roundRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radii?:
      | number
      | { x: number; y: number }
      | Array<number | { x: number; y: number }>,
  ): void;

  // Rectangles
  /** Clears the specified rectangular area. */
  clearRect(x: number, y: number, width: number, height: number): void;
  /** Draws a filled rectangle with the current fill style. */
  fillRect(x: number, y: number, width: number, height: number): void;
  /** Draws a stroked rectangle with the current stroke style. */
  strokeRect(x: number, y: number, width: number, height: number): void;

  // Fill / stroke / clip
  /** Fills the current path (or given `Path2D`) with the current fill style. */
  fill(fillRule?: CanvasFillRule): void;
  fill(path: Path2D, fillRule?: CanvasFillRule): void;
  /** Strokes the current path (or given `Path2D`) with the current stroke style. */
  stroke(path?: Path2D): void;
  /** Turns the current path (or given `Path2D`) into the clipping region. */
  clip(fillRule?: CanvasFillRule): void;
  clip(path: Path2D, fillRule?: CanvasFillRule): void;

  // Hit testing
  /** Returns whether the given point is inside the current path. */
  isPointInPath(x: number, y: number, fillRule?: CanvasFillRule): boolean;
  isPointInPath(
    path: Path2D,
    x: number,
    y: number,
    fillRule?: CanvasFillRule,
  ): boolean;
  /** Returns whether the given point is inside the stroked path. */
  isPointInStroke(x: number, y: number): boolean;
  isPointInStroke(path: Path2D, x: number, y: number): boolean;

  // Gradients & patterns
  /** Creates a linear gradient along the line between two points. */
  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): CanvasGradient;
  /** Creates a radial gradient between two circles. */
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): CanvasGradient;
  /** Creates a conic gradient around a point. */
  createConicGradient(
    startAngle: number,
    x: number,
    y: number,
  ): CanvasGradient;
  /** Creates a pattern from an image with the given repetition mode. */
  createPattern(
    image: ImageBitmap,
    repetition: CanvasPatternRepetition,
  ): CanvasPattern | null;

  // State
  /** Saves the current canvas state to a stack. */
  save(): void;
  /** Restores the most recently saved canvas state from the stack. */
  restore(): void;

  // Transforms
  /** Adds a rotation (in radians) to the current transform. */
  rotate(angle: number): void;
  /** Adds a scaling transformation. */
  scale(x: number, y: number): void;
  /** Adds a translation. */
  translate(x: number, y: number): void;
  /** Multiplies the current transform by the given 2×3 matrix. */
  transform(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ): void;
  /** Resets the current transform, then applies the given matrix. */
  setTransform(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ): void;
  setTransform(matrix?: DOMMatrix2DInit | DOMMatrixReadOnly | null): void;
  /** Resets the current transform to identity. */
  resetTransform(): void;
  /** Returns the current transformation matrix. */
  getTransform(): DOMMatrix;

  // Text
  /** Returns a `TextMetrics` object for the given text in the current font. */
  measureText(text: string): TextMetrics;
  /** Draws filled text at (x, y). */
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  /** Draws stroked (outlined) text at (x, y). */
  strokeText(text: string, x: number, y: number, maxWidth?: number): void;

  // Image drawing
  /** Draws an image at (dx, dy). */
  drawImage(image: ImageBitmap, dx: number, dy: number): void;
  /** Draws an image at (dx, dy) scaled to (dWidth, dHeight). */
  drawImage(
    image: ImageBitmap,
    dx: number,
    dy: number,
    dWidth: number,
    dHeight: number,
  ): void;
  /** Draws a sub-rect of an image at (dx, dy) scaled to (dWidth, dHeight). */
  drawImage(
    image: ImageBitmap,
    sx: number,
    sy: number,
    sWidth: number,
    sHeight: number,
    dx: number,
    dy: number,
    dWidth: number,
    dHeight: number,
  ): void;

  // ImageData
  /** Creates a new blank `ImageData` with the given dimensions. */
  createImageData(width: number, height: number): ImageData;
  /** Creates a new `ImageData` matching the dimensions of another. */
  createImageData(imageData: ImageData): ImageData;
  /** Returns pixel data for the given rectangle. */
  getImageData(sx: number, sy: number, sw: number, sh: number): ImageData;
  /** Paints pixel data at (dx, dy). */
  putImageData(imageData: ImageData, dx: number, dy: number): void;
  /** Paints a dirty sub-rect of pixel data at (dx, dy). */
  putImageData(
    imageData: ImageData,
    dx: number,
    dy: number,
    dirtyX: number,
    dirtyY: number,
    dirtyWidth: number,
    dirtyHeight: number,
  ): void;
}

/**
 * A reusable path description. Can be constructed from another `Path2D`,
 * an SVG path string (`"M10 10 L20 20"`), or empty.
 */
declare class Path2D {
  constructor(path?: Path2D | string);
  addPath(path: Path2D, transform?: DOMMatrix2DInit | DOMMatrixReadOnly): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void;
  bezierCurveTo(
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number,
  ): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  rect(x: number, y: number, w: number, h: number): void;
  roundRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radii?:
      | number
      | { x: number; y: number }
      | Array<number | { x: number; y: number }>,
  ): void;
  isPointInPath(x: number, y: number, fillRule?: CanvasFillRule): boolean;
  isPointInStroke(x: number, y: number, lineWidth?: number): boolean;
}

declare class CanvasGradient {
  /** Adds a new color stop. `offset` must be in [0, 1]. */
  addColorStop(offset: number, color: string): void;
}

/**
 * A pattern created from an `ImageBitmap` with a given repetition mode.
 */
declare class CanvasPattern {
  /** Sets the transformation matrix applied when rendering this pattern. */
  setTransform(transform?: DOMMatrix2DInit | DOMMatrixReadOnly | null): void;
}

/**
 * Dimensions of measured text returned by `measureText`.
 */
declare class TextMetrics {
  /** Pen advance width of the text. */
  readonly width: number;
  readonly actualBoundingBoxLeft: number;
  readonly actualBoundingBoxRight: number;
  /** Font ascent (em-ascent) above the alphabetic baseline, positive. */
  readonly fontBoundingBoxAscent: number;
  /** Font descent (em-descent) below the alphabetic baseline, positive. */
  readonly fontBoundingBoxDescent: number;
  readonly actualBoundingBoxAscent: number;
  readonly actualBoundingBoxDescent: number;
  readonly emHeightAscent: number;
  readonly emHeightDescent: number;
  /** Hanging baseline offset above alphabetic baseline. */
  readonly hangingBaseline: number;
  /** Alphabetic baseline offset (always 0). */
  readonly alphabeticBaseline: number;
  /** Ideographic baseline offset below alphabetic baseline (negative). */
  readonly ideographicBaseline: number;
}

/**
 * A bitmap image resource.
 */
// @ts-ignore ImageBitmap is available in Deno's scope
declare class ImageBitmap {
  /** The width of the image in pixels. */
  readonly width: number;
  /** The height of the image in pixels. */
  readonly height: number;
}

/**
 * ImageData represents the underlying pixel data of a canvas area.
 */
declare class ImageData {
  /** Creates a new blank `ImageData` with the given dimensions. */
  constructor(width: number, height: number);
  /** Creates an `ImageData` wrapping an existing `Uint8ClampedArray`. */
  constructor(data: Uint8ClampedArray, width: number, height?: number);

  /** The width of the ImageData in pixels. */
  readonly width: number;
  /** The height of the ImageData in pixels. */
  readonly height: number;
  /** The one-dimensional array containing the pixel data in RGBA order. */
  readonly data: Uint8ClampedArray;
}

interface DOMMatrix2DInit {
  a?: number;
  b?: number;
  c?: number;
  d?: number;
  e?: number;
  f?: number;
  m11?: number;
  m12?: number;
  m21?: number;
  m22?: number;
  m41?: number;
  m42?: number;
}

declare class DOMMatrixReadOnly {
  constructor(init?: number[] | DOMMatrix2DInit | string);
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
  readonly m11: number;
  readonly m12: number;
  readonly m21: number;
  readonly m22: number;
  readonly m41: number;
  readonly m42: number;
  readonly is2D: boolean;
  readonly isIdentity: boolean;
  multiply(other: DOMMatrix2DInit | DOMMatrixReadOnly): DOMMatrix;
  translate(tx: number, ty?: number): DOMMatrix;
  scale(sx: number, sy?: number): DOMMatrix;
  rotate(angleDegrees: number): DOMMatrix;
  inverse(): DOMMatrix;
  transformPoint(point: { x: number; y: number }): { x: number; y: number };
  toFloat32Array(): Float32Array;
  toString(): string;
}

declare class DOMMatrix extends DOMMatrixReadOnly {
  constructor(init?: number[] | DOMMatrix2DInit | string);
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  multiplySelf(other: DOMMatrix2DInit | DOMMatrixReadOnly): DOMMatrix;
  translateSelf(tx: number, ty?: number): DOMMatrix;
  scaleSelf(sx: number, sy?: number): DOMMatrix;
  rotateSelf(angleDegrees: number): DOMMatrix;
  invertSelf(): DOMMatrix;
}

/**
 * Creates an ImageBitmap from a file path or URL.
 * @param path The file path or URL to load.
 */
declare function createImageBitmap(path: string): ImageBitmap;

/**
 * Options for acquiring a Web Lock
 */
interface LockOptions {
  /**
   * The mode of the lock. Default is "exclusive".
   * Exclusive or shared access to a named resource.
   */
  mode?: "exclusive" | "shared";

  /**
   * If true, the request will fail if the lock cannot be granted immediately.
   * The callback will be invoked with null.
   */
  ifAvailable?: boolean;

  /**
   * If true, any held locks with the same name will be released,
   * and the request will be granted, preempting any queued requests.
   */
  steal?: boolean;

  /**
   * An AbortSignal that can be used to abort the lock request.
   */
  signal?: AbortSignal;
}

/**
 * Information about a lock for query results
 */
interface LockInfo {
  /** The name of the lock */
  name: string;
  /** The mode of the lock */
  mode: "exclusive" | "shared";
  /** An identifier for the client holding or requesting the lock */
  clientId?: string;
}

/**
 * Result of a query operation
 */
interface LockManagerSnapshot {
  /** Currently held locks */
  held: LockInfo[];
  /** Pending lock requests */
  pending: LockInfo[];
}

/**
 * Represents a granted Web Lock
 */
interface Lock {
  /** The name of the lock */
  readonly name: string;
  /** The mode of the lock */
  readonly mode: "exclusive" | "shared";
}

/**
 * The LockManager interface provides methods for requesting locks and querying lock state
 */
interface LockManager {
  /**
   * Request a lock and execute a callback while holding it
   * @param name The name of the lock
   * @param callback The callback to execute while holding the lock
   * @returns A promise that resolves with the return value of the callback
   */
  request<T>(
    name: string,
    callback: (lock: Lock) => T | Promise<T>,
  ): Promise<T>;

  /**
   * Request a lock with options and execute a callback while holding it
   * @param name The name of the lock
   * @param options Options for acquiring the lock
   * @param callback The callback to execute while holding the lock
   * @returns A promise that resolves with the return value of the callback
   */
  request<T>(
    name: string,
    options: LockOptions,
    callback: (lock: Lock | null) => T | Promise<T>,
  ): Promise<T>;

  /**
   * Query the current state of locks
   * @returns A promise that resolves with information about held and pending locks
   */
  query(): Promise<LockManagerSnapshot>;
}

/**
 * TextEncoder interface for encoding strings to UTF-8 bytes
 */
// @ts-ignore Deno type issues
interface TextEncoder {
  /**
   * The encoding name, always "utf-8"
   */
  readonly encoding: string;

  /**
   * Encodes a string into a Uint8Array of UTF-8 bytes
   * @param input The string to encode
   */
  encode(input?: string): Uint8Array;

  /**
   * Encodes a string into a Uint8Array of UTF-8 bytes with streaming support
   * @param source The string to encode
   * @param options Encoding options
   */
  encodeInto(
    source: string,
    destination: Uint8Array,
  ): TextEncoderEncodeIntoResult;
}

/**
 * Result of TextEncoder.encodeInto operation
 */
interface TextEncoderEncodeIntoResult {
  /**
   * Number of UTF-16 code units read from the source
   */
  read: number;

  /**
   * Number of bytes written to the destination
   */
  written: number;
}

/**
 * TextDecoder interface for decoding UTF-8 bytes to strings
 */
// @ts-ignore Deno type issues
interface TextDecoder {
  /**
   * The encoding name
   */
  readonly encoding: string;

  /**
   * Whether the decoder will throw on invalid sequences
   */
  readonly fatal: boolean;

  /**
   * Whether the decoder ignores BOM
   */
  readonly ignoreBOM: boolean;

  /**
   * Decodes a buffer into a string
   * @param input The buffer to decode
   * @param options Decoding options
   */
  decode(input?: BufferSource, options?: TextDecodeOptions): string;
}

/**
 * Options for TextDecoder.decode
 */
interface TextDecodeOptions {
  /**
   * Whether the decoder should continue decoding in subsequent calls
   */
  stream?: boolean;
}

/**
 * Constructor options for TextDecoder
 */
interface TextDecoderOptions {
  /**
   * Whether to throw on invalid sequences
   */
  fatal?: boolean;

  /**
   * Whether to ignore BOM
   */
  ignoreBOM?: boolean;
}

/**
 * TextEncoder constructor
 */
// @ts-ignore Deno type issues
declare const TextEncoder: {
  new (): TextEncoder;
};

/**
 * TextDecoder constructor
 */
// @ts-ignore Deno type issues
declare const TextDecoder: {
  new (label?: string, options?: TextDecoderOptions): TextDecoder;
};

type CompressionFormat = "deflate" | "deflate-raw" | "gzip" | "brotli";
type AllowSharedBufferSource = ArrayBuffer | SharedArrayBuffer | ArrayBufferView;

interface CompressionStream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<BufferSource>;
}
declare const CompressionStream: {
  prototype: CompressionStream;
  new(format: CompressionFormat): CompressionStream;
};
interface DecompressionStream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<BufferSource>;
}
declare const DecompressionStream: {
  prototype: DecompressionStream;
  new(format: CompressionFormat): DecompressionStream;
};
interface TextEncoderStream {
  readonly encoding: "utf-8";
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<string>;
}
declare const TextEncoderStream: {
  prototype: TextEncoderStream;
  new(): TextEncoderStream;
};
interface TextDecoderStream {
  readonly encoding: string;
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;
  readonly readable: ReadableStream<string>;
  readonly writable: WritableStream<AllowSharedBufferSource>;
}
declare const TextDecoderStream: {
  prototype: TextDecoderStream;
  new(label?: string, options?: TextDecoderOptions): TextDecoderStream;
};

/**
 * Buffer source types for crypto operations
 */
// @ts-ignore Deno type issues
type BufferSource = ArrayBufferView | ArrayBuffer;

/**
 * Key formats supported by the Web Crypto API
 */
// @ts-ignore Deno type issues
type KeyFormat = "raw" | "spki" | "pkcs8" | "jwk";

/**
 * Key types
 */
// @ts-ignore Deno type issues
type KeyType = "public" | "private" | "secret";

/**
 * Key usages
 */
// @ts-ignore Deno type issues
type KeyUsage =
  | "encrypt"
  | "decrypt"
  | "sign"
  | "verify"
  | "deriveKey"
  | "deriveBits"
  | "wrapKey"
  | "unwrapKey";

/**
 * Hash algorithm identifiers
 */
// @ts-ignore Deno type issues
type HashAlgorithmIdentifier =
  | AlgorithmIdentifier
  | "SHA-1"
  | "SHA-256"
  | "SHA-384"
  | "SHA-512";

/**
 * Algorithm identifier
 */
// @ts-ignore Deno type issues
type AlgorithmIdentifier = string | Algorithm;

/**
 * Base algorithm interface
 */
interface Algorithm {
  name: string;
}

/**
 * JSON Web Key interface
 */
interface JsonWebKey {
  alg?: string;
  crv?: string;
  d?: string;
  dp?: string;
  dq?: string;
  e?: string;
  ext?: boolean;
  k?: string;
  key_ops?: string[];
  kty?: string;
  n?: string;
  oth?: RsaOtherPrimesInfo[];
  p?: string;
  q?: string;
  qi?: string;
  use?: string;
  x?: string;
  y?: string;
}

/**
 * RSA other primes info
 */
interface RsaOtherPrimesInfo {
  d?: string;
  r?: string;
  t?: string;
}

/**
 * CryptoKey interface
 */
interface CryptoKey {
  readonly algorithm: KeyAlgorithm;
  readonly extractable: boolean;
  readonly type: KeyType;
  readonly usages: KeyUsage[];
}

/**
 * CryptoKeyPair interface
 */
interface CryptoKeyPair {
  // @ts-ignore Deno type issues
  readonly privateKey: CryptoKey;
  // @ts-ignore Deno type issues
  readonly publicKey: CryptoKey;
}

/**
 * Key algorithm interface
 */
interface KeyAlgorithm {
  name: string;
}

/**
 * AES key generation parameters
 */
interface AesKeyGenParams extends Algorithm {
  name: "AES-CTR" | "AES-CBC" | "AES-GCM";
  // @ts-ignore Deno type issues
  length: 128 | 192 | 256;
}

/**
 * AES-CTR parameters
 */
interface AesCtrParams extends Algorithm {
  name: "AES-CTR";
  counter: BufferSource;
  length: number;
}

/**
 * AES-CBC parameters
 */
interface AesCbcParams extends Algorithm {
  name: "AES-CBC";
  iv: BufferSource;
}

/**
 * AES-GCM parameters
 */
interface AesGcmParams extends Algorithm {
  name: "AES-GCM";
  iv: BufferSource;
  additionalData?: BufferSource;
  tagLength?: number;
}

/**
 * RSA hashed key generation parameters
 */
interface RsaHashedKeyGenParams extends Algorithm {
  name: "RSASSA-PKCS1-v1_5" | "RSA-PSS" | "RSA-OAEP";
  modulusLength: number;
  publicExponent: Uint8Array;
  hash: HashAlgorithmIdentifier;
}

/**
 * RSA PKCS#1 v1.5 parameters
 */
interface RsaPkcs1v15Params extends Algorithm {
  name: "RSASSA-PKCS1-v1_5";
}

/**
 * RSA-PSS parameters
 */
interface RsaPssParams extends Algorithm {
  name: "RSA-PSS";
  saltLength: number;
}

/**
 * RSA-OAEP parameters
 */
interface RsaOaepParams extends Algorithm {
  name: "RSA-OAEP";
  // @ts-ignore Deno type issues
  label?: BufferSource;
}

/**
 * HMAC key generation parameters
 */
interface HmacKeyGenParams extends Algorithm {
  name: "HMAC";
  hash: HashAlgorithmIdentifier;
  length?: number;
}

/**
 * HMAC parameters
 */
interface HmacParams extends Algorithm {
  name: "HMAC";
}

/**
 * EC key generation parameters
 */
interface EcKeyGenParams extends Algorithm {
  name: "ECDSA" | "ECDH";
  namedCurve: string;
}

/**
 * ECDSA parameters
 */
interface EcdsaParams extends Algorithm {
  name: "ECDSA";
  hash: HashAlgorithmIdentifier;
}

/**
 * ECDH key derivation parameters
 */
interface EcdhKeyDeriveParams extends Algorithm {
  name: "ECDH";
  public: CryptoKey;
}

/**
 * PBKDF2 parameters
 */
interface Pbkdf2Params extends Algorithm {
  name: "PBKDF2";
  salt: BufferSource;
  iterations: number;
  hash: HashAlgorithmIdentifier;
}

/**
 * SubtleCrypto interface providing low-level cryptographic primitives
 * following the W3C Web Crypto API specification
 */
interface SubtleCrypto {
  /**
   * Decrypts data using the specified algorithm and key
   */
  decrypt(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    data: BufferSource,
  ): Promise<ArrayBuffer>;

  /**
   * Derives a key from a base key using the specified algorithm
   */
  deriveKey(
    algorithm: AlgorithmIdentifier,
    baseKey: CryptoKey,
    derivedKeyType: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey>;

  /**
   * Derives bits from a base key using the specified algorithm
   */
  deriveBits(
    algorithm: AlgorithmIdentifier,
    baseKey: CryptoKey,
    length: number,
  ): Promise<ArrayBuffer>;

  /**
   * Computes a digest of the given data using the specified algorithm
   */
  digest(
    algorithm: AlgorithmIdentifier,
    data: BufferSource,
  ): Promise<ArrayBuffer>;

  /**
   * Encrypts data using the specified algorithm and key
   */
  encrypt(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    data: BufferSource,
  ): Promise<ArrayBuffer>;

  /**
   * Exports a key in the specified format
   */
  exportKey(format: "jwk", key: CryptoKey): Promise<JsonWebKey>;
  exportKey(
    format: Exclude<KeyFormat, "jwk">,
    key: CryptoKey,
  ): Promise<ArrayBuffer>;
  exportKey(
    format: KeyFormat,
    key: CryptoKey,
  ): Promise<JsonWebKey | ArrayBuffer>;

  /**
   * Generates a key or key pair using the specified algorithm
   */
  generateKey(
    algorithm: RsaHashedKeyGenParams | EcKeyGenParams,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKeyPair>;
  generateKey(
    algorithm: AesKeyGenParams | HmacKeyGenParams | Pbkdf2Params,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey>;
  generateKey(
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKeyPair | CryptoKey>;

  /**
   * Imports a key from external data
   */
  importKey(
    format: "jwk",
    keyData: JsonWebKey,
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey>;
  importKey(
    format: Exclude<KeyFormat, "jwk">,
    keyData: BufferSource,
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey>;
  importKey(
    format: KeyFormat,
    keyData: JsonWebKey | BufferSource,
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey>;

  /**
   * Signs data using the specified algorithm and key
   */
  sign(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    data: BufferSource,
  ): Promise<ArrayBuffer>;

  /**
   * Unwraps a wrapped key
   */
  unwrapKey(
    format: KeyFormat,
    wrappedKey: BufferSource,
    unwrappingKey: CryptoKey,
    unwrapAlgorithm: AlgorithmIdentifier,
    unwrappedKeyAlgorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey>;

  /**
   * Verifies a signature using the specified algorithm and key
   */
  verify(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    signature: BufferSource,
    data: BufferSource,
  ): Promise<boolean>;

  /**
   * Wraps a key using the specified algorithm
   */
  wrapKey(
    format: KeyFormat,
    key: CryptoKey,
    wrappingKey: CryptoKey,
    wrapAlgorithm: AlgorithmIdentifier,
  ): Promise<ArrayBuffer>;
}

/**
 * Crypto interface following the W3C Web Crypto API specification
 */
interface Crypto {
  /**
   * The SubtleCrypto interface provides access to common cryptographic primitives
   */
  readonly subtle: SubtleCrypto;

  /**
   * Returns a cryptographically secure random UUID string
   */
  randomUUID(): string;

  /**
   * Fills the given typed array with cryptographically secure random values
   */
  getRandomValues<
    T extends
      | Int8Array
      | Uint8Array
      | Uint8ClampedArray
      | Int16Array
      | Uint16Array
      | Int32Array
      | Uint32Array
      | BigInt64Array
      | BigUint64Array,
  >(array: T): T;
}

/**
 * Global crypto instance following the W3C Web Crypto API specification
 */
// @ts-ignore Deno type issues
declare const crypto: Crypto;

/**
 * Andromeda Performance Entry interface
 * Base interface for all performance timeline entries
 */
interface AndromedaPerformanceEntry {
  readonly name: string;
  readonly entryType: string;
  readonly startTime: number;
  readonly duration: number;
}

/**
 * Andromeda Performance Mark interface
 * Represents a named timestamp in the performance timeline
 */
interface AndromedaPerformanceMark extends AndromedaPerformanceEntry {
  readonly entryType: "mark";
  readonly duration: 0;
  readonly detail?: unknown;
}

/**
 * Andromeda Performance Measure interface
 * Represents a time measurement between two marks or timestamps
 */
interface AndromedaPerformanceMeasure extends AndromedaPerformanceEntry {
  readonly entryType: "measure";
  readonly detail?: unknown;
}

/**
 * Andromeda Performance mark options
 */
interface AndromedaPerformanceMarkOptions {
  detail?: unknown;
  startTime?: number;
}

/**
 * Andromeda Performance measure options
 */
interface AndromedaPerformanceMeasureOptions {
  start?: string | number;
  end?: string | number;
  detail?: unknown;
  duration?: number;
}

/**
 * Andromeda Performance interface
 * Provides high-resolution time measurements and performance monitoring
 */
interface AndromedaPerformance {
  /**
   * Returns a high-resolution timestamp in milliseconds
   */
  now(): number;

  /**
   * Returns the time origin (when the performance measurement started)
   */
  readonly timeOrigin: number;

  /**
   * Creates a named timestamp in the performance timeline
   */
  mark(
    markName: string,
    markOptions?: AndromedaPerformanceMarkOptions,
  ): AndromedaPerformanceMark;

  /**
   * Creates a named timestamp between two marks or times
   */
  measure(
    measureName: string,
    startOrMeasureOptions?: string | AndromedaPerformanceMeasureOptions,
    endMark?: string,
  ): AndromedaPerformanceMeasure;

  /**
   * Removes performance marks from the timeline
   */
  clearMarks(markName?: string): void;

  /**
   * Removes performance measures from the timeline
   */
  clearMeasures(measureName?: string): void;

  /**
   * Returns a list of all performance entries
   */
  getEntries(): AndromedaPerformanceEntry[];

  /**
   * Returns a list of performance entries by type
   */
  getEntriesByType(type: string): AndromedaPerformanceEntry[];

  /**
   * Returns a list of performance entries by name
   */
  getEntriesByName(name: string, type?: string): AndromedaPerformanceEntry[];

  /**
   * Converts the Performance object to a JSON representation
   */
  toJSON(): object;
}

/**
 * Global performance instance following the W3C High Resolution Time API
 */
// @ts-ignore Deno type issues
declare const performance: AndromedaPerformance;

/**
 * AbortSignal interface following the WHATWG DOM Standard
 * https://dom.spec.whatwg.org/#interface-abortsignal
 */
// @ts-ignore Deno type issues
interface AbortSignal extends EventTarget {
  /** Returns true if the signal has been aborted */
  readonly aborted: boolean;

  /** Returns the abort reason if the signal has been aborted */
  readonly reason: any;

  /** Throws the abort reason if the signal has been aborted */
  throwIfAborted(): void;

  /** Event handler for 'abort' events */
  onabort: ((this: AbortSignal, ev: Event) => any) | null;
}

interface AbortSignalEventMap {
  "abort": Event;
}

// @ts-ignore Deno type issues
interface AbortSignal {
  addEventListener<K extends keyof AbortSignalEventMap>(
    type: K,
    listener: (this: AbortSignal, ev: AbortSignalEventMap[K]) => any,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener<K extends keyof AbortSignalEventMap>(
    type: K,
    listener: (this: AbortSignal, ev: AbortSignalEventMap[K]) => any,
    options?: boolean | EventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void;
}

// @ts-ignore Deno type issues
declare const AbortSignal: {
  prototype: AbortSignal;
  new (): AbortSignal;

  /** Creates an already aborted AbortSignal */
  abort(reason?: any): AbortSignal;

  /** Creates an AbortSignal that will be aborted after the specified timeout */
  timeout(milliseconds: number): AbortSignal;

  /** Creates an AbortSignal that will be aborted when any of the provided signals are aborted */
  any(signals: AbortSignal[]): AbortSignal;
};

/**
 * AbortController interface following the WHATWG DOM Standard
 * https://dom.spec.whatwg.org/#interface-abortcontroller
 */
// @ts-ignore Deno type issues
interface AbortController {
  /** The AbortSignal associated with this controller */
  readonly signal: AbortSignal;

  /** Aborts the associated signal */
  abort(reason?: any): void;
}

// @ts-ignore Deno type issues
declare const AbortController: {
  prototype: AbortController;
  new (): AbortController;
};

/**
 * Options for addEventListener that includes AbortSignal support
 */
interface AddEventListenerOptions extends EventListenerOptions {
  once?: boolean;
  passive?: boolean;
  signal?: AbortSignal;
}

/**
 * Brand information for User-Agent Client Hints
 */
interface UADataValues {
  brand: string;
  version: string;
}

/**
 * High entropy values for User-Agent Client Hints
 */
interface UAHighEntropyValues {
  architecture?: string;
  bitness?: string;
  brands?: UADataValues[];
  fullVersionList?: UADataValues[];
  mobile?: boolean;
  model?: string;
  platform?: string;
  platformVersion?: string;
  wow64?: boolean;
  formFactor?: string;
}

/**
 * NavigatorUAData interface for User-Agent Client Hints
 * https://developer.mozilla.org/en-US/docs/Web/API/NavigatorUAData
 */
interface NavigatorUAData {
  /** Returns an array of brand information containing the browser name and version */
  readonly brands: UADataValues[];

  /** Returns true if the user-agent is running on a mobile device */
  readonly mobile: boolean;

  /** Returns the platform brand the user-agent is running on */
  readonly platform: string;

  /** Returns a Promise that resolves with high entropy values */
  getHighEntropyValues(hints: string[]): Promise<UAHighEntropyValues>;

  /** Returns a JSON representation of the low entropy properties */
  toJSON(): { brands: UADataValues[]; mobile: boolean; platform: string };
}

/**
 * Navigator interface following the HTML specification
 * https://html.spec.whatwg.org/multipage/system-state.html#the-navigator-object
 */
interface Navigator {
  /** Returns the complete User-Agent header */
  readonly userAgent: string;

  /** Returns the string "Mozilla" for compatibility */
  readonly appCodeName: string;

  /** Returns the string "Netscape" for compatibility */
  readonly appName: string;

  /** Returns the version of the browser */
  readonly appVersion: string;

  /** Returns the name of the platform */
  readonly platform: string;

  /** Returns the string "Gecko" for compatibility */
  readonly product: string;

  /** Returns the product sub-version */
  readonly productSub: string;

  /** Returns the vendor string */
  readonly vendor: string;

  /** Returns the vendor sub-version */
  readonly vendorSub: string;

  /** Returns a NavigatorUAData object for User-Agent Client Hints */
  readonly userAgentData: NavigatorUAData;
}

/**
 * Global clientInformation instance (alias for navigator)
 */
declare const clientInformation: Navigator;

// SQLite Extension Types
// Matching the Deno/Node.js SQLite API

/** Type for SQLite input values (parameters) */
type SQLInputValue = null | number | bigint | string | Uint8Array | boolean;

/** Type for SQLite output values (results) */
type SQLOutputValue = null | number | bigint | string | Uint8Array | boolean;

/** Options for opening a SQLite database */
interface DatabaseSyncOptions {
  readonly open?: boolean;
  readonly readOnly?: boolean;
  readonly allowExtension?: boolean;
  readonly enableForeignKeyConstraints?: boolean;
  readonly enableDoubleQuotedStringLiterals?: boolean;
}

/** Options for creating custom SQLite functions */
interface FunctionOptions {
  readonly varargs?: boolean;
  readonly deterministic?: boolean;
  readonly directOnly?: boolean;
  readonly useBigIntArguments?: boolean;
}

/** Result type for SQLite operations that modify data */
interface StatementResultingChanges {
  readonly changes: number;
  readonly lastInsertRowid: number | bigint;
}

/** Options for applying changesets */
interface ApplyChangesetOptions {
  readonly filter?: (tableName: string) => boolean;
  readonly onConflict?: number;
}

/** Options for creating sessions */
interface CreateSessionOptions {
  readonly db?: string;
  readonly table?: string;
}

/** SQLite session interface */
interface Session {
  changeset(): Uint8Array;
  patchset(): Uint8Array;
  close(): void;
}

/** Type for custom SQLite functions */
type SqliteFunction = (...args: SQLInputValue[]) => SQLOutputValue;

/**
 * SQLite prepared statement class
 * Provides methods for executing SQL statements with parameters
 */
declare class StatementSync {
  constructor(stmtId: number, dbId: number);

  /**
   * Execute the statement and return all results
   * @param params Parameters to bind to the statement
   * @returns Array of result objects
   */
  all(...params: SQLInputValue[]): unknown[];

  /**
   * Get the expanded SQL with parameters substituted
   */
  get expandedSQL(): string;

  /**
   * Execute the statement and return the first result
   * @param params Parameters to bind to the statement
   * @returns First result object or undefined
   */
  get(...params: SQLInputValue[]): unknown;

  /**
   * Execute the statement and return an iterator over results
   * @param params Parameters to bind to the statement
   * @returns Iterator over result objects
   */
  iterate(...params: SQLInputValue[]): IterableIterator<unknown>;

  /**
   * Execute the statement and return change information
   * @param params Parameters to bind to the statement
   * @returns Information about changes made
   */
  run(...params: SQLInputValue[]): StatementResultingChanges;

  /**
   * Set whether to allow bare named parameters
   * @param allowBare Whether to allow bare parameters
   * @returns This statement for chaining
   */
  setAllowBareNamedParameters(allowBare: boolean): this;

  /**
   * Set whether to read big integers
   * @param readBigInts Whether to read as big integers
   * @returns This statement for chaining
   */
  setReadBigInts(readBigInts: boolean): this;

  /**
   * Get the original SQL source
   */
  get sourceSQL(): string;

  /**
   * Finalize the statement and free resources
   */
  finalize(): void;
}

/**
 * SQLite database class
 * Provides methods for managing SQLite databases
 */
declare class DatabaseSync {
  constructor(filename: string, options?: DatabaseSyncOptions);

  /**
   * Apply a changeset to the database
   * @param changeset The changeset to apply
   * @param options Options for applying the changeset
   */
  applyChangeset(changeset: Uint8Array, options?: ApplyChangesetOptions): void;

  /**
   * Close the database connection
   */
  close(): void;

  /**
   * Create a session for tracking changes
   * @param options Options for the session
   * @returns A new session object
   */
  createSession(options?: CreateSessionOptions): Session;

  /**
   * Enable or disable loading extensions
   * @param enabled Whether to enable extension loading
   */
  enableLoadExtension(enabled: boolean): void;

  /**
   * Execute SQL statements without returning results
   * @param sql The SQL to execute
   */
  exec(sql: string): void;

  /**
   * Register a custom function
   * @param name The function name
   * @param fn The function implementation
   * @param options Function options
   */
  function(name: string, fn: SqliteFunction, options?: FunctionOptions): void;

  /**
   * Load an extension
   * @param path Path to the extension
   * @param entryPoint Optional entry point name
   */
  loadExtension(path: string, entryPoint?: string): void;

  /**
   * Open a database file
   * @param filename The database filename
   * @param options Options for opening
   */
  open(filename: string, options?: DatabaseSyncOptions): void;

  /**
   * Prepare a SQL statement
   * @param sql The SQL statement to prepare
   * @returns A prepared statement
   */
  prepare(sql: string): StatementSync;
}

/**
 * Database constructor alias for compatibility
 */
declare const Database: typeof DatabaseSync;

/**
 * SQLite constants matching the Deno API
 */
declare const constants: {
  readonly SQLITE_CHANGESET_ABORT: 2;
  readonly SQLITE_CHANGESET_CONFLICT: 3;
  readonly SQLITE_CHANGESET_DATA: 4;
  readonly SQLITE_CHANGESET_FOREIGN_KEY: 5;
  readonly SQLITE_CHANGESET_NOTFOUND: 1;
  readonly SQLITE_CHANGESET_OMIT: 0;
  readonly SQLITE_CHANGESET_REPLACE: 1;
};

/**
 * SQLite module containing all SQLite functionality
 */
declare const sqlite: {
  DatabaseSync: typeof DatabaseSync;
  StatementSync: typeof StatementSync;
  Database: typeof DatabaseSync;
  constants: typeof constants;
};

interface QueuingStrategyInit {
  highWaterMark: number;
}
type QueuingStrategySizeCallback<T = any> = (chunk: T) => number;
interface QueuingStrategy<T = any> {
  highWaterMark?: number;
  size?: QueuingStrategySizeCallback<T>;
}
declare class CountQueuingStrategy implements QueuingStrategy {
  constructor(init: QueuingStrategyInit);
  readonly highWaterMark: number;
  readonly size: (chunk?: any) => number;
}
declare class ByteLengthQueuingStrategy implements QueuingStrategy {
  constructor(init: QueuingStrategyInit);
  readonly highWaterMark: number;
  readonly size: QueuingStrategySizeCallback;
}

type ReadableStreamDefaultReadResult<T> =
  | { done: false; value: T }
  | { done: true; value: undefined };
type ReadableStreamBYOBReadResult<T extends ArrayBufferView> =
  | { done: false; value: T }
  | { done: true; value: T | undefined };
type ReadableStreamReadResult<T> = ReadableStreamDefaultReadResult<T>;
interface ReadableStreamBYOBReaderReadOptions {
  min?: number;
}
interface ReadableStreamGetReaderOptions {
  mode?: "byob";
}
interface ReadableStreamIteratorOptions {
  preventCancel?: boolean;
}
interface ReadableStreamAsyncIterator<T> extends AsyncIterableIterator<T> {
  next(): Promise<IteratorResult<T, undefined>>;
  return(value?: any): Promise<IteratorResult<T, any>>;
}
interface UnderlyingSource<T = any> {
  start?(controller: ReadableStreamDefaultController<T>): any;
  pull?(
    controller: ReadableStreamDefaultController<T>,
  ): void | PromiseLike<void>;
  cancel?(reason?: any): void | PromiseLike<void>;
  type?: undefined;
}
interface UnderlyingByteSource {
  type: "bytes";
  autoAllocateChunkSize?: number;
  start?(controller: ReadableByteStreamController): any;
  pull?(controller: ReadableByteStreamController): void | PromiseLike<void>;
  cancel?(reason?: any): void | PromiseLike<void>;
}
interface StreamPipeOptions {
  preventAbort?: boolean;
  preventCancel?: boolean;
  preventClose?: boolean;
  signal?: AbortSignal;
}
interface ReadableWritablePair<R = any, W = any> {
  readable: ReadableStream<R>;
  writable: WritableStream<W>;
}
type ReadableStreamReader<T> =
  | ReadableStreamDefaultReader<T>
  | ReadableStreamBYOBReader;
declare class ReadableStream<T = any> implements AsyncIterable<T> {
  constructor(
    source: UnderlyingByteSource,
    strategy?: { highWaterMark?: number; size?: undefined },
  );
  constructor(source?: UnderlyingSource<T>, strategy?: QueuingStrategy<T>);
  static from<T>(
    iterable: Iterable<T | PromiseLike<T>> | AsyncIterable<T>,
  ): ReadableStream<T>;
  readonly locked: boolean;
  cancel(reason?: any): Promise<void>;
  getReader(options: { mode: "byob" }): ReadableStreamBYOBReader;
  getReader(options?: { mode?: undefined }): ReadableStreamDefaultReader<T>;
  getReader(options?: ReadableStreamGetReaderOptions): ReadableStreamReader<T>;
  pipeTo(
    destination: WritableStream<T>,
    options?: StreamPipeOptions,
  ): Promise<void>;
  pipeThrough<R>(
    pair: ReadableWritablePair<R, T>,
    options?: StreamPipeOptions,
  ): ReadableStream<R>;
  tee(): [ReadableStream<T>, ReadableStream<T>];
  values(
    options?: ReadableStreamIteratorOptions,
  ): ReadableStreamAsyncIterator<T>;
  [Symbol.asyncIterator](
    options?: ReadableStreamIteratorOptions,
  ): ReadableStreamAsyncIterator<T>;
}
declare class ReadableStreamDefaultReader<T = any> {
  constructor(stream: ReadableStream<T>);
  readonly closed: Promise<undefined>;
  read(): Promise<ReadableStreamDefaultReadResult<T>>;
  cancel(reason?: any): Promise<void>;
  releaseLock(): void;
}
declare class ReadableStreamBYOBReader {
  constructor(stream: ReadableStream);
  readonly closed: Promise<undefined>;
  read<T extends ArrayBufferView>(
    view: T,
    options?: ReadableStreamBYOBReaderReadOptions,
  ): Promise<ReadableStreamBYOBReadResult<T>>;
  cancel(reason?: any): Promise<void>;
  releaseLock(): void;
}
declare class ReadableStreamDefaultController<T = any> {
  private constructor();
  readonly desiredSize: number | null;
  close(): void;
  enqueue(chunk?: T): void;
  error(reason?: any): void;
}
declare class ReadableByteStreamController {
  private constructor();
  readonly desiredSize: number | null;
  readonly byobRequest: ReadableStreamBYOBRequest | null;
  close(): void;
  enqueue(chunk: ArrayBufferView): void;
  error(reason?: any): void;
}
declare class ReadableStreamBYOBRequest {
  private constructor();
  readonly view: Uint8Array | null;
  respond(bytesWritten: number): void;
  respondWithNewView(view: ArrayBufferView): void;
}

interface UnderlyingSink<T = any> {
  start?(controller: WritableStreamDefaultController): any;
  write?(
    chunk: T,
    controller: WritableStreamDefaultController,
  ): void | PromiseLike<void>;
  close?(): void | PromiseLike<void>;
  abort?(reason?: any): void | PromiseLike<void>;
  type?: undefined;
}
declare class WritableStream<T = any> {
  constructor(sink?: UnderlyingSink<T>, strategy?: QueuingStrategy<T>);
  readonly locked: boolean;
  getWriter(): WritableStreamDefaultWriter<T>;
  abort(reason?: any): Promise<void>;
  close(): Promise<void>;
}
declare class WritableStreamDefaultWriter<T = any> {
  constructor(stream: WritableStream<T>);
  readonly closed: Promise<undefined>;
  readonly ready: Promise<undefined>;
  readonly desiredSize: number | null;
  write(chunk?: T): Promise<void>;
  close(): Promise<void>;
  abort(reason?: any): Promise<void>;
  releaseLock(): void;
}
declare class WritableStreamDefaultController {
  private constructor();
  readonly signal: AbortSignal;
  error(reason?: any): void;
}

interface Transformer<I = any, O = any> {
  start?(controller: TransformStreamDefaultController<O>): any;
  transform?(
    chunk: I,
    controller: TransformStreamDefaultController<O>,
  ): void | PromiseLike<void>;
  flush?(
    controller: TransformStreamDefaultController<O>,
  ): void | PromiseLike<void>;
  cancel?(reason?: any): void | PromiseLike<void>;
  readableType?: undefined;
  writableType?: undefined;
}
declare class TransformStream<I = any, O = any> {
  constructor(
    transformer?: Transformer<I, O>,
    writableStrategy?: QueuingStrategy<I>,
    readableStrategy?: QueuingStrategy<O>,
  );
  readonly readable: ReadableStream<O>;
  readonly writable: WritableStream<I>;
}
declare class TransformStreamDefaultController<T = any> {
  private constructor();
  readonly desiredSize: number | null;
  enqueue(chunk?: T): void;
  error(reason?: any): void;
  terminate(): void;
}
type ReadableStreamUnderlyingSource<T = any> = UnderlyingSource<T>;
type WritableStreamUnderlyingSink<T = any> = UnderlyingSink<T>;
type PipeOptions = StreamPipeOptions;

interface WorkerOptions {
  /** Andromeda supports only `"module"` workers. */
  type?: "classic" | "module";
  /** Name of the worker; available as `self.name` inside the worker. */
  name?: string;
  credentials?: "omit" | "same-origin" | "include";
}

/**
 * A Worker runs a script on its own OS thread with its own JavaScript
 * realm. Communication uses `postMessage` and structured cloning. See
 * https://developer.mozilla.org/en-US/docs/Web/API/Worker for general
 * usage; Andromeda supports module workers only (for now?).
 */
declare class Worker {
  constructor(scriptURL: string | URL, options?: WorkerOptions);

  /** Send a structured-clone of `message` to the worker. */
  postMessage(message: unknown, transfer?: unknown[]): void;
  postMessage(message: unknown, options?: { transfer?: unknown[] }): void;

  /** Stop the worker immediately. Subsequent postMessage calls are no-ops. */
  terminate(): void;

  onmessage: ((event: MessageEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;

  addEventListener(
    type: "message" | "messageerror" | "error" | string,
    listener: ((event: any) => void) | null,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: "message" | "messageerror" | "error" | string,
    listener: ((event: any) => void) | null,
    options?: boolean | EventListenerOptions,
  ): void;
  dispatchEvent(event: Event): boolean;
}

/** Two entangled MessagePorts; messages on one are delivered on the other. */
declare class MessageChannel {
  constructor();
  readonly port1: MessagePort;
  readonly port2: MessagePort;
}

declare class MessagePort {
  postMessage(message: unknown, transfer?: unknown[]): void;
  postMessage(message: unknown, options?: { transfer?: unknown[] }): void;
  start(): void;
  close(): void;

  onmessage: ((event: MessageEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;

  addEventListener(
    type: string,
    listener: ((event: any) => void) | null,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: ((event: any) => void) | null,
    options?: boolean | EventListenerOptions,
  ): void;
  dispatchEvent(event: Event): boolean;
}

declare const self: typeof globalThis;
declare function postMessage(
  message: unknown,
  transfer?: unknown[],
): void;
declare function postMessage(
  message: unknown,
  options?: { transfer?: unknown[] },
): void;
declare function close(): void;
declare const name: string;
declare let onmessage: ((event: MessageEvent) => void) | null;
declare let onmessageerror: ((event: MessageEvent) => void) | null;

/**
 * The WinterTC Sockets API (https://sockets-api.proposal.wintertc.org/).
 *
 * @example
 * ```ts
 * import { connect } from "andromeda:sockets";
 * const socket = connect("example.com:443", { secureTransport: "on" });
 * await socket.opened;
 * ```
 */
declare module "andromeda:sockets" {
  interface SocketAddress {
    hostname: string;
    port: number;
  }
  type AnySocketAddress = string | SocketAddress;
  interface SocketOptions {
    /** "off" (default), "on" (TLS), or "starttls" (plain until startTls()). */
    secureTransport?: "off" | "on" | "starttls";
    /** Keep the writable open after the peer's FIN. Default false. */
    allowHalfOpen?: boolean;
    sni?: string | null;
    alpn?: string[];
  }
  interface SocketInfo {
    remoteAddress: string | null;
    localAddress: string | null;
    alpn: string | null;
  }
  class Socket {
    private constructor();
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<BufferSource | string>;
    readonly opened: Promise<SocketInfo>;
    readonly closed: Promise<void>;
    readonly upgraded: boolean;
    close(reason?: unknown): Promise<void>;
    startTls(): Socket;
  }
  /** A TypeError whose message starts with "SocketError: ". */
  class SocketError extends TypeError {}
  function connect(address: AnySocketAddress, options?: SocketOptions): Socket;
}

interface URLSearchParams {
  readonly size: number;
  append(name: string, value: string): void;
  delete(name: string, value?: string): void;
  get(name: string): string | null;
  getAll(name: string): string[];
  has(name: string, value?: string): boolean;
  set(name: string, value: string): void;
  sort(): void;
  toString(): string;
  forEach(callback: (value: string, key: string, parent: URLSearchParams) => void, thisArg?: unknown): void;
  keys(): IterableIterator<string>;
  values(): IterableIterator<string>;
  entries(): IterableIterator<[string, string]>;
  [Symbol.iterator](): IterableIterator<[string, string]>;
}
declare const URLSearchParams: {
  prototype: URLSearchParams;
  new(init?: string | Record<string, string> | Iterable<Iterable<string>> | URLSearchParams): URLSearchParams;
};
interface URLPatternInit {
  baseURL?: string;
  protocol?: string;
  username?: string;
  password?: string;
  hostname?: string;
  port?: string;
  pathname?: string;
  search?: string;
  hash?: string;
}
type URLPatternInput = string | URLPatternInit;
interface URLPatternOptions { ignoreCase?: boolean; }
interface URLPatternComponentResult {
  input: string;
  groups: Record<string, string | undefined>;
}
interface URLPatternResult {
  inputs: URLPatternInput[];
  protocol: URLPatternComponentResult;
  username: URLPatternComponentResult;
  password: URLPatternComponentResult;
  hostname: URLPatternComponentResult;
  port: URLPatternComponentResult;
  pathname: URLPatternComponentResult;
  search: URLPatternComponentResult;
  hash: URLPatternComponentResult;
}
interface URLPattern {
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly port: string;
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
  readonly hasRegExpGroups: boolean;
  test(input?: URLPatternInput, baseURL?: string): boolean;
  exec(input?: URLPatternInput, baseURL?: string): URLPatternResult | null;
}
declare const URLPattern: {
  prototype: URLPattern;
  new(input?: URLPatternInput, options?: URLPatternOptions): URLPattern;
  new(input: URLPatternInput, baseURL: string, options?: URLPatternOptions): URLPattern;
};
