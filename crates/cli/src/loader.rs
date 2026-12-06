// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::{io::Write, path::PathBuf, sync::Arc};

use andromeda_core::{
    CompositeModuleLoader, FileSystemModuleLoader, HttpModuleLoader, ModuleLoader, ModuleResult,
};
use andromeda_runtime::SocketsExt;
use sha2::{Digest, Sha256};

pub(crate) fn demo_module_loader(reload: bool) -> Arc<dyn ModuleLoader> {
    let mut loader = CompositeModuleLoader::new();
    loader.add_loader(Box::new(SocketsExt));
    loader.add_loader(Box::new(CachedHttpLoader {
        http: HttpModuleLoader::new(),
        cache_dir: cache_dir(),
        reload,
    }));
    loader.add_loader(Box::new(FileSystemModuleLoader::new(".")));
    Arc::new(loader)
}

struct CachedHttpLoader {
    http: HttpModuleLoader,
    cache_dir: Option<PathBuf>,
    reload: bool,
}

impl ModuleLoader for CachedHttpLoader {
    fn load_module(&self, specifier: &str) -> ModuleResult<String> {
        let cache_path = self
            .cache_dir
            .as_ref()
            .filter(|_| self.http.module_exists(specifier))
            .map(|directory| directory.join(format!("{:x}", Sha256::digest(specifier.as_bytes()))));
        if !self.reload
            && let Some(path) = &cache_path
            && let Ok(source) = std::fs::read_to_string(path)
        {
            return Ok(source);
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
