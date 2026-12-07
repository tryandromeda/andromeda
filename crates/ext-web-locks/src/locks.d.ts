// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Auto-generated from Rust native module. Do not edit by hand.

declare module "andromeda:web-locks" {
  export type LockMode = "exclusive" | "shared";
  export interface LockOptions { mode?: LockMode; ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal; }
  export interface LockInfo { name?: string; mode?: LockMode; clientId?: string; }
  export interface LockManagerSnapshot { held?: LockInfo[]; pending?: LockInfo[]; }

  export class Lock {
    readonly mode: LockMode;
    readonly name: string;
  }

  export class LockManager {
    request<T>(name: string, callback: (lock: Lock) => T | PromiseLike<T>): Promise<T>;
    request<T>(name: string, options: LockOptions, callback: (lock: Lock | null) => T | PromiseLike<T>): Promise<T>;
    query(): Promise<LockManagerSnapshot>;
  }
}
