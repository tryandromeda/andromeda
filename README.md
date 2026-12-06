# Andromeda

<a href="https://github.com/tryandromeda/andromeda"><img align="right" src="./assets/andromeda.svg" alt="Andromeda" width="150"/></a>

[![Discord Server](https://img.shields.io/discord/1264947585882259599.svg?logo=discord&style=flat-square)](https://discord.gg/tgjAnX2Ny3) [![hotpath-cloud](https://img.shields.io/endpoint?url=https://hotpath.rs/badge-cloud.json)](https://hotpath.rs/app/repos/tryandromeda/andromeda)

Andromeda is a modular JavaScript runtime written in Rust and powered by [Nova](https://trynova.dev/). Embed the engine in your application and choose which APIs to expose. The reference CLI is a way to try the runtime, not a production toolchain.

| Crate | Responsibility |
| --- | --- |
| [`andromeda-core`](./crates/core) | Execution, module loading interfaces, and extension registration |
| [`andromeda-ext-*`](./crates) | Individually selectable web and host extension crates |
| [`andromeda`](./crates/cli) | Reference CLI with script execution, a REPL, and config loading |

## Embed Andromeda

Try the [Rust host example](./crates/ext-console/examples/host.rs), which depends on Core and the Console extension:

```sh
cargo run -p andromeda-ext-console --example host
```

A host selects extensions in `RuntimeConfig`. An extension can register JavaScript modules alongside its native ops. Selecting `SocketsExt`, for example, makes `andromeda:sockets` importable without a separate loader. To load other imports from files, HTTP, or application memory, supply a `ModuleLoader` in `RuntimeConfig`. Core does not install web or host APIs on its own.

An embedder can depend on Core and only the extension crates it needs, such as `andromeda-ext-fs` or `andromeda-ext-process`. Extension constructors do not depend on the host's custom event type. A host that enables workers supplies their profile.

Core does not install a default profile or a global `Andromeda` object. `Runtime::try_new` returns startup diagnostics, and `Runtime::run` returns structured failures or JavaScript exceptions along with any non-fatal diagnostics. The host chooses how to report them.

### Import host capabilities

| Module | Capability |
| --- | --- |
| `andromeda:fs` | Files, directories, and file handles. Virtual FS exposes a smaller set. |
| `andromeda:process` | Arguments, version, environment, working directory, signals, and exit |
| `andromeda:command` | Spawn commands and collect their output |
| `andromeda:tty` | Standard input and output, terminal size, and raw mode |
| `andromeda:sockets` | WinterTC `connect`, alongside `connectConnection`, `listen`, and TLS helpers |
| `andromeda:http` | HTTP serving and server-side WebSocket upgrades |
| `andromeda:cron`, `andromeda:time` | Scheduled jobs and sleep |
| `andromeda:window` | Native windows and their event loop |

Standard APIs such as `fetch`, `URL`, and `ReadableStream` keep their global names when installed. HTTP serving and WebSockets use the socket and web extensions selected by the host. Fetch only reads `file:` URLs if the host also provides `andromeda:fs`. The separate [Andromeda standard library](https://github.com/tryandromeda/std) is imported like any other library.

## Try the reference CLI

```sh
cargo install --git https://github.com/tryandromeda/andromeda andromeda
andromeda run examples/fizzbuzz.ts
andromeda repl
```

The CLI assembles its own extensions and worker profile. Scripts import host capabilities by module name in the CLI just as they do in a custom host. The default CLI build includes HTTP serving. Canvas, windowing, crypto, storage, and JSX are opt-in build features. `andromeda run --reload` refreshes the CLI's cached HTTP imports.

Use the nearest `andromeda.json` at or above the entry file to configure import maps. Relative map paths are based on the config file, not the working directory. The longest matching prefix and the most specific scope win.

```json
{
  "imports": { "@/": "./src/" },
  "scopes": { "./vendor/": { "utils": "./vendor/utils.ts" } }
}
```

### TypeScript and JSX

The reference CLI runs TypeScript directly with Nova's TypeScript parser. It does not type-check your code. Core does not enable TypeScript by default. The runtime's `extensions` feature enables the parser because the extension sources use TypeScript.

JSX is off by default. Enable `jsx` and configure `runtime.jsx_import_source` for your JSX runtime. Core does not supply a default renderer. The [small JSX example](./examples/jsx) uses a local `jsx-runtime` module:

```sh
cargo run -p andromeda --features jsx --bin andromeda -- run examples/jsx/main.jsx
```

For more examples, see [import maps](./examples/import-map.ts), [Fetch](./examples/fetch), and [HTTP serving](./examples/serve).

## Contributing

Bug fixes, extensions, small examples, and regression tests are welcome. Find us on [Discord](https://discord.gg/tgjAnX2Ny3).

## License

[Mozilla Public License 2.0](./LICENSE.md)
