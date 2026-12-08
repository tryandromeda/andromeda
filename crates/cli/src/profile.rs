// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use andromeda_core::{Extension, PreTickHook};
use andromeda_ext_command::CommandExt;
use andromeda_ext_console::ConsoleExt;
use andromeda_ext_cron::CronExt;
use andromeda_ext_fetch::{FetchExt, FetchOptions, FetchProxyPolicy, FetchProxySettings};
use andromeda_ext_file::FileExt;
#[cfg(not(feature = "virtualfs"))]
use andromeda_ext_fs::FsExt;
use andromeda_ext_net::NetExt;
use andromeda_ext_process::ProcessExt;
use andromeda_ext_sockets::SocketsExt;
use andromeda_ext_streams::StreamsExt;
use andromeda_ext_time::TimeExt;
use andromeda_ext_tls::TlsExt;
use andromeda_ext_tty::TtyExt;
use andromeda_ext_url::URLExt;
#[cfg(feature = "virtualfs")]
use andromeda_ext_virtualfs::VirtualFsExt;
use andromeda_ext_web::WebExt;
use andromeda_ext_web_locks::WebLocksExt;
use andromeda_ext_webidl::WebIDLExt;
use andromeda_ext_workers::{WorkerProfile, WorkersExt};

use crate::loader::demo_module_loader;

pub(crate) fn extensions(args: Vec<String>, reload: bool) -> Vec<Extension> {
    build_extensions(args, reload, true)
}

fn build_extensions(args: Vec<String>, reload: bool, include_window: bool) -> Vec<Extension> {
    let worker_args = args.clone();
    let extensions = vec![
        WebIDLExt::new_extension(),
        ConsoleExt::new_extension(),
        TimeExt::new_extension(),
        URLExt::new_extension(),
        WebExt::new_extension(),
        WebLocksExt::new_extension(),
        FileExt::new_extension(),
        FetchExt::with_options(FetchOptions {
            proxy: FetchProxyPolicy::Resolver(Box::new(proxy_settings)),
        }),
        NetExt::new_extension(),
        SocketsExt::new_extension(),
        StreamsExt::new_extension(),
        TlsExt::new_extension(),
        #[cfg(not(feature = "virtualfs"))]
        FsExt::new_extension(),
        #[cfg(feature = "virtualfs")]
        VirtualFsExt::new_extension(),
        CronExt::new_extension(),
        ProcessExt::with_args(args),
        CommandExt::new_extension(),
        WorkersExt::new_extension(move || WorkerProfile {
            extensions: build_extensions(worker_args.clone(), reload, false),
            builtins: vec![],
            module_loader: Some(demo_module_loader(reload)),
            jsx_import_source: None,
        }),
        TtyExt::new_extension(),
        #[cfg(feature = "transpile")]
        andromeda_ext_transpile::TranspileExt::new_extension(),
        #[cfg(feature = "ffi")]
        andromeda_ext_ffi::FfiExt::new_extension(),
        #[cfg(feature = "serve")]
        andromeda_ext_http::ServeExt::new_extension(),
        #[cfg(feature = "canvas")]
        andromeda_ext_canvas::CanvasExt::new_extension(),
        #[cfg(feature = "crypto")]
        andromeda_ext_crypto::CryptoExt::new_extension(),
        #[cfg(feature = "storage")]
        andromeda_ext_local_storage::LocalStorageExt::new_extension(),
        #[cfg(feature = "storage")]
        andromeda_ext_sqlite::SqliteExt::new_extension(),
        #[cfg(feature = "storage")]
        andromeda_ext_cache_storage::CacheStorageExt::new_extension(),
    ];
    #[cfg(feature = "window")]
    if include_window {
        let mut extensions = extensions;
        extensions.push(andromeda_ext_window::WindowExt::new_extension());
        return extensions;
    }
    #[cfg(not(feature = "window"))]
    let _ = include_window;
    extensions
}

pub(crate) fn pre_tick_hook() -> Option<PreTickHook<()>> {
    #[cfg(feature = "window")]
    {
        Some(Box::new(|host_data| {
            andromeda_ext_window::pump_windowing_state(host_data)
        }))
    }
    #[cfg(not(feature = "window"))]
    None
}

fn proxy_settings() -> FetchProxySettings {
    let read = |name: &str| {
        std::env::var(name)
            .or_else(|_| std::env::var(name.to_ascii_lowercase()))
            .ok()
    };
    FetchProxySettings {
        http: read("HTTP_PROXY"),
        https: read("HTTPS_PROXY"),
        bypass: read("NO_PROXY")
            .map(|value| value.split(',').map(str::to_owned).collect())
            .unwrap_or_default(),
    }
}
