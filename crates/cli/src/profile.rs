// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use andromeda_core::{Extension, PreTickHook};
#[cfg(not(feature = "virtualfs"))]
use andromeda_runtime::FsExt;
#[cfg(feature = "virtualfs")]
use andromeda_runtime::VirtualFsExt;
use andromeda_runtime::{
    CommandExt, ConsoleExt, CronExt, FetchExt, FetchOptions, FetchProxyPolicy, FetchProxySettings,
    FfiExt, FileExt, NetExt, ProcessExt, RuntimeMacroTask, SocketsExt, StreamsExt, TimeExt, TlsExt,
    TtyExt, URLExt, WebExt, WebIDLExt, WebLocksExt, WorkerProfile, WorkersExt,
};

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
        FfiExt::new_extension(),
        #[cfg(feature = "serve")]
        andromeda_runtime::ServeExt::new_extension(),
        #[cfg(feature = "canvas")]
        andromeda_runtime::CanvasExt::new_extension(),
        #[cfg(feature = "crypto")]
        andromeda_runtime::CryptoExt::new_extension(),
        #[cfg(feature = "storage")]
        andromeda_runtime::LocalStorageExt::new_extension(),
        #[cfg(feature = "storage")]
        andromeda_runtime::SqliteExt::new_extension(),
        #[cfg(feature = "storage")]
        andromeda_runtime::CacheStorageExt::new_extension(),
    ];
    #[cfg(feature = "window")]
    if include_window {
        let mut extensions = extensions;
        extensions.push(andromeda_runtime::WindowExt::new_extension());
        return extensions;
    }
    #[cfg(not(feature = "window"))]
    let _ = include_window;
    extensions
}

pub(crate) fn pre_tick_hook() -> Option<PreTickHook<RuntimeMacroTask>> {
    #[cfg(feature = "window")]
    {
        Some(Box::new(andromeda_runtime::pump_windowing_state))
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
