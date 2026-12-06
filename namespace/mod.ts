// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// deno-lint-ignore-file no-unused-vars

// Signal type definition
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

// Internal signal listener storage
const signalListeners: Map<Signal, Set<() => void>> = new Map();

/**
 * Represents a spawned child process.
 */
class ChildProcess {
  #rid: string;
  #pid: number;

  constructor(rid: string, pid: number) {
    this.#rid = rid;
    this.#pid = pid;
  }

  /**
   * The operating system process ID of the child process.
   */
  get pid(): number {
    return this.#pid;
  }

  /**
   * A promise that resolves with the exit status when the process completes.
   */
  get status(): Promise<{ success: boolean; code: number; signal: string }> {
    return this.#getStatus();
  }

  async #getStatus(): Promise<{
    success: boolean;
    code: number;
    signal: string;
  }> {
    const result = await __andromeda__.internal_command_wait(this.#rid);
    return JSON.parse(result);
  }

  /**
   * Kills the child process with the given signal.
   * Defaults to "SIGTERM" if no signal is provided.
   */
  kill(signo?: string): void {
    const signal = signo ? signo : "SIGTERM";
    const result = __andromeda__.internal_command_kill(this.#rid, signal);
    if (typeof result === "string" && result.startsWith("Error:")) {
      throw new Error(result);
    }
  }

  /**
   * Waits for the child to exit completely, returning all its output and status.
   */
  async output(): Promise<{
    success: boolean;
    code: number;
    signal: string;
    stdout: string;
    stderr: string;
  }> {
    const result = await __andromeda__.internal_command_child_output(this.#rid);
    return JSON.parse(result);
  }
}

/**
 * A Command is used to configure and spawn subprocesses.
 *
 * @example
 * ```ts
 * const cmd = new Andromeda.Command("echo", { args: ["hello"] });
 * const output = await cmd.output();
 * console.log(output.stdout);
 * ```
 */
class Command {
  #program: string;
  #optsJson: string;

  constructor(
    program: string,
    options?: {
      args?: string[];
      cwd?: string;
      env?: Record<string, string>;
      clearEnv?: boolean;
      stdin?: string;
      stdout?: string;
      stderr?: string;
      uid?: number;
      gid?: number;
      windowsRawArguments?: boolean;
    },
  ) {
    this.#program = program;
    // Serialize options to JSON for the Rust backend
    const opts: Record<string, unknown> = {};
    if (options) {
      if (options.args) opts["args"] = options.args;
      if (options.cwd) opts["cwd"] = options.cwd;
      if (options.env) opts["env"] = options.env;
      if (options.clearEnv) opts["clearEnv"] = options.clearEnv;
      if (options.stdin) opts["stdin"] = options.stdin;
      if (options.stdout) opts["stdout"] = options.stdout;
      if (options.stderr) opts["stderr"] = options.stderr;
      if (options.uid !== undefined) opts["uid"] = options.uid;
      if (options.gid !== undefined) opts["gid"] = options.gid;
      if (options.windowsRawArguments) {
        opts["windowsRawArguments"] = options.windowsRawArguments;
      }
    }
    this.#optsJson = JSON.stringify(opts);
  }

  /**
   * Runs the command and waits for it to complete, returning its output.
   */
  async output(): Promise<{
    success: boolean;
    code: number;
    signal: string;
    stdout: string;
    stderr: string;
  }> {
    const result = await __andromeda__.internal_command_output(
      this.#program,
      this.#optsJson,
    );
    return JSON.parse(result);
  }

  /**
   * Synchronously runs the command and returns its output.
   */
  outputSync(): {
    success: boolean;
    code: number;
    signal: string;
    stdout: string;
    stderr: string;
  } {
    const result = __andromeda__.internal_command_output_sync(
      this.#program,
      this.#optsJson,
    );
    if (typeof result === "string" && result.startsWith("Error:")) {
      throw new Error(result);
    }
    return JSON.parse(result);
  }

  /**
   * Spawns the command as a child process without waiting for completion.
   */
  spawn(): ChildProcess {
    const result = __andromeda__.internal_command_spawn(
      this.#program,
      this.#optsJson,
    );
    if (typeof result === "string" && result.startsWith("Error:")) {
      throw new Error(result);
    }
    const info = JSON.parse(result);
    return new ChildProcess(String(info.rid), info.pid);
  }
}

// TODO This is a workaround to convert Uint8Array to a binary string for the Rust backend.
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

type CronScheduleExpression =
  | number
  | { exact: number | number[] }
  | { start?: number; end?: number; every?: number };

interface CronScheduleObject {
  minute?: CronScheduleExpression;
  hour?: CronScheduleExpression;
  dayOfMonth?: CronScheduleExpression;
  month?: CronScheduleExpression;
  dayOfWeek?: CronScheduleExpression;
}

const CRON_FIELD_BOUNDS: Record<
  "minute" | "hour" | "dayOfMonth" | "month" | "dayOfWeek",
  { min: number; max: number }
> = {
  minute: { min: 0, max: 59 },
  hour: { min: 0, max: 23 },
  dayOfMonth: { min: 1, max: 31 },
  month: { min: 1, max: 12 },
  dayOfWeek: { min: 1, max: 7 },
};

function assertIntegerInRange(
  field: string,
  value: number,
  min: number,
  max: number,
): void {
  if (!Number.isInteger(value)) {
    throw new TypeError(
      `Cron field "${field}" must be an integer, got: ${value}`,
    );
  }
  if (value < min || value > max) {
    throw new RangeError(
      `Cron field "${field}" value ${value} is out of range [${min}, ${max}]`,
    );
  }
}

function expressionToCronField(
  field: string,
  expr: CronScheduleExpression | undefined,
  min: number,
  max: number,
): string {
  if (expr === undefined) {
    return "*";
  }
  if (typeof expr === "number") {
    assertIntegerInRange(field, expr, min, max);
    return String(expr);
  }
  if (typeof expr !== "object" || expr === null) {
    throw new TypeError(
      `Cron field "${field}" must be a number or schedule object, got: ${typeof expr}`,
    );
  }
  const obj = expr as Record<string, unknown>;
  const hasExact = obj.exact !== undefined;
  const hasStart = obj.start !== undefined;
  const hasEnd = obj.end !== undefined;
  const hasEvery = obj.every !== undefined;

  if (hasExact && (hasStart || hasEnd || hasEvery)) {
    throw new TypeError(
      `Cron field "${field}" must use either "exact" or "start"/"end"/"every", not both`,
    );
  }

  if (hasExact) {
    const exact = obj.exact;
    if (typeof exact === "number") {
      assertIntegerInRange(field, exact, min, max);
      return String(exact);
    }
    if (Array.isArray(exact)) {
      if (exact.length === 0) {
        throw new TypeError(
          `Cron field "${field}" exact list must not be empty`,
        );
      }
      for (const v of exact) {
        assertIntegerInRange(field, v as number, min, max);
      }
      return exact.join(",");
    }
    throw new TypeError(
      `Cron field "${field}" exact must be a number or number[]`,
    );
  }

  if (!hasStart && !hasEnd && !hasEvery) {
    throw new TypeError(
      `Cron field "${field}" requires at least one of start, end, or every`,
    );
  }

  if (hasEvery && !hasStart && !hasEnd) {
    const every = obj.every as number;
    if (!Number.isInteger(every) || every < 1) {
      throw new RangeError(
        `Cron field "${field}" every must be a positive integer, got: ${every}`,
      );
    }
    return `*/${every}`;
  }

  if (hasStart && hasEnd) {
    const start = obj.start as number;
    const end = obj.end as number;
    assertIntegerInRange(field, start, min, max);
    assertIntegerInRange(field, end, min, max);
    if (start > end) {
      throw new RangeError(
        `Cron field "${field}" start (${start}) must be <= end (${end})`,
      );
    }
    if (hasEvery) {
      const every = obj.every as number;
      if (!Number.isInteger(every) || every < 1) {
        throw new RangeError(
          `Cron field "${field}" every must be a positive integer, got: ${every}`,
        );
      }
      return `${start}-${end}/${every}`;
    }
    return `${start}-${end}`;
  }

  throw new TypeError(
    `Cron field "${field}" range form must be {every}, {start, end}, or {start, end, every}`,
  );
}

function cronScheduleToString(schedule: CronScheduleObject): string {
  if (schedule === null || typeof schedule !== "object") {
    throw new TypeError(
      `cron schedule must be a string or CronSchedule object, got: ${typeof schedule}`,
    );
  }
  const minute = expressionToCronField(
    "minute",
    schedule.minute,
    CRON_FIELD_BOUNDS.minute.min,
    CRON_FIELD_BOUNDS.minute.max,
  );
  const hour = expressionToCronField(
    "hour",
    schedule.hour,
    CRON_FIELD_BOUNDS.hour.min,
    CRON_FIELD_BOUNDS.hour.max,
  );
  const dayOfMonth = expressionToCronField(
    "dayOfMonth",
    schedule.dayOfMonth,
    CRON_FIELD_BOUNDS.dayOfMonth.min,
    CRON_FIELD_BOUNDS.dayOfMonth.max,
  );
  const month = expressionToCronField(
    "month",
    schedule.month,
    CRON_FIELD_BOUNDS.month.min,
    CRON_FIELD_BOUNDS.month.max,
  );
  const dayOfWeek = expressionToCronField(
    "dayOfWeek",
    schedule.dayOfWeek,
    CRON_FIELD_BOUNDS.dayOfWeek.min,
    CRON_FIELD_BOUNDS.dayOfWeek.max,
  );
  return `${minute} ${hour} ${dayOfMonth} ${month} ${dayOfWeek}`;
}


const ERROR_NAMES = [
  "AddrInUse", "AddrNotAvailable", "AlreadyExists", "BadResource",
  "BrokenPipe", "Busy", "ConnectionAborted", "ConnectionRefused",
  "ConnectionReset", "FilesystemLoop", "Http", "Interrupted", "InvalidData",
  "IsADirectory", "NetworkUnreachable", "NotADirectory", "NotCapable",
  "NotConnected", "NotFound", "NotSupported", "PermissionDenied", "TimedOut",
  "UnexpectedEof", "WouldBlock", "WriteZero",
] as const;

type ErrorClass = new (message?: string, options?: ErrorOptions) => Error;

const errors: Record<string, ErrorClass> = {};
for (const name of ERROR_NAMES) {
  const ErrorKind = class extends Error {
    constructor(message?: string, options?: ErrorOptions) {
      super(message, options);
      this.name = name;
    }
  };
  // Its own `name` (`NotFound`, …), for stack traces and `constructor.name`.
  Object.defineProperty(ErrorKind, "name", { value: name });
  errors[name] = ErrorKind;
}

/** "<Kind>: message" (or an Error carrying it) → the matching error class. */
function ioError(error: unknown): Error {
  const text = error instanceof Error ? error.message : String(error);
  const colon = text.indexOf(": ");
  const kind = colon === -1 ? "" : text.slice(0, colon);
  const message = colon === -1 ? text : text.slice(colon + 2);
  if (kind in errors) return new errors[kind](message);
  if (kind === "TypeError") return new TypeError(message);
  if (error instanceof Error) return error;
  return new Error(kind === "Error" ? message : text);
}

/** A Uint8Array over exactly these bytes (the ops take whole arrays). */
function exactBytes(data: Uint8Array): Uint8Array {
  return data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ?
    data :
    data.slice();
}

/** Attaches `using` support where the engine has `Symbol.dispose`. */
function disposable(klass: { prototype: { close(): void } }): void {
  const dispose = (Symbol as unknown as { dispose?: symbol }).dispose;
  if (typeof dispose === "symbol") {
    Object.defineProperty(klass.prototype, dispose, {
      value(this: { close(): void }) {
        this.close();
      },
      configurable: true,
      writable: true,
    });
  }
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

/** An open file. Get one from `Andromeda.open`. */
class FsFile {
  #rid: number;
  #readable: ReadableStream<Uint8Array> | null = null;
  #writable: WritableStream<Uint8Array> | null = null;

  constructor(token: symbol, rid: number) {
    if (token !== kFile) {
      throw new TypeError("FsFile cannot be constructed; use Andromeda.open");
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
type Addr =
  | { transport: "tcp"; hostname: string; port: number }
  | { transport: "unix"; path: string };

/** "127.0.0.1:22" or "[::1]:22" → a NetAddr. */
function parseNetAddr(text: string): Addr {
  const colon = text.lastIndexOf(":");
  const host = text.slice(0, colon);
  return {
    transport: "tcp",
    hostname: host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host,
    port: Number(text.slice(colon + 1)),
  };
}

function checkPort(port: unknown): number {
  if (!Number.isInteger(port) || (port as number) < 0 || (port as number) > 65535) {
    throw new TypeError(`Invalid port: ${String(port)}`);
  }
  return port as number;
}

interface SocketJson {
  rid: number;
  localAddr: string;
  remoteAddr: string;
  alpn: string | null;
}

async function socketOp<T>(op: string, ...args: unknown[]): Promise<T> {
  try {
    return await __andromeda__[op](...args);
  } catch (error) {
    throw ioError(error);
  }
}

const kConn = Symbol("Conn");
const kRid = Symbol("rid");
const kDetach = Symbol("detach");

/**
 * A connection: TCP or Unix-domain, optionally TLS.
 */
class Conn {
  #rid: number;
  #closed = false;
  #alpn: string | null;
  #tls: boolean;
  #readable: ReadableStream<Uint8Array> | null = null;
  #writable: WritableStream<Uint8Array> | null = null;
  /** This end's address. */
  readonly localAddr: Addr;
  /** The peer's address. */
  readonly remoteAddr: Addr;

  constructor(token: symbol, info: SocketJson, transport: "tcp" | "unix", tls: boolean, path?: string) {
    if (token !== kConn) {
      throw new TypeError("Conn cannot be constructed; use Andromeda.connect or listen");
    }
    this.#rid = info.rid;
    this.#alpn = info.alpn;
    this.#tls = tls;
    if (transport === "unix") {
      this.localAddr = { transport: "unix", path: info.localAddr };
      this.remoteAddr = { transport: "unix", path: info.remoteAddr || path || "" };
    } else {
      this.localAddr = parseNetAddr(info.localAddr);
      this.remoteAddr = parseNetAddr(info.remoteAddr);
    }
  }

  get [kRid](): number {
    return this.#rid;
  }

  /** Hands the connection over (startTls): this object stops using it. */
  [kDetach](): void {
    this.#closed = true;
  }

  /**
   * Reads up to `p.length` bytes into `p`. Resolves with how many were read,
   * or null once the peer has finished sending (or the connection was closed).
   */
  async read(p: Uint8Array): Promise<number | null> {
    if (this.#closed) return null;
    if (p.length === 0) return 0;
    let chunk: Uint8Array;
    try {
      chunk = await __andromeda__.socket_read(this.#rid, p.length);
    } catch (error) {
      if (this.#closed) return null;
      throw ioError(error);
    }
    if (chunk.length === 0) return null;
    p.set(chunk);
    return chunk.length;
  }

  /** Writes all of `p`, resolving with its length once it's sent. */
  async write(p: Uint8Array): Promise<number> {
    if (this.#closed) throw new errors.BadResource("The connection is closed");
    if (p.length === 0) return 0;
    return Number(await socketOp("socket_write", this.#rid, exactBytes(p)));
  }

  /** Stops sending (half-close); the peer sees end of stream, and reading still works. */
  async closeWrite(): Promise<void> {
    await socketOp("socket_close_write", this.#rid);
  }

  /** Closes the connection. Safe to call more than once. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    __andromeda__.socket_close(this.#rid);
  }

  /**
   * Turns Nagle's algorithm off (true, the default) or on. Plain TCP only;
   * TLS and Unix connections ignore it.
   */
  setNoDelay(noDelay = true): void {
    __andromeda__.socket_set_nodelay(this.#rid, noDelay);
  }

  /** TLS connections: the result of the handshake (already complete when connected). */
  handshake(): Promise<{ alpnProtocol: string | null }> {
    if (!this.#tls) return Promise.reject(new TypeError("Not a TLS connection"));
    return Promise.resolve({ alpnProtocol: this.#alpn });
  }

  /** The bytes the peer sends. Closes when the peer stops sending; cancelling closes the connection. */
  get readable(): ReadableStream<Uint8Array> {
    this.#readable ??= new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        const buffer = new Uint8Array(65536);
        const n = await this.read(buffer);
        if (n === null) controller.close();
        else controller.enqueue(buffer.subarray(0, n));
      },
      cancel: () => this.close(),
    });
    return this.#readable;
  }

  /**
   * Chunks written here go to the peer. Closing or aborting it closes the
   * connection (use `closeWrite()` to half-close).
   */
  get writable(): WritableStream<Uint8Array> {
    this.#writable ??= new WritableStream<Uint8Array>({
      write: async (chunk) => {
        await this.write(chunk);
      },
      close: () => this.close(),
      abort: () => this.close(),
    });
    return this.#writable;
  }
}
disposable(Conn);

/** A listening socket. Iterate it to accept connections until it's closed. */
class Listener {
  #rid: number;
  #closed = false;
  #transport: "tcp" | "unix";
  /** The address it's listening on (with the real port when 0 was asked for). */
  readonly addr: Addr;

  constructor(token: symbol, rid: number, addr: string, transport: "tcp" | "unix") {
    if (token !== kConn) {
      throw new TypeError("Listener cannot be constructed; use Andromeda.listen");
    }
    this.#rid = rid;
    this.#transport = transport;
    this.addr = transport === "unix" ? { transport: "unix", path: addr } : parseNetAddr(addr);
  }

  /** Waits for the next connection. Rejects with BadResource once the listener is closed. */
  async accept(): Promise<Conn> {
    if (this.#closed) throw new errors.BadResource("Listener has been closed");
    const info: SocketJson = JSON.parse(await socketOp("socket_accept", this.#rid));
    const path = this.#transport === "unix" ? (this.addr as { path: string }).path : undefined;
    return new Conn(kConn, info, this.#transport, false, path);
  }

  /** Stops listening; a pending accept rejects and iteration ends. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    __andromeda__.socket_listener_close(this.#rid);
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Conn> {
    while (!this.#closed) {
      try {
        yield await this.accept();
      } catch (error) {
        if (this.#closed) return;
        throw error;
      }
    }
  }
}
disposable(Listener);

/** TLS settings shared by `connectTls` and `startTls`. */
interface TlsSettings {
  /** Extra trusted CA certificates (PEM), on top of the bundled Mozilla roots. */
  caCerts?: string[];
  /** ALPN protocols to offer, e.g. ["h2", "http/1.1"]. */
  alpnProtocols?: string[];
  /**
   * Name to verify the certificate against and send as SNI, when it differs
   * from `hostname`.
   */
  serverName?: string;
}

function tlsJson(settings: TlsSettings): string {
  return JSON.stringify({
    serverName: settings.serverName,
    alpn: settings.alpnProtocols ?? [],
    caCerts: settings.caCerts ?? [],
  });
}

/**
 * Andromeda namespace for the Andromeda runtime.
 */
const Andromeda = {
  /**
   * The arguments passed to the script: everything after its path on
   * `andromeda run`.
   */
  args: __andromeda__.internal_get_cli_args?.(),

  /** The Andromeda runtime version from Cargo.toml. */
  version: __andromeda__.internal_get_version?.() as string | undefined,

  /** Locate the executable running this process. */
  execPath(): string {
    return __andromeda__.internal_get_exec_path() as string;
  },

  /**
   * The cwd function returns the current working directory as an absolute path.
   *
   * @example
   * ```ts
   * console.log(Andromeda.cwd());
   * ```
   */
  cwd(): string {
    const result = __andromeda__.internal_get_cwd() as string;
    if (result.startsWith("Error:")) {
      throw new Error(result);
    }
    return result;
  },



  // File operations
  /**
   * The readTextFileSync function reads a text file from the filesystem.
   *
   * @example
   * ```ts
   * const data = Andromeda.readTextFileSync("hello.txt");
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
   * const data = await Andromeda.readTextFile("hello.txt");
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
   * Andromeda.writeTextFileSync("hello.txt", "Hello, World!");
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
   * await Andromeda.writeTextFile("hello.txt", "Hello, World!");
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
   * const data = Andromeda.readFileSync("image.png");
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
   * const data = await Andromeda.readFile("image.png");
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
   * Andromeda.writeFileSync("data.bin", data);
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
   * await Andromeda.writeFile("data.bin", data);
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
   * using file = Andromeda.openSync("log.txt", { append: true, create: true });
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
   * const file = await Andromeda.open("data.bin");
   * const buffer = new Uint8Array(16);
   * await file.seek(100, Andromeda.SeekMode.Start);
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
    return Andromeda.openSync(path, { read: true, write: true, create: true, truncate: true });
  },

  /**
   * Creates (or truncates) a file and opens it for reading and writing.
   *
   * @example
   * ```ts
   * const file = await Andromeda.create("hello.txt");
   * await file.write(new TextEncoder().encode("hi"));
   * file.close();
   * ```
   */
  async create(path: string): Promise<FsFile> {
    return await Andromeda.open(path, { read: true, write: true, create: true, truncate: true });
  },

  /**
   * The copyFileSync function copies a file in the file system.
   *
   * @example
   * ```ts
   * Andromeda.copyFileSync("hello.txt", "world.txt");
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
   * await Andromeda.copyFile("hello.txt", "world.txt");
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
    fsOpSync("remove", path, options.recursive === true);
  },

  /**
   * Removes a file or directory. A non-empty directory
   * needs `{ recursive: true }`.
   *
   * @example
   * ```ts
   * await Andromeda.remove("hello.txt");
   * await Andromeda.remove("build", { recursive: true });
   * ```
   */
  async remove(path: string, options: { recursive?: boolean } = {}): Promise<void> {
    await fsOp("remove", path, options.recursive === true);
  },

  /**
   * The removeAllSync function recursively removes a file or directory from the file system.
   *
   * @example
   * ```ts
   * Andromeda.removeAllSync("my_directory");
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
   * await Andromeda.removeAll("my_directory");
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
    fsOpSync("rename", oldPath, newPath);
  },

  /**
   * Renames (moves) a file or directory.
   *
   * @example
   * ```ts
   * await Andromeda.rename("old.txt", "new.txt");
   * ```
   */
  async rename(oldPath: string, newPath: string): Promise<void> {
    await fsOp("rename", oldPath, newPath);
  },

  /**
   * The existsSync function checks if a file or directory exists in the file system.
   *
   * @example
   * ```ts
   * if (Andromeda.existsSync("hello.txt")) {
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
   * if (await Andromeda.exists("hello.txt")) {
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
    fsOpSync("mkdir", path, options.recursive === true, options.mode ?? "");
  },

  /**
   * Creates a directory. `recursive` creates missing
   * parents (and doesn't fail if it exists); `mode` sets permissions.
   *
   * @example
   * ```ts
   * await Andromeda.mkdir("a/b/c", { recursive: true });
   * ```
   */
  async mkdir(path: string, options: { recursive?: boolean; mode?: number } = {}): Promise<void> {
    await fsOp("mkdir", path, options.recursive === true, options.mode ?? "");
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
   * for await (const entry of Andromeda.readDir(".")) console.log(entry.name);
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
   * const info = await Andromeda.stat("hello.txt");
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
   * Andromeda.mkdirAllSync("path/to/deep/directory");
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
   * await Andromeda.mkdirAll("path/to/deep/directory");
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

  /** Where `seek` counts from. */
  SeekMode,

  /** The open-file class `open` returns. */
  FsFile,

  /** Error classes thrown by filesystem and network APIs. */
  errors,
  // System operations
  /**
   * The `exit` function exits the program with an optional exit code.
   *
   * @example
   * ```ts
   * Andromeda.exit(0);
   * ```
   */
  exit(code?: number): void {
    __andromeda__.internal_exit(code || 0);
  },

  /**
   * The `sleep` function returns a Promise to be resolved after the specified time in milliseconds.
   *
   * @example
   * ```ts
   * Andromeda.sleep(1000).then(() => {
   *  console.log("Hello, World!");
   * });
   * ```
   */
  sleep(duration: number): Promise<void> {
    return __andromeda__.internal_sleep(duration);
  },

  /**
   * Standard input: line reads, raw byte reads, and raw
   * mode for interactive programs.
   *
   * @example
   * ```ts
   * Andromeda.stdin.setRaw(true);
   * const key = new Uint8Array(16);
   * const n = await Andromeda.stdin.read(key); // one keypress (or paste)
   * Andromeda.stdin.setRaw(false);
   * ```
   */
  stdin: {
    /** Reads one line (blocking), without the newline. */
    readLine(): string {
      return __andromeda__.internal_read_line();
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
          const n = await Andromeda.stdin.read(buffer);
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
      if (message instanceof Uint8Array) {
        __andromeda__.tty_write_bytes(1, exactBytes(message));
      } else {
        __andromeda__.internal_write(message);
      }
    },

    writeLine(message: string): void {
      __andromeda__.internal_write_line(message + "\n");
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

  env: {
    /**
     * The `get` function gets the environment variable.
     *
     * @example
     * ```ts
     * const value = Andromeda.env.get("PATH");
     * console.log(value);
     * ```
     */
    get(key: string): string {
      return __andromeda__.internal_get_env(key);
    },

    /**
     * The `set` function sets the environment variable.
     *
     * @example
     * ```ts
     * Andromeda.env.set("HI", "Hello, World!");
     * ```
     */
    set(key: string, value: string): void {
      __andromeda__.internal_set_env(key, value);
    },

    /**
     * The `remove` function deletes the environment variable.
     *
     * @example
     * ```ts
     * Andromeda.env.delete("HI");
     * ```
     */
    remove(key: string): void {
      __andromeda__.internal_delete_env(key);
    }, /**
     * The `keys` function gets the environment variable keys.
     *
     * @example
     * ```ts
     * const keys = Andromeda.env.keys();
     * console.log(keys);
     * ```
     */
    keys(): string[] {
      return __andromeda__.internal_get_env_keys();
    },
  },

  // Cron functions
  /**
   * Create a cron job that will periodically execute the provided handler
   * callback based on the specified schedule.
   *
   * @example
   * ```ts
   * Andromeda.cron("sample cron", "20 * * * *", () => {
   *   console.log("cron job executed");
   * });
   * ```
   *
   * @example
   * ```ts
   * Andromeda.cron("sample cron", { minute: { every: 1 } }, () => {
   *   console.log("cron job executed");
   * });
   * ```
   *
   * `schedule` can be a string in the Unix cron format or in JSON format
   * as specified by interface {@linkcode Andromeda.CronSchedule}, where
   * time is specified using UTC time zone.
   */
  async cron(
    name: string,
    schedule: string | CronScheduleObject,
    handler: () => Promise<void> | void,
  ): Promise<void> {
    const cronString = typeof schedule === "string"
      ? schedule
      : cronScheduleToString(schedule);
    return await __andromeda__.cron(name, cronString, handler);
  },

  // Signal handling functions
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
  addSignalListener(signal: Signal, handler: () => void): void {
    if (typeof handler !== "function") {
      throw new TypeError("Handler must be a function");
    }

    // Get or create the set of listeners for this signal
    let listeners = signalListeners.get(signal);
    if (!listeners) {
      listeners = new Set();
      signalListeners.set(signal, listeners);
    }

    // Add the handler to the set
    listeners.add(handler);

    // Register with the native signal handler (only once per signal type)
    if (listeners.size === 1) {
      const result = __andromeda__.internal_add_signal_listener(signal, () => {
        // Call all registered handlers for this signal
        const currentListeners = signalListeners.get(signal);
        if (currentListeners) {
          for (const listener of currentListeners) {
            try {
              listener();
            } catch (error) {
              console.error(`Error in signal handler for ${signal}:`, error);
            }
          }
        }
      });

      if (typeof result === "string") {
        throw new Error(result);
      }
    }
  },

  /**
   * Removes the given function as a listener of the given signal event.
   *
   * @example
   * ```ts
   * Andromeda.removeSignalListener("SIGTERM", myHandler);
   * ```
   */
  removeSignalListener(signal: Signal, handler: () => void): void {
    const listeners = signalListeners.get(signal);
    if (listeners) {
      listeners.delete(handler);

      // If no more listeners, unregister the native handler
      if (listeners.size === 0) {
        signalListeners.delete(signal);
        __andromeda__.internal_remove_signal_listener(signal, () => {});
      }
    }
  },

  /**
   * Command class for spawning subprocesses.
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
   * console.log(output.stdout);
   * ```
   *
   * @example Spawn a long-running process
   * ```ts
   * const command = new Andromeda.Command("sleep", { args: ["10"] });
   * const child = command.spawn();
   * child.kill();
   * ```
   */
  Command: Command,

  /**
   * Opens a TCP or Unix-domain connection.
   *
   * @example
   * ```ts
   * const conn = await Andromeda.connect({ hostname: "example.com", port: 80 });
   * const unix = await Andromeda.connect({ transport: "unix", path: "/tmp/app.sock" });
   * ```
   */
  async connect(
    options:
      | { hostname?: string; port: number; transport?: "tcp" }
      | { transport: "unix"; path: string },
  ): Promise<Conn> {
    if (options.transport === "unix") {
      const { path } = options as { path: string };
      const info: SocketJson = JSON.parse(
        await socketOp("socket_connect", JSON.stringify({ transport: "unix", path })),
      );
      return new Conn(kConn, info, "unix", false, path);
    }
    if (options.transport !== undefined && options.transport !== "tcp") {
      throw new TypeError(`Unsupported transport: ${options.transport}`);
    }
    const { hostname = "127.0.0.1", port } = options as { hostname?: string; port: number };
    const info: SocketJson = JSON.parse(
      await socketOp("socket_connect", JSON.stringify({ transport: "tcp", hostname, port: checkPort(port) })),
    );
    return new Conn(kConn, info, "tcp", false);
  },

  /**
   * Opens a TLS connection. The certificate is checked
   * against the bundled Mozilla roots plus any `caCerts`.
   *
   * @example
   * ```ts
   * const conn = await Andromeda.connectTls({ hostname: "example.com", port: 443 });
   * ```
   */
  async connectTls(
    options: { hostname?: string; port: number } & TlsSettings,
  ): Promise<Conn> {
    const { hostname = "127.0.0.1", port } = options;
    const info: SocketJson = JSON.parse(
      await socketOp(
        "socket_connect",
        JSON.stringify({
          transport: "tcp",
          hostname,
          port: checkPort(port),
          tls: true,
          ...JSON.parse(tlsJson(options)),
        }),
      ),
    );
    return new Conn(kConn, info, "tcp", true);
  },

  /**
   * Upgrades an open TCP connection to TLS (STARTTLS).
   * The original connection object stops working; use the one returned.
   *
   * @example
   * ```ts
   * const plain = await Andromeda.connect({ hostname: "mail.example.com", port: 587 });
   * // ... EHLO / STARTTLS ...
   * const tls = await Andromeda.startTls(plain, { hostname: "mail.example.com" });
   * ```
   */
  async startTls(conn: Conn, options: { hostname?: string } & TlsSettings = {}): Promise<Conn> {
    const rid = conn[kRid];
    conn[kDetach]();
    const info: SocketJson = JSON.parse(
      await socketOp("socket_start_tls", rid, options.hostname ?? "127.0.0.1", tlsJson(options)),
    );
    return new Conn(kConn, info, "tcp", true);
  },

  /**
   * Listens for TCP or Unix-domain connections. Port 0
   * picks a free port (see `addr`).
   *
   * @example
   * ```ts
   * const listener = Andromeda.listen({ port: 8080 });
   * for await (const conn of listener) {
   *   conn.readable.pipeTo(conn.writable); // echo
   * }
   * ```
   */
  listen(
    options:
      | { hostname?: string; port: number; transport?: "tcp"; reusePort?: boolean }
      | { transport: "unix"; path: string },
  ): Listener {
    let request: Record<string, unknown>;
    let transport: "tcp" | "unix";
    if (options.transport === "unix") {
      transport = "unix";
      request = { transport, path: (options as { path: string }).path };
    } else {
      if (options.transport !== undefined && options.transport !== "tcp") {
        throw new TypeError(`Unsupported transport: ${options.transport}`);
      }
      const tcp = options as { hostname?: string; port: number; reusePort?: boolean };
      transport = "tcp";
      request = {
        transport,
        hostname: tcp.hostname ?? "0.0.0.0",
        port: checkPort(tcp.port),
        reusePort: tcp.reusePort === true,
      };
    }
    const result = JSON.parse(__andromeda__.socket_listen(JSON.stringify(request)));
    if (result.error) throw ioError(result.error);
    return new Listener(kConn, result.rid, result.addr, transport);
  },

  /**
   * Creates an HTTP server that listens for requests.
   *
   * @example
   * ```ts
   * Andromeda.serve((req) => {
   *   return new Response("Hello World");
   * });
   * ```
   *
   * @example With options
   * ```ts
   * Andromeda.serve({
   *   port: 3000,
   *   hostname: "0.0.0.0",
   *   handler: async (req) => {
   *     const body = await req.json();
   *     return new Response(JSON.stringify({ message: "Hello " + body.name }));
   *   }
   * });
   * ```
   */
  get serve() {
    // @ts-ignore internal use
    const httpServe = globalThis.__andromeda_http_serve;
    if (typeof httpServe !== "function") {
      throw new Error(
        "HTTP extension is not available. Make sure the 'serve' feature is enabled.",
      );
    }
    return httpServe;
  },

  /**
   * Upgrades an incoming HTTP Request to a WebSocket connection, matching
   * Deno.upgradeWebSocket. Returns `{ socket, response }` synchronously.
   */
  get upgradeWebSocket() {
    // @ts-ignore internal use
    const upgrade = globalThis.__andromeda_upgrade_websocket;
    if (typeof upgrade !== "function") {
      throw new Error(
        "WebSocket upgrade is not available. Make sure the 'serve' feature is enabled.",
      );
    }
    return upgrade;
  },

  /**
   * Native window class backed by winit. Only available when Andromeda is
   * built with the `window` feature enabled. Extends `EventTarget`; events
   * `close`, `resize`, `keydown`, `keyup`, `mousemove`, `mousedown`,
   * `mouseup` are dispatched during `Andromeda.Window.mainloop`.
   *
   * @example
   * ```ts
   * const w = new Andromeda.Window({ title: "Hi", width: 640, height: 480 });
   * w.addEventListener("close", () => console.log("bye"));
   * await Andromeda.Window.mainloop(() => {
   *   // render this frame
   * });
   * ```
   */
  get Window(): any {
    // @ts-ignore cross-file handoff from ext/window/mod.ts
    const Klass = globalThis.__andromeda_window_class;
    if (typeof Klass !== "function") {
      throw new Error(
        "Window extension is not available. Make sure the 'window' feature is enabled.",
      );
    }
    // @ts-ignore cross-file handoff from ext/window/mod.ts
    const mainloop = globalThis.__andromeda_window_mainloop;
    if (mainloop && !Klass.mainloop) {
      Object.defineProperty(Klass, "mainloop", {
        value: mainloop,
        enumerable: true,
      });
    }
    return Klass;
  },

  /**
   * Shorthand constructor for `new Andromeda.Window(options)`.
   *
   * @example
   * ```ts
   * const win = Andromeda.createWindow({ title: "Hello", width: 320, height: 240 });
   * ```
   */
  createWindow(options: {
    title?: string;
    width?: number;
    height?: number;
    resizable?: boolean;
    visible?: boolean;
  } = {}): any {
    // @ts-ignore cross-file handoff from ext/window/mod.ts
    const Klass = globalThis.__andromeda_window_class;
    if (typeof Klass !== "function") {
      throw new Error(
        "Window extension is not available. Make sure the 'window' feature is enabled.",
      );
    }
    return new Klass(options);
  },
};

/**
 * The `prompt` function prompts the user for input.
 *
 * @example
 * ```ts
 * const name = prompt("What is your name?");
 * console.log(`Hello, ${name}!`);
 * ```
 */
function promptTerminal(message: string): string {
  __andromeda__.internal_print(message + ": ");
  return Andromeda.stdin.readLine();
}

/**
 * The `confirm` function prompts the user for confirmation.
 *
 * @example
 * ```ts
 * if (confirm("Are you sure?")) {
 *  console.log("The user is sure!");
 * }
 * ```
 */
function confirmTerminal(message: string): boolean {
  __andromeda__.internal_print(message + " [y/N]: ");
  const response = Andromeda.stdin.readLine();
  return response.includes("y");
}

/**
 * The `alert` function displays a message to the user and waits for the user to hit enter.
 */
function alertTerminal(message: string) {
  __andromeda__.internal_print(message + " [Enter]");
  Andromeda.stdin.readLine();
}

/**
 * Takes the input data, in the form of a Unicode string containing only characters in the range U+0000 to U+00FF,
 * each representing a binary byte with values 0x00 to 0xFF respectively, and converts it to its base64 representation,
 * which it returns.
 */
function encodeBase64(input: string): string {
  return __andromeda__.internal_btoa(input);
}

/**
 * Takes the input data, in the form of a Unicode string containing base64-encoded binary data,
 * decodes it, and returns a string consisting of characters in the range U+0000 to U+00FF,
 * each representing a binary byte with values 0x00 to 0xFF respectively,
 * corresponding to that binary data.
 */
function decodeBase64(input: string): string {
  return __andromeda__.internal_atob(input);
}

/**
 * Implementation of encodeURIComponent/decodeURIComponent and encodeURI/decodeURI
 * provided here so they are available as builtins to user scripts.
 */
function encodeUriComponent(input: string): string {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(String(input));
  let out = "";
  for (const b of bytes) {
    if (
      (b >= 0x30 && b <= 0x39) ||
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      b === 0x2d ||
      b === 0x5f ||
      b === 0x2e ||
      b === 0x7e
    ) {
      out += String.fromCharCode(b);
    } else {
      out += "%" + b.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return out;
}

function decodeUriComponent(input: string): string {
  const s = String(input);
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "%") {
      const hex = s.slice(i + 1, i + 3);
      const val = parseInt(hex, 16);
      if (!Number.isNaN(val)) {
        bytes.push(val);
        i += 2;
        continue;
      }
    }
    bytes.push(s.charCodeAt(i));
  }
  const decoder = new TextDecoder();
  return decoder.decode(new Uint8Array(bytes));
}

function encodeUri(input: string): string {
  // Preserve reserved URI delimiters rather than encoding them as component data.
  return encodeUriComponent(input)
    .replace(/%3B/g, ";")
    .replace(/%2C/g, ",")
    .replace(/%2F/g, "/")
    .replace(/%3F/g, "?")
    .replace(/%3A/g, ":")
    .replace(/%40/g, "@")
    .replace(/%26/g, "&")
    .replace(/%3D/g, "=")
    .replace(/%2B/g, "+")
    .replace(/%24/g, "$");
}

function decodeUri(input: string): string {
  return decodeUriComponent(input);
}

for (const [available, properties] of [
  [__andromeda__.internal_get_cli_args, [
    "args", "version", "execPath", "cwd", "exit", "env", "addSignalListener",
    "removeSignalListener",
  ]],
  [__andromeda__.fs_op || __andromeda__.internal_read_text_file, [
    "readTextFileSync", "readTextFile", "writeTextFileSync", "writeTextFile",
    "readFileSync", "readFile", "writeFileSync", "writeFile", "copyFileSync", "copyFile",
    "existsSync", "exists", "removeAllSync", "removeAll", "mkdirAllSync", "mkdirAll",
  ]],
  [__andromeda__.fs_op, [
    "openSync", "open", "createSync", "create", "removeSync", "remove", "renameSync",
    "rename", "truncateSync", "truncate", "chmodSync", "chmod", "utimeSync", "utime",
    "symlinkSync", "symlink", "readLinkSync", "readLink", "realPathSync", "realPath",
    "mkdirSync", "mkdir", "readDirSync", "readDir", "statSync", "stat", "lstatSync", "lstat",
    "SeekMode", "FsFile",
  ]],
  [__andromeda__.internal_sleep, ["sleep"]],
  [__andromeda__.internal_read_line && __andromeda__.tty_stdin_read, [
    "stdin", "stdout", "stderr", "consoleSize",
  ]],
  [__andromeda__.cron, ["cron"]],
  [__andromeda__.internal_command_spawn, ["Command"]],
  [__andromeda__.socket_connect, ["connect", "connectTls", "startTls", "listen"]],
  [globalThis.__andromeda_http_serve, ["serve", "upgradeWebSocket"]],
  [globalThis.__andromeda_window_class, ["Window", "createWindow"]],
] as const) {
  if (!available) {
    for (const property of properties) {
      Reflect.deleteProperty(Andromeda, property);
    }
  }
}

if (Andromeda.stdin && __andromeda__.internal_print) {
  Object.assign(globalThis, { prompt: promptTerminal, confirm: confirmTerminal, alert: alertTerminal });
}
if (__andromeda__.internal_btoa && __andromeda__.internal_atob) {
  Object.assign(globalThis, { btoa: encodeBase64, atob: decodeBase64 });
}
if (typeof TextEncoder === "function" && typeof TextDecoder === "function") {
  Object.assign(globalThis, {
    encodeURIComponent: encodeUriComponent,
    decodeURIComponent: decodeUriComponent,
    encodeURI: encodeUri,
    decodeURI: decodeUri,
  });
}

Object.defineProperty(globalThis, "Andromeda", {
  value: Andromeda,
  writable: false,
  enumerable: true,
  configurable: false,
});
