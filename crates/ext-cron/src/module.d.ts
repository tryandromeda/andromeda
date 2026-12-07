// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Auto-generated from Rust native module. Do not edit by hand.

declare module "andromeda:cron" {
  export type CronScheduleExpression = number | { exact: number | number[] } | { start?: number; end?: number; every?: number };
  export interface CronSchedule {
    minute?: CronScheduleExpression;
    hour?: CronScheduleExpression;
    dayOfMonth?: CronScheduleExpression;
    month?: CronScheduleExpression;
    dayOfWeek?: CronScheduleExpression;
  }

  /** Create a cron job that periodically executes the provided handler on the given UTC schedule. */
  export function cron(name: string, schedule: string | CronSchedule, handler: () => Promise<void> | void): Promise<void>;
}
