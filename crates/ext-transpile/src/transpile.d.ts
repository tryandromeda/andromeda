// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Auto-generated from Rust native module. Do not edit by hand.

declare module "andromeda:transpile" {
  /** Options controlling TypeScript and JSX transpilation. */
  export interface TranspileOptions {
    /** Filename used to infer TypeScript and JSX syntax. Defaults to "module.tsx". */
    filename?: string;
    /** Automatic JSX runtime import source, such as "preact" or "react". */
    jsxImportSource?: string;
    /** Minify whitespace and comments in emitted JavaScript. */
    minify?: boolean;
  }

  /** Transpile TypeScript and JSX source code to ES module JavaScript via OXC. */
  export function transpile(source: string, options?: TranspileOptions): string;
}
