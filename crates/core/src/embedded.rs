// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Modules embedded in a compiled binary (`andromeda compile`).
//! Local modules are keyed by their normalized absolute path at compile time, URLs as they are.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

use oxc_allocator::Allocator;
use oxc_parser::Parser;
use oxc_span::SourceType;

static EMBEDDED: OnceLock<HashMap<String, String>> = OnceLock::new();

/// Makes `modules` (key → source) available to the module loader. Only the
/// first call counts.
pub fn set_embedded_modules(modules: HashMap<String, String>) {
    let _ = EMBEDDED.set(modules);
}

/// The source of an embedded module, by key (a normalized path or a URL).
pub fn embedded_module(key: &str) -> Option<&'static str> {
    EMBEDDED.get()?.get(key).map(String::as_str)
}

/// Whether this process is a compiled binary with embedded modules.
pub fn has_embedded_modules() -> bool {
    EMBEDDED.get().is_some()
}

/// `path` with `.` and `..` resolved lexically (without touching the disk).
pub fn normalize_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

// The packed format: a magic, the config, the entry's key, then the modules.

const MAGIC: &[u8; 8] = b"ANDRPK01";

/// What a compiled binary carries.
pub struct EmbeddedProgram {
    pub config: Vec<u8>,
    /// The entry module's key.
    pub entry: String,
    pub modules: HashMap<String, String>,
}

fn push_bytes(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(bytes);
}

impl EmbeddedProgram {
    pub fn pack(&self) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(MAGIC);
        push_bytes(&mut out, &self.config);
        push_bytes(&mut out, self.entry.as_bytes());
        out.extend_from_slice(&(self.modules.len() as u32).to_le_bytes());
        // Sorted, so the same program packs to the same bytes.
        let mut keys: Vec<&String> = self.modules.keys().collect();
        keys.sort();
        for key in keys {
            push_bytes(&mut out, key.as_bytes());
            push_bytes(&mut out, self.modules[key].as_bytes());
        }
        out
    }

    /// Unpacks a blob from `pack`; None for anything else (an older
    /// binary's plain source, say).
    pub fn unpack(data: &[u8]) -> Option<Self> {
        let rest = data.strip_prefix(MAGIC.as_slice())?;
        let mut cursor = Cursor { data: rest, at: 0 };
        let config = cursor.bytes()?.to_vec();
        let entry = String::from_utf8(cursor.bytes()?.to_vec()).ok()?;
        let count = cursor.u32()?;
        let mut modules = HashMap::with_capacity(count as usize);
        for _ in 0..count {
            let key = String::from_utf8(cursor.bytes()?.to_vec()).ok()?;
            let source = String::from_utf8(cursor.bytes()?.to_vec()).ok()?;
            modules.insert(key, source);
        }
        Some(Self {
            config,
            entry,
            modules,
        })
    }
}

struct Cursor<'a> {
    data: &'a [u8],
    at: usize,
}

impl<'a> Cursor<'a> {
    fn u32(&mut self) -> Option<u32> {
        let bytes = self.data.get(self.at..self.at + 4)?;
        self.at += 4;
        Some(u32::from_le_bytes(bytes.try_into().ok()?))
    }

    fn bytes(&mut self) -> Option<&'a [u8]> {
        let len = self.u32()? as usize;
        let bytes = self.data.get(self.at..self.at + len)?;
        self.at += len;
        Some(bytes)
    }
}

// Collecting a program's modules

fn is_url(specifier: &str) -> bool {
    specifier.starts_with("http://") || specifier.starts_with("https://")
}

/// A local module's file, trying the extensions the runtime tries.
fn resolve_file(path: &Path) -> Option<PathBuf> {
    if path.is_file() {
        return Some(path.to_path_buf());
    }
    for ext in ["ts", "js", "mjs", "json"] {
        let candidate = path.with_extension(ext);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    if path.extension().is_some() {
        for ext in ["ts", "js", "mjs", "json"] {
            let mut name = path.as_os_str().to_os_string();
            name.push(".");
            name.push(ext);
            let candidate = PathBuf::from(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// A URL module's source: from the runtime's module cache, else downloaded.
fn fetch_url(url: &str) -> Result<String, String> {
    if let Some(cached) = crate::runtime::remote_cache_read(url) {
        return Ok(cached);
    }
    let mut response = ureq::get(url)
        .call()
        .map_err(|e| format!("couldn't download {url}: {e}"))?;
    let body = response
        .body_mut()
        .read_to_string()
        .map_err(|e| format!("couldn't read {url}: {e}"))?;
    crate::runtime::remote_cache_write(url, &body);
    Ok(body)
}

/// The modules a source imports statically (type-only imports left out),
/// plus its JSX runtime. The `@jsxImportSource` pragma wins over the
/// project's configured source.
fn imports_of(name: &str, source: &str, jsx_import_source: Option<&str>) -> Vec<String> {
    let allocator = Allocator::default();
    let path_part = name.split(['?', '#']).next().unwrap_or(name);
    let source_type = SourceType::from_path(Path::new(path_part))
        .unwrap_or_default()
        .with_module(true);
    let ret = Parser::new(&allocator, source, source_type).parse();
    let mut out: Vec<String> = ret
        .module_record
        .requested_modules
        .iter()
        .filter(|(_, requests)| requests.iter().any(|r| !r.is_type))
        .map(|(specifier, _)| specifier.to_string())
        .collect();
    if source_type.is_jsx() {
        let pragma = source.find("@jsxImportSource").map(|at| {
            source[at + "@jsxImportSource".len()..]
                .trim_start()
                .chars()
                .take_while(|c| !c.is_whitespace() && *c != '*')
                .collect::<String>()
        });
        if let Some(runtime) = pragma
            .as_deref()
            .filter(|pragma| !pragma.is_empty())
            .or(jsx_import_source)
        {
            out.push(format!("{runtime}/jsx-runtime"));
        }
    }
    out.sort();
    out
}

/// Every module `entry` needs, keyed as the runtime will ask for them.
/// Returns the entry's key and the modules. Bare specifiers (built-ins like
/// `andromeda:sockets`) are left to the runtime.
pub fn collect_modules(
    entry: &Path,
    import_map: Option<&crate::ImportMap>,
    jsx_import_source: Option<&str>,
) -> Result<(String, HashMap<String, String>), String> {
    let absolute = if entry.is_absolute() {
        entry.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|e| e.to_string())?
            .join(entry)
    };
    let entry_key = normalize_path(&absolute).to_string_lossy().to_string();
    let mut modules = HashMap::new();
    let mut seen = HashSet::new();
    let mut queue = VecDeque::from([entry_key.clone()]);
    seen.insert(entry_key.clone());
    while let Some(key) = queue.pop_front() {
        let source = if is_url(&key) {
            fetch_url(&key)?
        } else {
            std::fs::read_to_string(&key).map_err(|e| format!("couldn't read {key}: {e}"))?
        };
        for specifier in imports_of(&key, &source, jsx_import_source) {
            // The import map first, as the runtime does: bare specifiers,
            // then (below) paths it remaps.
            let specifier = import_map
                .and_then(|map| map.resolve_specifier(&specifier, Some(&key)))
                .unwrap_or(specifier);
            let resolved = if is_url(&specifier) {
                specifier.clone()
            } else if is_url(&key) {
                match url::Url::parse(&key).and_then(|base| base.join(&specifier)) {
                    Ok(url) => url.to_string(),
                    Err(_) => continue,
                }
            } else if specifier.starts_with("./")
                || specifier.starts_with("../")
                || specifier.starts_with('/')
            {
                let dir = Path::new(&key).parent().unwrap_or(Path::new("/"));
                let joined = normalize_path(&dir.join(&specifier));
                match resolve_file(&joined) {
                    Some(file) => normalize_path(&file).to_string_lossy().to_string(),
                    None => return Err(format!("{key} imports {specifier}, which wasn't found")),
                }
            } else {
                continue; // a built-in or bare specifier: the runtime's business
            };
            let resolved =
                match import_map.and_then(|map| map.remap_resolved(&resolved, Some(&key))) {
                    Some(target) if is_url(&target) => target,
                    Some(target) => match resolve_file(&normalize_path(Path::new(&target))) {
                        Some(file) => normalize_path(&file).to_string_lossy().to_string(),
                        None => {
                            return Err(format!(
                                "{key} imports {target} (mapped), which wasn't found"
                            ));
                        }
                    },
                    None => resolved,
                };
            if seen.insert(resolved.clone()) {
                queue.push_back(resolved);
            }
        }
        modules.insert(key, source);
    }
    Ok((entry_key, modules))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_paths() {
        assert_eq!(
            normalize_path(Path::new("/a/b/../c/./d.ts")),
            PathBuf::from("/a/c/d.ts")
        );
    }

    #[test]
    fn packs_and_unpacks() {
        let program = EmbeddedProgram {
            config: b"{}".to_vec(),
            entry: "/app/main.ts".to_string(),
            modules: HashMap::from([
                ("/app/main.ts".to_string(), "import './a.ts';".to_string()),
                ("https://x.dev/m.ts".to_string(), "export {}".to_string()),
            ]),
        };
        let unpacked = EmbeddedProgram::unpack(&program.pack()).unwrap();
        assert_eq!(unpacked.config, b"{}");
        assert_eq!(unpacked.entry, "/app/main.ts");
        assert_eq!(unpacked.modules, program.modules);
        // An older binary's plain source isn't a packed program.
        assert!(EmbeddedProgram::unpack(b"console.log(1)").is_none());
    }

    #[test]
    fn finds_imports_and_the_jsx_runtime() {
        let source = "/** @jsxImportSource ../ui */\nimport { a } from './a.ts';\nimport type { T } from './t.ts';\nexport * from 'https://x.dev/m.ts';\nconst x = <b/>;";
        assert_eq!(
            imports_of("/app/main.tsx", source, Some("preact")),
            vec!["../ui/jsx-runtime", "./a.ts", "https://x.dev/m.ts"]
        );
    }

    #[test]
    fn uses_the_configured_jsx_runtime_without_a_pragma() {
        let source = "export default <b/>;";
        assert_eq!(
            imports_of("/app/main.tsx", source, Some("preact")),
            vec!["preact/jsx-runtime"]
        );
        // The built-in runtime is the runtime's own module, not one to collect.
        assert!(imports_of("/app/main.tsx", source, None).is_empty());
        // Plain scripts never get a JSX runtime.
        assert!(imports_of("/app/main.ts", "export {}", Some("preact")).is_empty());
    }
}
