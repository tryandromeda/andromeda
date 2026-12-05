# Andromeda

<a href="https://github.com/tryandromeda/andromeda"><img align="right" src="./assets/andromeda.svg" alt="Andromeda" width="150"/></a>

[![Discord Server](https://img.shields.io/discord/1264947585882259599.svg?logo=discord&style=flat-square)](https://discord.gg/tgjAnX2Ny3) [![hotpath-cloud](https://img.shields.io/endpoint?url=https://hotpath.rs/badge-cloud.json)](https://hotpath.rs/app/repos/tryandromeda/andromeda)

Andromeda is a JavaScript and TypeScript runtime written in Rust. It runs on
the [Nova](https://trynova.dev/) engine and uses [Oxc](https://oxc.rs) for
parsing, so you can run a `.ts` file directly without a build step or a
`tsconfig.json`.

We're building it to be a small, standards-first runtime for scripts, tools and
servers. It follows [WinterTC](https://wintertc.org/), so code written against
web APIs like `fetch`, `crypto.subtle` and `URL` should feel familiar.

> [!WARNING]
> Andromeda is still early. Things are changing, dont use it in production yet.

If you want to follow along or help out check out the
[Discord](https://discord.gg/tgjAnX2Ny3) server.

## Install

On macOS or Linux:

```sh
curl -fsSL https://tryandromeda.dev/install.sh | bash
```

On Windows, in PowerShell:

```powershell
irm -Uri "https://tryandromeda.dev/install.ps1" | Invoke-Expression
```

Or in CMD:

```bat
curl -L -o install.bat https://tryandromeda.dev/install.bat && install.bat
```

You can also install it with winget or build it with Cargo:

```sh
winget install --id Andromeda.Andromeda
cargo install --git https://github.com/tryandromeda/andromeda andromeda
```

## Run something

```sh
andromeda run hello.ts
```

Here's a small script that draws a couple of shapes using our `OffscreenCanvas` API and saves it to a PNG file:

```ts
const canvas = new OffscreenCanvas(400, 300);
const ctx = canvas.getContext("2d")!;

ctx.fillStyle = "#ff6b6b";
ctx.fillRect(50, 50, 100, 100);

ctx.fillStyle = "#4ecdc4";
ctx.beginPath();
ctx.arc(200, 150, 50, 0, Math.PI * 2);
ctx.fill();

canvas.saveAsPng("output.png");
console.log("Saved output.png");
```

## TypeScript and JSX

Andromeda strips TypeScript types and runs what's left, much like Node's type
stripping but typescript is built into the [javascript engine](https://github.com/trynova/nova). There's no type checking, so keep `tsc` in your editor or CI for
that. Enums work. Syntax that would need code generated for it, like
constructor parameter properties (`constructor(private x: number)`) or
namespaces with runtime code, is reported as a syntax error.

`.jsx` and `.tsx` files work too. By default JSX compiles against a small
built-in runtime. To use a real library, point the runtime at it in
`andromeda.json`:

```json
{
  "runtime": { "jsx_import_source": "preact" },
  "imports": {
    "preact": "https://esm.sh/preact@10",
    "preact/": "https://esm.sh/preact@10/"
  }
}
```

The first entry is for `import { h } from "preact"`, and the second covers
`preact/hooks` and the `preact/jsx-runtime` module that JSX compiles to.

You can also set it for a single file with a pragma. The source still has to
resolve, so use a URL or a specifier your import map knows about:

```tsx
/** @jsxImportSource https://esm.sh/preact@10 */
```

## Tools

The `andromeda` binary includes a few tools to make development easier:

```sh
andromeda repl                  # interactive shell with highlighting and completion
andromeda compile app.ts app    # build a standalone executable
andromeda upgrade               # update to the latest release
```

### Import maps

Map bare specifiers in `andromeda.json`. Paths are relative to the config
file, so `@/utils.ts` means the same file no matter which module imports it
or where you run from.

```json
{
  "imports": {
    "@/": "./src/",
  },
  "scopes": {
    "./vendor/": { "utils": "./vendor/utils.ts" }
  }
}
```

Andromeda uses the nearest `andromeda.json` at or above your entry file. The
longest matching prefix and the most specific scope win.

### Tasks

Like Deno, you can define tasks in `andromeda.json` (or `.toml`, or `.yaml`):

```json
{
  "tasks": {
    "dev": "andromeda run src/main.ts",
    "test": "andromeda run tests/main.ts"
  }
}
```

```sh
andromeda task        # list tasks
andromeda task dev    # run one
```

## Project layout

| Crate                                   | What it does                                   |
| --------------------------------------- | ---------------------------------------------- |
| [`andromeda`](./crates/cli)             | The CLI and developer tools                    |
| [`andromeda-core`](./crates/core)       | The runtime core that drives Nova              |
| [`andromeda-runtime`](./crates/runtime) | Web APIs and the `Andromeda` namespace         |

## Contributing

We'd love the help. Bug fixes, new APIs, better examples and more tests are
all welcome. If you're not sure where to start, ask in
[Discord](https://discord.gg/tgjAnX2Ny3) and we'll point you somewhere useful.

## License

[Mozilla Public License 2.0](./LICENSE.md)
