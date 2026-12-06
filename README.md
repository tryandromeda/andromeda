# Andromeda

<a href="https://github.com/tryandromeda/andromeda"><img align="right" src="./assets/andromeda.svg" alt="Andromeda" width="150"/></a>

[![Discord Server](https://img.shields.io/discord/1264947585882259599.svg?logo=discord&style=flat-square)](https://discord.gg/tgjAnX2Ny3) [![hotpath-cloud](https://img.shields.io/endpoint?url=https://hotpath.rs/badge-cloud.json)](https://hotpath.rs/app/repos/tryandromeda/andromeda)

Andromeda is a **modular, extensible JavaScript and TypeScript runtime**. Embed it in a Rust application, choose the APIs your scripts can use, or write your own extensions.

- **[Core](./crates/core)** is the runtime for Rust embedders.
- **[Extension crates](#extension-crates)** let you choose capabilities independently. For instance, you can add Console without exposing filesystem, networking, or process APIs.
- **[The reference CLI](./crates/cli)** lets you run scripts and use the REPL without writing a Rust host.

## Embed Andromeda

The [minimal Rust host](./crates/ext-console/examples/host.rs) depends only on Core and the Console extension:

```sh
cargo run -p andromeda-ext-console --example host
```

Choose extensions from the catalog below or write your own in Rust. Scripts use familiar APIs such as `fetch` and `ReadableStream`, alongside named imports such as `andromeda:fs`.

## Extension crates

| Crate | Provides |
| --- | --- |
| [`andromeda-ext-console`](./crates/ext-console) | The `console` API |
| [`andromeda-ext-fetch`](./crates/ext-fetch) | `fetch`, `Request`, `Response`, and `Headers` |
| [`andromeda-ext-fs`](./crates/ext-fs) | Host files, directories, and file handles through `andromeda:fs` |
| [`andromeda-ext-web`](./crates/ext-web) | Events, abort signals, text encoding, performance timing, and structured cloning |
| [`andromeda-ext-url`](./crates/ext-url) | `URL`, `URLSearchParams`, and `URLPattern` |
| [`andromeda-ext-streams`](./crates/ext-streams) | Web Streams, text codecs, and compression streams |
| [`andromeda-ext-time`](./crates/ext-time) | Global timers and `sleep` through `andromeda:time` |
| [`andromeda-ext-process`](./crates/ext-process) | Arguments, environment, working directory, signals, and exit through `andromeda:process` |
| [`andromeda-ext-command`](./crates/ext-command) | Subprocess creation and output through `andromeda:command` |
| [`andromeda-ext-http`](./crates/ext-http) | HTTP serving and WebSocket upgrades through `andromeda:http`, plus the `WebSocket` client |
| [`andromeda-ext-sockets`](./crates/ext-sockets) | WinterTC `connect`, listeners, and TLS socket helpers through `andromeda:sockets` |
| [`andromeda-ext-workers`](./crates/ext-workers) | Web Workers and message channels |
| [`andromeda-ext-crypto`](./crates/ext-crypto) | Web Crypto through `crypto` and `CryptoKey` |
| [`andromeda-ext-file`](./crates/ext-file) | `Blob`, `File`, and `FormData` |
| [`andromeda-ext-tty`](./crates/ext-tty) | Standard input and output, terminal size, and raw mode through `andromeda:tty` |
| [`andromeda-ext-net`](./crates/ext-net) | TCP, UDP, and DNS |
| [`andromeda-ext-tls`](./crates/ext-tls) | TLS transport |
| [`andromeda-ext-local-storage`](./crates/ext-local-storage) | `localStorage` and `sessionStorage` |
| [`andromeda-ext-cache-storage`](./crates/ext-cache-storage) | Cache Storage through `caches` |
| [`andromeda-ext-sqlite`](./crates/ext-sqlite) | SQLite databases and prepared statements |
| [`andromeda-ext-virtualfs`](./crates/ext-virtualfs) | A virtual filesystem through `andromeda:fs` |
| [`andromeda-ext-cron`](./crates/ext-cron) | Cron scheduling through `andromeda:cron` |
| [`andromeda-ext-web-locks`](./crates/ext-web-locks) | The Web Locks API |
| [`andromeda-ext-canvas`](./crates/ext-canvas) | Offscreen Canvas, 2D rendering, and image bitmaps |
| [`andromeda-ext-window`](./crates/ext-window) | Native windows and events through `andromeda:window` |
| [`andromeda-ext-ffi`](./crates/ext-ffi) | Dynamic library loading and foreign function calls |
| [`andromeda-ext-webidl`](./crates/ext-webidl) | Web IDL support |

## Try the reference CLI

```sh
cargo install --git https://github.com/tryandromeda/andromeda andromeda
andromeda run examples/fizzbuzz.ts
andromeda repl
```

The CLI runs JavaScript and TypeScript without type-checking. See the [import maps](./examples/import-map.ts), [Fetch](./examples/fetch), [HTTP server](./examples/serve/basic.ts), and [JSX](./examples/jsx) examples.

## Contributing

Bug fixes, extensions, small examples, and regression tests are welcome. Find us on [Discord](https://discord.gg/tgjAnX2Ny3).

## License

[Mozilla Public License 2.0](./LICENSE.md)
