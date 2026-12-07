// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

export interface TranspileOptions {
  /** Filename used to infer TypeScript and JSX syntax. Defaults to "module.tsx". */
  filename?: string;
  /** Automatic JSX runtime import source, such as "preact" or "react". */
  jsxImportSource?: string;
  /** Minify whitespace and comments in emitted JavaScript. */
  minify?: boolean;
}

/** Transpile TypeScript and JSX source code to browser-ready ES module JavaScript via OXC. */
export function transpile(source: string, options: TranspileOptions = {}): string {
  const filename = options.filename ?? "module.tsx";
  const jsxImportSource = options.jsxImportSource ?? "";
  const minify = options.minify ? "true" : "false";
  return __andromeda__.internal_transpile(source, filename, jsxImportSource, minify);
}
