// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Auto-generated from Rust native module. Do not edit by hand.

declare module "andromeda:command" {
  /** Options for creating a new Command. */
  export interface CommandOptions {
    /** Arguments to pass to the command. */
    args?: string[];
    /** Working directory for the command. */
    cwd?: string;
    /** Environment variables to pass to the subprocess. */
    env?: Record<string, string>;
    /** Clear environment variables from the parent process. */
    clearEnv?: boolean;
    /** How stdin of the spawned process should be handled. */
    stdin?: "piped" | "inherit" | "null";
    /** How stdout of the spawned process should be handled. */
    stdout?: "piped" | "inherit" | "null";
    /** How stderr of the spawned process should be handled. */
    stderr?: "piped" | "inherit" | "null";
    /** Sets the child process user ID on Unix. */
    uid?: number;
    /** Sets the child process group ID on Unix. */
    gid?: number;
    /** Skips quoting and escaping of arguments on Windows. */
    windowsRawArguments?: boolean;
  }

  /** The exit status of a completed command. */
  export interface CommandStatus {
    /** Whether the command exited with code 0. */
    success: boolean;
    /** The exit code of the command. */
    code: number;
    /** The signal that terminated the child process, or null. */
    signal?: string | null;
  }

  /** The output of a completed command. */
  export interface CommandOutput {
    /** Whether the command exited with code 0. */
    success: boolean;
    /** The exit code of the command. */
    code: number;
    /** The signal that terminated the child process, or null. */
    signal?: string | null;
    /** The captured standard output of the command. */
    stdout: string;
    /** The captured standard error of the command. */
    stderr: string;
  }

  /** Represents a spawned child process. */
  export class ChildProcess {
    /** Kills the child process. */
    kill(signo?: string): void;
    /** Waits for the child to exit completely, returning all its output and status. */
    output(): Promise<CommandOutput>;
    /** The operating system process ID of the child process. */
    readonly pid: number;
    /** A promise that resolves with the exit status when the process completes. */
    readonly status: Promise<CommandStatus>;
  }

  /** A Command is used to configure and spawn subprocesses. */
  export class Command {
    /** Create a new Command for the given program and options. */
    constructor(program: string, options?: CommandOptions);
    /** Runs the command and waits for it to complete, returning its output. */
    output(): Promise<CommandOutput>;
    /** Synchronously runs the command and returns its output. */
    outputSync(): CommandOutput;
    /** Spawns the command as a child process without waiting for completion. */
    spawn(): ChildProcess;
  }
}
