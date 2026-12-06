# Andromeda

<a href="https://github.com/tryandromeda/andromeda"><img align="right" src="./assets/andromeda.svg" alt="Andromeda" width="150"/></a>

[![Discord Server](https://img.shields.io/discord/1264947585882259599.svg?logo=discord&style=flat-square)](https://discord.gg/tgjAnX2Ny3) [![hotpath-cloud](https://img.shields.io/endpoint?url=https://hotpath.rs/badge-cloud.json)](https://hotpath.rs/app/repos/tryandromeda/andromeda)

Andromeda is a modular JavaScript runtime written in Rust and powered by [Nova](https://trynova.dev/). Embed the engine in your application and choose which APIs to expose. The reference CLI is a way to try the runtime, not a production toolchain.

| Crate | Responsibility |
| --- | --- |
| [`andromeda-core`](./crates/core) | Execution, module loading interfaces, and extension registration |
| [`andromeda-runtime`](./crates/runtime) | Opt-in web and host extensions, plus reference profiles |
| [`andromeda`](./crates/cli) | Reference CLI with script execution, a REPL, and config loading |

## Embed Andromeda

Try the [Rust host example](./crates/runtime/examples/host.rs), which creates a runtime and selects just the Console extension:

```sh
cargo run -p andromeda-runtime --features extensions --example host
```

A host supplies its extensions and, if its scripts use imports, a `ModuleLoader` in `RuntimeConfig`. The loader resolves specifiers to stable identities and provides their source. It can read from files, HTTP, or application memory. A runtime with no loader does not resolve imports, and a runtime with no extensions does not install Andromeda web or host APIs.

Enable `andromeda-runtime`'s `extensions` feature to build the standard extension implementations, then register only the ones you need. `web_extensions()` is a convenience group for Web IDL, URL, web primitives, files, Streams, Fetch, and their transport dependencies. If you use Fetch's proxy support, include the namespace bootstrap for its socket helpers. To expose `andromeda:sockets`, register `SocketsExt` both as an extension and as a `ModuleLoader`. HTTP serving (`serve`), cryptography (`crypto`), SQLite and storage (`storage`), Canvas (`canvas`), and windowing (`window`) are separate Cargo features. An app that enables workers also supplies their profile.

## Try the reference CLI

```sh
cargo install --git https://github.com/tryandromeda/andromeda andromeda
andromeda run examples/fizzbuzz.ts
andromeda repl
```

The CLI selects the reference extension profile. Its default build includes HTTP serving. It does not enable Canvas, windowing, crypto, storage, or JSX unless requested at build time. `andromeda run --reload` refreshes the CLI's cached HTTP imports.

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
