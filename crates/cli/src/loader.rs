// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::{
    collections::HashSet,
    io::{IsTerminal, Write, stderr},
    path::PathBuf,
    sync::{Arc, Mutex},
};

use andromeda_core::{
    CompositeModuleLoader, FileSystemModuleLoader, HttpModuleLoader, ModuleLoader, ModuleResult,
};
use owo_colors::OwoColorize;
use sha2::{Digest, Sha256};

pub(crate) fn demo_module_loader(reload: bool) -> Arc<dyn ModuleLoader> {
    let mut loader = CompositeModuleLoader::new();
    loader.add_loader(Box::new(CachedHttpLoader {
        http: HttpModuleLoader::new(),
        cache_dir: cache_dir(),
        reload,
        logged: Mutex::new(HashSet::new()),
    }));
    loader.add_loader(Box::new(FileSystemModuleLoader::new(".")));
    Arc::new(loader)
}

struct CachedHttpLoader {
    http: HttpModuleLoader,
    cache_dir: Option<PathBuf>,
    reload: bool,
    logged: Mutex<HashSet<String>>,
}

impl CachedHttpLoader {
    fn log_fetch(&self, action: &str, specifier: &str) {
        if !self.logged.lock().unwrap().insert(specifier.to_string()) {
            return;
        }
        let use_color = stderr().is_terminal() && std::env::var_os("NO_COLOR").is_none();
        if use_color {
            eprintln!("{} {}", action.green().bold(), specifier);
        } else {
            eprintln!("{action} {specifier}");
        }
    }
}

impl ModuleLoader for CachedHttpLoader {
    fn load_module(&self, specifier: &str) -> ModuleResult<String> {
        let is_remote = self.http.module_exists(specifier);
        let cache_path = self
            .cache_dir
            .as_ref()
            .filter(|_| is_remote)
            .map(|directory| directory.join(format!("{:x}", Sha256::digest(specifier.as_bytes()))));
        let was_cached = cache_path.as_ref().is_some_and(|path| path.exists());
        if !self.reload
            && let Some(path) = &cache_path
            && let Ok(source) = std::fs::read_to_string(path)
        {
            return Ok(source);
        }
        if is_remote {
            let action = if self.reload && was_cached {
                "Reload"
            } else {
                "Download"
            };
            self.log_fetch(action, specifier);
        }
        let source = self.http.load_module(specifier)?;
        if let Some(path) = cache_path
            && let Some(directory) = path.parent()
            && std::fs::create_dir_all(directory).is_ok()
            && let Ok(mut temporary) = tempfile::NamedTempFile::new_in(directory)
            && temporary.write_all(source.as_bytes()).is_ok()
        {
            let _ = temporary.persist(path);
        }
        Ok(source)
    }

    fn resolve_specifier(&self, specifier: &str, base: Option<&str>) -> ModuleResult<String> {
        self.http.resolve_specifier(specifier, base)
    }

    fn module_exists(&self, specifier: &str) -> bool {
        self.http.module_exists(specifier)
    }

    fn supported_extensions(&self) -> Vec<&'static str> {
        self.http.supported_extensions()
    }
}

fn cache_dir() -> Option<PathBuf> {
    if let Some(directory) = std::env::var_os("ANDROMEDA_DIR") {
        return Some(PathBuf::from(directory).join("remote"));
    }
    let home = std::env::var_os("HOME").map(PathBuf::from);
    if cfg!(target_os = "macos") {
        return home.map(|path| path.join("Library/Caches/andromeda/remote"));
    }
    if cfg!(windows) {
        return std::env::var_os("LOCALAPPDATA")
            .map(|path| PathBuf::from(path).join("andromeda/remote"));
    }
    std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .or_else(|| home.map(|path| path.join(".cache")))
        .map(|path| path.join("andromeda/remote"))
}
