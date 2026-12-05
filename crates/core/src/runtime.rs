// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::{
    any::Any,
    borrow::BorrowMut,
    cell::{Cell, RefCell},
    cmp::Ordering as CmpOrdering,
    collections::{BinaryHeap, HashMap, VecDeque},
    path::{Path, PathBuf},
    str,
    sync::{atomic::Ordering, mpsc::Receiver},
    time::{Duration, Instant},
};

use nova_vm::{
    ecmascript::{
        AbstractModule, Agent, AgentOptions, ExceptionType, GcAgent, GraphLoadingStateRecord,
        HostDefined, HostHooks, InternalMethods, Job, JsError, JsResult, ModuleRequest, Object,
        OrdinaryObject, Promise, PromiseCapability, PromiseRejectionTrackerOperation,
        PropertyDescriptor, PropertyKey, RealmRoot, Referrer, SourceTextModule,
        String as NovaString, Value, finish_loading_imported_module, parse_module, parse_script,
        script_evaluation,
    },
    engine::{Bindable, GcScope, Global, NoGcScope, Scopable},
};

use crate::{
    Extension, HostData, MacroTask, RuntimeError, RuntimeResult, exit_with_parse_errors,
    module::ImportMap,
};

/// Default `jsxImportSource` when a project doesn't configure one.
#[cfg(feature = "jsx")]
const DEFAULT_JSX_IMPORT_SOURCE: &str = "andromeda:jsx";

/// Placeholder module for `andromeda:jsx/jsx-runtime` that builds plain
/// `{ type, props, key }` vnodes. Set `jsxImportSource` to use a real runtime.
#[cfg(feature = "jsx")]
const JSX_RUNTIME_SOURCE: &str = r#"
function jsx(type, props, key) {
  return { type, props: props ?? {}, key: key ?? null };
}
const jsxs = jsx;
const Fragment = "andromeda:fragment";
export { jsx, jsxs, Fragment };
"#;

/// Whether a module specifier/path names a JSX source (`.jsx`/`.tsx`).
/// Set per module since JSX rejects `<Type>value` casts.
#[cfg(feature = "jsx")]
fn is_jsx_specifier(specifier: &str) -> bool {
    let path = specifier.split(['?', '#']).next().unwrap_or(specifier);
    path.ends_with(".jsx") || path.ends_with(".tsx")
}

/// A job scheduled to run after a delay. Used by `enqueue_timeout_job`.
pub(crate) struct TimedJob {
    deadline: Instant,
    job: Job,
}

impl PartialEq for TimedJob {
    fn eq(&self, other: &Self) -> bool {
        self.deadline == other.deadline
    }
}

impl Eq for TimedJob {}

impl PartialOrd for TimedJob {
    fn partial_cmp(&self, other: &Self) -> Option<CmpOrdering> {
        Some(self.cmp(other))
    }
}

impl Ord for TimedJob {
    fn cmp(&self, other: &Self) -> CmpOrdering {
        // Reverse ordering so BinaryHeap (max-heap) acts as a min-heap by deadline
        other.deadline.cmp(&self.deadline)
    }
}

pub struct RuntimeHostHooks<UserMacroTask> {
    /// Every module loaded so far, by `module_cache_key`. The spec requires
    /// each request to resolve to the same Module Record every time.
    pub(crate) module_map: RefCell<HashMap<String, Global<SourceTextModule<'static>>>>,
    pub(crate) promise_job_queue: RefCell<VecDeque<Job>>,
    pub(crate) timeout_job_queue: RefCell<BinaryHeap<TimedJob>>,
    pub host_data: HostData<UserMacroTask>,
    pub(crate) base_path: PathBuf,
    pub(crate) import_map: Option<ImportMap>,
    /// See `RuntimeConfig::jsx_import_source`. Defaults to
    /// `DEFAULT_JSX_IMPORT_SOURCE`; `Runtime::new` overwrites it from config.
    #[cfg(feature = "jsx")]
    pub(crate) jsx_import_source: String,
    /// Net count of rejected promises with no handler yet (up on `Reject`,
    /// down on `Handle`). `Runtime::run` exits non-zero if it's nonzero once drained.
    pub(crate) unhandled_rejection_count: Cell<i64>,
}

impl<UserMacroTask> std::fmt::Debug for RuntimeHostHooks<UserMacroTask> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Runtime").finish()
    }
}

/// Modules built into the runtime, served under their `andromeda:` specifier.
const BUILTIN_MODULES: &[(&str, &str)] = &[
    // WinterTC Sockets API (https://sockets-api.proposal.wintertc.org/)
    (
        "andromeda:sockets",
        include_str!("../../../namespace/sockets.ts"),
    ),
];

/// Where downloaded remote modules are kept:
/// `ANDROMEDA_DIR` if set, else the platform cache directory
/// (`~/Library/Caches/andromeda`, `$XDG_CACHE_HOME/andromeda` or
/// `~/.cache/andromeda`, `%LOCALAPPDATA%\andromeda`).
fn andromeda_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("ANDROMEDA_DIR") {
        return Some(PathBuf::from(dir));
    }
    let home = std::env::var_os("HOME").map(PathBuf::from);
    if cfg!(target_os = "macos") {
        return home.map(|h| h.join("Library/Caches/andromeda"));
    }
    if cfg!(windows) {
        return std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("andromeda"));
    }
    std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .or_else(|| home.map(|h| h.join(".cache")))
        .map(|d| d.join("andromeda"))
}

/// The cache file for a remote module: `remote/<scheme>/<host>/<sha256(url)>`.
fn remote_cache_path(url: &str) -> Option<PathBuf> {
    use sha2::{Digest, Sha256};
    let parsed = url::Url::parse(url).ok()?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return None;
    }
    let host = match parsed.port() {
        Some(port) => format!("{}_PORT{port}", parsed.host_str()?),
        None => parsed.host_str()?.to_string(),
    };
    let digest = Sha256::digest(url.as_bytes());
    let name: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    Some(
        andromeda_dir()?
            .join("remote")
            .join(parsed.scheme())
            .join(host)
            .join(name),
    )
}

/// A cached copy of a remote module, unless `ANDROMEDA_RELOAD` (`--reload`) is set.
pub(crate) fn remote_cache_read(url: &str) -> Option<String> {
    if std::env::var_os("ANDROMEDA_RELOAD").is_some() {
        return None;
    }
    std::fs::read_to_string(remote_cache_path(url)?).ok()
}

/// Best effort: a module that can't be cached still loads.
pub(crate) fn remote_cache_write(url: &str, content: &str) {
    let Some(path) = remote_cache_path(url) else {
        return;
    };
    if let Some(dir) = path.parent()
        && std::fs::create_dir_all(dir).is_ok()
    {
        // Write then rename so a crash can't leave a truncated module cached
        let temp = path.with_extension("tmp");
        if std::fs::write(&temp, content).is_ok() {
            let _ = std::fs::rename(&temp, &path);
        }
    }
}

fn file_url_path(specifier: &str) -> Option<String> {
    let url = url::Url::parse(specifier).ok()?;
    if url.scheme() != "file" {
        return None;
    }
    url.to_file_path()
        .ok()
        .map(|path| path.to_string_lossy().into_owned())
}

/// A path as an absolute, normalized one (URLs as they are), for matching
/// import map keys and scopes, which are absolute.
fn absolute_referrer(referrer: &Path) -> String {
    let text = referrer.to_string_lossy();
    if text.starts_with("http://") || text.starts_with("https://") {
        return text.to_string();
    }
    if referrer.is_absolute() {
        return crate::embedded::normalize_path(referrer)
            .to_string_lossy()
            .to_string();
    }
    let cwd = std::env::current_dir().unwrap_or_default();
    crate::embedded::normalize_path(&cwd.join(referrer))
        .to_string_lossy()
        .to_string()
}

/// The module map's key for a resolved specifier: URLs as they are, file
/// paths canonicalized so different spellings name the same module.
fn module_cache_key(resolved: &str) -> String {
    // A URL isn't a path on disk, so it falls through unchanged.
    std::fs::canonicalize(resolved)
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_else(|_| resolved.to_string())
}

impl<UserMacroTask> RuntimeHostHooks<UserMacroTask> {
    pub fn new(host_data: HostData<UserMacroTask>) -> Self {
        Self {
            module_map: RefCell::default(),
            promise_job_queue: RefCell::default(),
            timeout_job_queue: RefCell::new(BinaryHeap::new()),
            host_data,
            base_path: std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
            import_map: None,
            #[cfg(feature = "jsx")]
            jsx_import_source: DEFAULT_JSX_IMPORT_SOURCE.to_string(),
            unhandled_rejection_count: Cell::new(0),
        }
    }

    pub fn with_base_path(host_data: HostData<UserMacroTask>, base_path: PathBuf) -> Self {
        Self {
            module_map: RefCell::default(),
            promise_job_queue: RefCell::default(),
            timeout_job_queue: RefCell::new(BinaryHeap::new()),
            host_data,
            base_path,
            import_map: None,
            #[cfg(feature = "jsx")]
            jsx_import_source: DEFAULT_JSX_IMPORT_SOURCE.to_string(),
            unhandled_rejection_count: Cell::new(0),
        }
    }

    pub fn with_import_map(
        host_data: HostData<UserMacroTask>,
        base_path: PathBuf,
        import_map: ImportMap,
    ) -> Self {
        Self {
            module_map: RefCell::default(),
            promise_job_queue: RefCell::default(),
            timeout_job_queue: RefCell::new(BinaryHeap::new()),
            host_data,
            base_path,
            import_map: Some(import_map),
            #[cfg(feature = "jsx")]
            jsx_import_source: DEFAULT_JSX_IMPORT_SOURCE.to_string(),
            unhandled_rejection_count: Cell::new(0),
        }
    }

    pub fn pop_promise_job(&self) -> Option<Job> {
        self.promise_job_queue.borrow_mut().pop_front()
    }

    /// Move all timeout jobs whose deadline has passed into the promise job queue.
    /// Returns the number of jobs that were promoted.
    pub fn drain_ready_timeout_jobs(&self) -> usize {
        let now = Instant::now();
        let mut timeout_queue = self.timeout_job_queue.borrow_mut();
        let mut promise_queue = self.promise_job_queue.borrow_mut();
        let mut count = 0;
        while let Some(timed) = timeout_queue.peek() {
            if timed.deadline <= now {
                let timed = timeout_queue.pop().unwrap();
                promise_queue.push_back(timed.job);
                count += 1;
            } else {
                break;
            }
        }
        count
    }

    /// Returns true if there are timeout jobs still waiting to fire.
    pub fn has_pending_timeout_jobs(&self) -> bool {
        !self.timeout_job_queue.borrow().is_empty()
    }

    /// Returns the duration until the next timeout job is ready, or None if the queue is empty.
    pub fn time_until_next_timeout(&self) -> Option<Duration> {
        let queue = self.timeout_job_queue.borrow();
        queue.peek().map(|timed| {
            let now = Instant::now();
            if timed.deadline <= now {
                Duration::ZERO
            } else {
                timed.deadline - now
            }
        })
    }

    pub fn any_pending_macro_tasks(&self) -> bool {
        self.host_data.macro_task_count.load(Ordering::Acquire) > 0
    }

    /// Whether promise jobs left a rejection without a handler. Embedders can
    /// report this without entering the CLI's process-exiting `Runtime::run` loop.
    pub fn has_unhandled_rejections(&self) -> bool {
        self.unhandled_rejection_count.get() > 0
    }

    /// Resolve a module specifier relative to a referrer path
    fn resolve_module_specifier(&self, specifier: &str, referrer_path: &Path) -> String {
        if let Some(path) = file_url_path(specifier) {
            return path;
        }
        // Try import map resolution first for bare specifiers
        if let Some(import_map) = &self.import_map
            && !specifier.starts_with("./")
            && !specifier.starts_with("../")
            && !specifier.starts_with("/")
            && !specifier.contains("://")
        {
            // This is a bare specifier, try import map resolution. Scopes
            // match the importer by its absolute path.
            let base_url = absolute_referrer(referrer_path);
            if let Some(mapped_specifier) = import_map.resolve_specifier(specifier, Some(&base_url))
            {
                // Use the mapped specifier for resolution
                return mapped_specifier;
            }
        }

        // Handle HTTP URLs directly
        if specifier.starts_with("http://") || specifier.starts_with("https://") {
            specifier.to_string()
        } else {
            // Check if referrer is a URL (HTTP/HTTPS)
            let referrer_str = referrer_path.to_string_lossy();
            if referrer_str.starts_with("http://") || referrer_str.starts_with("https://") {
                // Use URL joining for URL-to-URL resolution
                self.resolve_url_specifier(specifier, &referrer_str)
            } else {
                // Use file path resolution for file-to-file resolution
                let resolved = self
                    .resolve_path_specifier(specifier, referrer_path)
                    .to_string_lossy()
                    .to_string();
                // The import map can remap a path too (`"./a.ts": "./b.ts"`).
                let normalized = absolute_referrer(Path::new(&resolved));
                if let Some(import_map) = &self.import_map
                    && let Some(mapped) = import_map
                        .remap_resolved(&normalized, Some(&absolute_referrer(referrer_path)))
                {
                    return mapped;
                }
                resolved
            }
        }
    }

    /// Resolve a path-based specifier (internal helper)
    fn resolve_path_specifier(&self, specifier: &str, referrer_path: &Path) -> PathBuf {
        if specifier.starts_with("http://") || specifier.starts_with("https://") {
            // For HTTP URLs, return the URL as a path-like string
            // We'll handle this specially in the loading logic
            PathBuf::from(specifier)
        } else if specifier.starts_with("./") || specifier.starts_with("../") {
            // Relative import
            let referrer_dir = referrer_path.parent().unwrap_or(&self.base_path);
            referrer_dir.join(specifier)
        } else if specifier.starts_with("/") {
            // Absolute import
            PathBuf::from(specifier)
        } else {
            // Relative to base path or bare specifier
            self.base_path.join(specifier)
        }
    }

    /// Resolve a URL-based specifier (internal helper for URL-to-URL resolution)
    fn resolve_url_specifier(&self, specifier: &str, referrer_url: &str) -> String {
        if let Some(path) = file_url_path(specifier) {
            return path;
        }
        if specifier.starts_with("http://") || specifier.starts_with("https://") {
            // Already a full URL
            specifier.to_string()
        } else {
            // Use URL joining for relative imports
            match url::Url::parse(referrer_url) {
                Ok(base_url) => {
                    match base_url.join(specifier) {
                        Ok(resolved_url) => resolved_url.to_string(),
                        Err(_) => {
                            // If URL joining fails, fall back to simple concatenation
                            // This shouldn't happen with valid URLs, but provides a fallback
                            if let Some(stripped) = specifier.strip_prefix("./") {
                                format!("{}/{}", referrer_url.trim_end_matches('/'), stripped)
                            } else if let Some(stripped) = specifier.strip_prefix("../") {
                                // Simple fallback for parent directory navigation
                                let mut base = referrer_url.trim_end_matches('/');
                                if let Some(last_slash) = base.rfind('/') {
                                    base = &base[..last_slash];
                                }
                                format!("{base}/{stripped}")
                            } else {
                                format!("{}/{}", referrer_url.trim_end_matches('/'), specifier)
                            }
                        }
                    }
                }
                Err(_) => {
                    // If base URL parsing fails, use simple string concatenation as fallback
                    if let Some(stripped) = specifier.strip_prefix("./") {
                        format!("{}/{}", referrer_url.trim_end_matches('/'), stripped)
                    } else if let Some(stripped) = specifier.strip_prefix("../") {
                        // Simple fallback for parent directory navigation
                        let mut base = referrer_url.trim_end_matches('/');
                        if let Some(last_slash) = base.rfind('/') {
                            base = &base[..last_slash];
                        }
                        format!("{base}/{stripped}")
                    } else {
                        format!("{}/{}", referrer_url.trim_end_matches('/'), specifier)
                    }
                }
            }
        }
    }

    /// Resolve module file with proper extension handling
    fn resolve_extensions(&self, path: PathBuf) -> Option<PathBuf> {
        let path_str = path.to_string_lossy();

        // HTTP URLs do not need filesystem extension resolution.
        if path_str.starts_with("http://") || path_str.starts_with("https://") {
            return Some(path);
        }

        // A compiled binary's own modules come first (see embedded.rs).
        if crate::embedded::has_embedded_modules() {
            let base = crate::embedded::normalize_path(&path);
            let mut candidates = vec![base.clone()];
            for ext in &["ts", "js", "mjs", "json"] {
                candidates.push(base.with_extension(ext));
                let mut name = base.as_os_str().to_os_string();
                name.push(".");
                name.push(ext);
                candidates.push(PathBuf::from(name));
            }
            for candidate in candidates {
                if crate::embedded::embedded_module(&candidate.to_string_lossy()).is_some() {
                    return Some(candidate);
                }
            }
        }

        // First try the path as-is
        if path.exists() {
            return Some(path);
        }

        // Get the base path without extension for trying alternatives
        let path_stem = path.with_extension("");

        // Try different extensions in order of preference
        for ext in &["ts", "js", "mjs", "json"] {
            let candidate = path_stem.with_extension(ext);
            if candidate.exists() {
                return Some(candidate);
            }
        }

        // If the original import had an extension but we didn't find it,
        // try the path without extension (for cases like './math' -> './math.ts')
        if path.extension().is_none() {
            for ext in &["ts", "js", "mjs", "json"] {
                let candidate = path.with_extension(ext);
                if candidate.exists() {
                    return Some(candidate);
                }
            }
        }

        None
    }
}

impl<UserMacroTask: 'static> HostHooks for RuntimeHostHooks<UserMacroTask> {
    fn enqueue_generic_job(&self, job: Job) {
        // Enqueue generic jobs into the promise job queue
        // This handles jobs that aren't specifically promise or timeout jobs
        self.promise_job_queue.borrow_mut().push_back(job);
    }

    fn enqueue_promise_job(&self, job: Job) {
        self.promise_job_queue.borrow_mut().push_back(job);
    }

    fn enqueue_timeout_job(&self, job: Job, milliseconds: u64) {
        if milliseconds == 0 {
            // Zero-delay timeouts go directly to the promise queue (like queueMicrotask)
            self.promise_job_queue.borrow_mut().push_back(job);
        } else {
            let deadline = Instant::now() + Duration::from_millis(milliseconds);
            self.timeout_job_queue
                .borrow_mut()
                .push(TimedJob { deadline, job });
        }
    }

    fn get_host_data(&self) -> &dyn Any {
        &self.host_data
    }

    fn promise_rejection_tracker(
        &self,
        _promise: Promise,
        operation: PromiseRejectionTrackerOperation,
    ) {
        let delta = match operation {
            PromiseRejectionTrackerOperation::Reject => 1,
            PromiseRejectionTrackerOperation::Handle => -1,
        };
        self.unhandled_rejection_count
            .set(self.unhandled_rejection_count.get() + delta);
    }

    fn load_imported_module<'gc>(
        &self,
        agent: &mut Agent,
        referrer: Referrer<'gc>,
        module_request: ModuleRequest<'gc>,
        _host_defined: Option<HostDefined>,
        payload: &mut GraphLoadingStateRecord<'gc>,
        gc: NoGcScope<'gc, '_>,
    ) {
        // Get the module specifier from the module request
        let specifier = module_request.specifier(agent);
        let specifier_str = specifier.to_string_lossy(agent);

        // Built-in JSX runtime placeholder, only matched on the default jsxImportSource
        #[cfg(feature = "jsx")]
        if self.jsx_import_source == DEFAULT_JSX_IMPORT_SOURCE
            && specifier_str.as_ref() == "andromeda:jsx/jsx-runtime"
        {
            let source_string = NovaString::from_str(agent, JSX_RUNTIME_SOURCE, gc);
            let realm = agent.current_realm(gc);
            let module_host_defined =
                Some(std::rc::Rc::new("andromeda:jsx/jsx-runtime".to_string()) as HostDefined);
            let result =
                match parse_module(agent, source_string, realm, module_host_defined, None, gc) {
                    Ok(module) => Ok(AbstractModule::from(module)),
                    Err(errors) => Err(agent.throw_exception(
                        ExceptionType::TypeError,
                        format!("Failed to parse builtin andromeda:jsx-runtime: {errors:?}"),
                        gc,
                    )),
                };
            finish_loading_imported_module(agent, referrer, module_request, payload, result, gc);
            return;
        }

        if let Some((name, source)) = BUILTIN_MODULES
            .iter()
            .find(|(name, _)| *name == specifier_str.as_ref())
        {
            let cached = self
                .module_map
                .borrow()
                .get(*name)
                .map(|module| module.get(agent, gc));
            let result = match cached {
                Some(module) => Ok(AbstractModule::from(module)),
                None => {
                    let source_string = NovaString::from_str(agent, source, gc);
                    let realm = agent.current_realm(gc);
                    let host_defined = Some(std::rc::Rc::new(name.to_string()) as HostDefined);
                    match parse_module(agent, source_string, realm, host_defined, None, gc) {
                        Ok(module) => {
                            self.module_map
                                .borrow_mut()
                                .insert(name.to_string(), Global::new(agent, module.unbind()));
                            Ok(AbstractModule::from(module))
                        }
                        Err(errors) => Err(agent.throw_exception(
                            ExceptionType::TypeError,
                            format!("Failed to parse builtin {name}: {errors:?}"),
                            gc,
                        )),
                    }
                }
            };
            finish_loading_imported_module(agent, referrer, module_request, payload, result, gc);
            return;
        }

        // Extract referrer information properly from Nova VM
        let referrer_info = referrer.host_defined(agent);
        let referrer_str = if let Some(host_defined) = referrer_info {
            // Try to get the referrer module path from host_defined
            if let Some(path_rc) = host_defined.downcast_ref::<std::rc::Rc<String>>() {
                path_rc.as_str().to_string()
            } else if let Some(path_rc) = host_defined.downcast_ref::<std::rc::Rc<PathBuf>>() {
                path_rc.to_string_lossy().to_string()
            } else if let Some(string_val) = host_defined.downcast_ref::<String>() {
                string_val.clone()
            } else {
                // Fallback to default base path
                self.base_path.to_string_lossy().to_string()
            }
        } else {
            // Use runtime's base_path as fallback
            self.base_path.to_string_lossy().to_string()
        };

        // Resolve the module specifier using the proper referrer
        let resolved_specifier =
            if referrer_str.starts_with("http://") || referrer_str.starts_with("https://") {
                // Referrer is a URL, use URL-based resolution
                self.resolve_url_specifier(&specifier_str, &referrer_str)
            } else {
                // Referrer is a file path, use file-based resolution
                let referrer_path = PathBuf::from(&referrer_str);
                self.resolve_module_specifier(&specifier_str, &referrer_path)
            };

        // For HTTP URLs, skip extension resolution; for file paths, try to resolve extensions
        let final_specifier = if resolved_specifier.starts_with("http://")
            || resolved_specifier.starts_with("https://")
        {
            resolved_specifier
        } else {
            let path_buf = PathBuf::from(&resolved_specifier);
            match self.resolve_extensions(path_buf) {
                Some(path) => path.to_string_lossy().to_string(),
                None => {
                    // Module not found error
                    let error = agent.throw_exception(
                        ExceptionType::TypeError,
                        format!("Module not found: {resolved_specifier}"),
                        gc,
                    );
                    finish_loading_imported_module(
                        agent,
                        referrer,
                        module_request,
                        payload,
                        Err(error),
                        gc,
                    );
                    return;
                }
            }
        };

        // Already loaded: hand back the same record. The borrow must end before
        // finish_loading_imported_module recurses into further loads.
        let cache_key = module_cache_key(&final_specifier);
        let cached = self
            .module_map
            .borrow()
            .get(&cache_key)
            .map(|module| module.get(agent, gc));
        if let Some(module) = cached {
            finish_loading_imported_module(
                agent,
                referrer,
                module_request,
                payload,
                Ok(AbstractModule::from(module)),
                gc,
            );
            return;
        }

        // Check if this is a JSON module
        let is_json = final_specifier.ends_with(".json");

        // Read the module source - handle both file system and HTTP URLs
        let embedded = crate::embedded::embedded_module(&final_specifier);
        let cached_remote = if embedded.is_some() {
            None
        } else {
            remote_cache_read(&final_specifier)
        };
        let source_text = if let Some(content) = embedded {
            content.to_string()
        } else if let Some(content) = cached_remote {
            content
        } else if final_specifier.starts_with("http://") || final_specifier.starts_with("https://")
        {
            match ureq::get(&final_specifier).call() {
                Ok(mut response) => match response.body_mut().read_to_string() {
                    Ok(content) => {
                        remote_cache_write(&final_specifier, &content);
                        content
                    }
                    Err(error) => {
                        let rt_err = crate::error::RuntimeError::http_module_load_error(
                            final_specifier.clone(),
                            "read_body",
                            error.to_string(),
                        );
                        let error =
                            agent.throw_exception(ExceptionType::TypeError, rt_err.to_string(), gc);
                        finish_loading_imported_module(
                            agent,
                            referrer,
                            module_request,
                            payload,
                            Err(error),
                            gc,
                        );
                        return;
                    }
                },
                Err(error) => {
                    let rt_err = crate::error::RuntimeError::http_module_load_error(
                        final_specifier.clone(),
                        "fetch",
                        error.to_string(),
                    );
                    let error =
                        agent.throw_exception(ExceptionType::TypeError, rt_err.to_string(), gc);
                    finish_loading_imported_module(
                        agent,
                        referrer,
                        module_request,
                        payload,
                        Err(error),
                        gc,
                    );
                    return;
                }
            }
        } else {
            let file_path = PathBuf::from(&final_specifier);
            match std::fs::read_to_string(&file_path) {
                Ok(content) => content,
                Err(error) => {
                    let error = agent.throw_exception(
                        ExceptionType::TypeError,
                        format!("Failed to read module {}: {}", file_path.display(), error),
                        gc,
                    );
                    finish_loading_imported_module(
                        agent,
                        referrer,
                        module_request,
                        payload,
                        Err(error),
                        gc,
                    );
                    return;
                }
            }
        };

        // Handle JSON modules specially
        let final_source = if is_json {
            // For JSON modules, wrap the JSON in a JavaScript module that exports it as default
            format!("export default {source_text};")
        } else {
            source_text
        };

        // Convert to Nova string
        let source_string = NovaString::from_string(agent, final_source, gc);

        // Get the realm from the referrer
        let realm = agent.current_realm(gc);

        // Parse the module with proper host_defined containing the resolved specifier
        let module_host_defined = Some(std::rc::Rc::new(final_specifier.clone()) as HostDefined);
        match parse_module(
            agent,
            source_string,
            realm,
            module_host_defined,
            #[cfg(feature = "jsx")]
            is_jsx_specifier(&final_specifier).then_some(self.jsx_import_source.as_str()),
            #[cfg(not(feature = "jsx"))]
            None,
            gc,
        ) {
            Ok(module) => {
                // Recorded before finishing the load, so an import cycle
                // back to this module finds it rather than parsing it again.
                self.module_map
                    .borrow_mut()
                    .insert(cache_key, Global::new(agent, module.unbind()));
                let abstract_module = AbstractModule::from(module);
                finish_loading_imported_module(
                    agent,
                    referrer,
                    module_request,
                    payload,
                    Ok(abstract_module),
                    gc,
                );
            }
            Err(errors) => {
                // Parse error
                let error_msg = format!("Parse error in module {final_specifier}: {errors:?}");
                let error = agent.throw_exception(ExceptionType::SyntaxError, error_msg, gc);
                finish_loading_imported_module(
                    agent,
                    referrer,
                    module_request,
                    payload,
                    Err(error),
                    gc,
                );
            }
        }
    }

    fn get_import_meta_properties<'gc>(
        &self,
        agent: &mut Agent,
        module_record: SourceTextModule,
        gc: NoGcScope<'gc, '_>,
    ) -> Vec<(PropertyKey<'gc>, Value<'gc>)> {
        let mut properties = Vec::new();

        // Create import.meta.url property
        let url_key = PropertyKey::from_str(agent, "url", gc);

        // Get the module specifier from the module's host_defined data
        // Convert SourceTextModule to Referrer to access host_defined
        let referrer = Referrer::from(module_record);
        let module_url = if let Some(host_defined) = referrer.host_defined(agent) {
            // Try to get the module specifier from host_defined
            if let Some(specifier_rc) = host_defined.downcast_ref::<std::rc::Rc<String>>() {
                let specifier = specifier_rc.as_str();
                if specifier.starts_with("http://") || specifier.starts_with("https://") {
                    specifier.to_string()
                } else {
                    format!(
                        "file://{}",
                        std::fs::canonicalize(specifier)
                            .unwrap_or_else(|_| std::path::PathBuf::from(specifier))
                            .to_string_lossy()
                    )
                }
            } else if let Some(specifier_string) = host_defined.downcast_ref::<String>() {
                if specifier_string.starts_with("http://")
                    || specifier_string.starts_with("https://")
                {
                    specifier_string.clone()
                } else {
                    format!(
                        "file://{}",
                        std::fs::canonicalize(specifier_string)
                            .unwrap_or_else(|_| std::path::PathBuf::from(specifier_string))
                            .to_string_lossy()
                    )
                }
            } else {
                // Fallback to base_path
                format!(
                    "file://{}",
                    self.base_path.join("script.js").to_string_lossy()
                )
            }
        } else {
            // Fallback to base_path
            format!(
                "file://{}",
                self.base_path.join("script.js").to_string_lossy()
            )
        };

        let url_value = Value::from_string(agent, module_url, gc);

        properties.push((url_key, url_value));

        properties
    }

    fn finalize_import_meta<'gc>(
        &self,
        _agent: &mut Agent,
        _import_meta: OrdinaryObject<'gc>,
        _module_record: SourceTextModule<'gc>,
        _gc: NoGcScope<'gc, '_>,
    ) {
    }
}

pub type EventLoopHandler<UserMacroTask> = fn(
    macro_task: UserMacroTask,
    agent: &mut GcAgent,
    realm_root: &RealmRoot,
    host_data: &HostData<UserMacroTask>,
);

pub enum RuntimeFile {
    Embedded {
        path: String,
        content: &'static [u8],
    },
    Local {
        path: String,
    },
}

impl RuntimeFile {
    fn read(&self) -> RuntimeResult<String> {
        match self {
            RuntimeFile::Embedded { path: _, content } => {
                Ok(String::from_utf8_lossy(content).into_owned())
            }
            RuntimeFile::Local { path } => std::fs::read_to_string(path)
                .map_err(|e| Box::new(RuntimeError::fs_error(e, "read", path))),
        }
    }

    fn get_path(&self) -> &str {
        match self {
            RuntimeFile::Embedded { path, content: _ } => path,
            RuntimeFile::Local { path } => path,
        }
    }

    fn validate(&self) -> RuntimeResult<()> {
        match self {
            RuntimeFile::Embedded { .. } => Ok(()),
            RuntimeFile::Local { path } => {
                let path_obj = std::path::Path::new(path);
                if !path_obj.exists() {
                    return Err(Box::new(RuntimeError::fs_error(
                        std::io::Error::new(
                            std::io::ErrorKind::NotFound,
                            format!("File not found: {path}"),
                        ),
                        "validate",
                        path,
                    )));
                }
                if !path_obj.is_file() {
                    return Err(Box::new(RuntimeError::fs_error(
                        std::io::Error::new(
                            std::io::ErrorKind::InvalidInput,
                            format!("Path is not a file: {path}"),
                        ),
                        "validate",
                        path,
                    )));
                }
                std::fs::File::open(path)
                    .map_err(|e| RuntimeError::fs_error(e, "validate", path))?;
                Ok(())
            }
        }
    }
}

/// Called once per iteration of the main `Runtime::run` loop, after promise
/// jobs and timeouts have been drained and before the runtime blocks waiting
/// on macro tasks.
pub type PreTickHook<UserMacroTask> = Box<dyn Fn(&HostData<UserMacroTask>) + 'static>;

pub struct RuntimeConfig<UserMacroTask: 'static> {
    /// Disable or not strict mode.
    pub no_strict: bool,
    /// List of js files to load.
    pub files: Vec<RuntimeFile>,
    /// Enable or not verbose outputs.
    pub verbose: bool,
    /// Collection of Rust Extensions
    pub extensions: Vec<Extension>,
    /// Collection of builtin js sources
    pub builtins: Vec<&'static str>,
    /// User event loop handler.
    pub eventloop_handler: EventLoopHandler<UserMacroTask>,
    /// Macro tasks eventloop receiver.
    pub macro_task_rx: Receiver<MacroTask<UserMacroTask>>,
    /// Import map for module resolution
    pub import_map: Option<ImportMap>,
    /// Optional per-iteration hook invoked inside the main run loop. See
    /// [`PreTickHook`] for semantics and threading constraints.
    pub pre_tick_hook: Option<PreTickHook<UserMacroTask>>,
    /// Module the automatic JSX runtime imports from (`"react"` means `react/jsx-runtime`).
    /// `None` uses `DEFAULT_JSX_IMPORT_SOURCE`.
    #[cfg(feature = "jsx")]
    pub jsx_import_source: Option<String>,
}

pub struct Runtime<UserMacroTask: 'static> {
    pub config: RuntimeConfig<UserMacroTask>,
    pub agent: GcAgent,
    pub realm_root: RealmRoot,
    pub host_hooks: &'static RuntimeHostHooks<UserMacroTask>,
}

#[hotpath::measure_all]
impl<UserMacroTask> Runtime<UserMacroTask> {
    /// Create a new [Runtime] given a [RuntimeConfig]. Use [Runtime::run] to run it.
    pub fn new(
        mut config: RuntimeConfig<UserMacroTask>,
        host_data: HostData<UserMacroTask>,
    ) -> Self {
        // Determine base path from the first file
        let base_path = config
            .files
            .first()
            .and_then(|file| {
                if let RuntimeFile::Local { path } = file {
                    Some(std::path::Path::new(path).parent()?.to_path_buf())
                } else {
                    None
                }
            })
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

        #[cfg_attr(not(feature = "jsx"), allow(unused_mut))]
        let mut host_hooks = if let Some(import_map) = config.import_map.clone() {
            RuntimeHostHooks::with_import_map(host_data, base_path, import_map)
        } else {
            RuntimeHostHooks::with_base_path(host_data, base_path)
        };
        #[cfg(feature = "jsx")]
        if let Some(jsx_import_source) = config.jsx_import_source.clone() {
            host_hooks.jsx_import_source = jsx_import_source;
        }

        let host_hooks: &RuntimeHostHooks<UserMacroTask> = &*Box::leak(Box::new(host_hooks));
        let mut agent = GcAgent::new(
            AgentOptions {
                no_block: false,
                disable_gc: false,
                print_internals: config.verbose,
            },
            host_hooks,
        );
        let create_global_object: Option<for<'a> fn(&mut Agent, GcScope<'a, '_>) -> Object<'a>> =
            None;
        let create_global_this_value: Option<
            for<'a> fn(&mut Agent, GcScope<'a, '_>) -> Object<'a>,
        > = None;
        let realm_root = agent.create_realm(
            create_global_object,
            create_global_this_value,
            Some(
                |agent: &mut Agent, global_object: Object<'_>, mut gc: GcScope<'_, '_>| {
                    let andromeda_obj = OrdinaryObject::create_empty_object(agent, gc.nogc())
                        .scope(agent, gc.nogc());
                    let property_key =
                        PropertyKey::from_static_str(agent, "__andromeda__", gc.nogc());
                    global_object
                        .internal_define_own_property(
                            agent,
                            property_key.unbind(),
                            PropertyDescriptor {
                                value: Some(andromeda_obj.get(agent).into()),
                                writable: Some(true),
                                enumerable: Some(false),
                                configurable: Some(true),
                                ..Default::default()
                            },
                            gc.reborrow(),
                        )
                        .unwrap();

                    for extension in &mut config.extensions {
                        extension.load::<UserMacroTask>(
                            agent,
                            global_object,
                            andromeda_obj.get(agent).into(),
                            gc.borrow_mut(),
                        );
                    }
                },
            ),
        );

        Self {
            config,
            agent,
            realm_root,
            host_hooks,
        }
    }

    /// Run the Runtime with the specified configuration.
    pub fn run(mut self) -> RuntimeOutput {
        // Load the builtins js sources
        self.agent.run_in_realm(&self.realm_root, |agent, mut gc| {
            for builtin in &self.config.builtins {
                let realm = agent.current_realm(gc.nogc());
                let source_text = NovaString::from_str(agent, builtin, gc.nogc());
                let script = match parse_script(
                    agent,
                    source_text,
                    realm,
                    !self.config.no_strict,
                    None,
                    gc.nogc(),
                ) {
                    Ok(script) => script,
                    Err(diagnostics) => exit_with_parse_errors(diagnostics, "<runtime>", builtin),
                };
                let eval_result = script_evaluation(agent, script.unbind(), gc.reborrow()).unbind();
                match eval_result {
                    Ok(_) => (),
                    Err(e) => {
                        let error_value = e.value();
                        let message = error_value
                            .string_repr(agent, gc.reborrow())
                            .as_str(agent)
                            .unwrap_or("<non-string error>")
                            .to_string();
                        println!("Error in runtime: {message}");
                    }
                }
            }
        });
        let mut result = JsResult::Ok(Value::Null);

        // Validate all files before execution
        for file in &self.config.files {
            if let Err(error) = file.validate() {
                eprintln!("File validation error for {}: {}", file.get_path(), error);
                std::process::exit(1);
            }
        }

        // Entry modules still evaluating (top-level await): watched below so
        // an error thrown after their first `await` is reported, not lost.
        let mut entry_promises: Vec<Global<Value<'static>>> = Vec::new();

        // Fetch the runtime mod.ts file using a macro and add it to the paths
        for file in &self.config.files {
            let file_content = match file.read() {
                Ok(content) => content,
                Err(error) => {
                    eprintln!("Failed to read file {}: {}", file.get_path(), error);
                    std::process::exit(1);
                }
            };

            if file_content.trim().is_empty() {
                eprintln!("Warning: File {} is empty", file.get_path());
                continue;
            }
            result = self.agent.run_in_realm(&self.realm_root, |agent, mut gc| {
                let source_text = NovaString::from_string(agent, file_content, gc.nogc());
                let realm = agent.current_realm(gc.nogc());

                let module = match parse_module(
                    agent,
                    source_text,
                    realm,
                    Some(std::rc::Rc::new(file.get_path().to_string()) as HostDefined),
                    #[cfg(feature = "jsx")]
                    is_jsx_specifier(file.get_path())
                        .then_some(self.host_hooks.jsx_import_source.as_str()),
                    #[cfg(not(feature = "jsx"))]
                    None,
                    gc.nogc(),
                ) {
                    Ok(module) => {
                        // The entry module is in the map too, so a module
                        // that imports it back gets this same instance.
                        self.host_hooks.module_map.borrow_mut().insert(
                            module_cache_key(file.get_path()),
                            Global::new(agent, module.unbind()),
                        );
                        module
                    }
                    Err(errors) => exit_with_parse_errors(
                        errors,
                        file.get_path(),
                        source_text
                            .as_str(agent)
                            .expect("String is not valid UTF-8"),
                    ),
                };

                let evaluation = agent
                    .run_module_keeping_promise(module.unbind(), None, gc.reborrow())
                    .unbind();
                if let Ok(Value::Promise(promise)) = evaluation {
                    entry_promises.push(Global::new(agent, Value::Promise(promise)));
                }
                evaluation.map(|_| Value::Null)
            });
        }

        // A top-level-await module fails by rejecting its evaluation promise, not with
        // an `Err`. Drain once so a rejection on the first microtask tick registers too.
        while let Some(job) = self.host_hooks.pop_promise_job() {
            let _ = self.agent.run_in_realm(&self.realm_root, |agent, mut gc| {
                job.run(agent, gc.reborrow()).unbind().map(|_| Value::Null)
            });
        }
        if let Some(error) = self.entry_rejection(&entry_promises) {
            return RuntimeOutput {
                agent: self.agent,
                realm_root: self.realm_root,
                result: Err(error),
            };
        }
        // A module that threw synchronously also leaves its rejected evaluation
        // promise in the rejection count, so report the real error first.
        if result.is_err() {
            return RuntimeOutput {
                agent: self.agent,
                realm_root: self.realm_root,
                result,
            };
        }
        if self.host_hooks.unhandled_rejection_count.get() > 0 {
            eprintln!(
                "Uncaught (in promise) — a promise was rejected during startup and nothing \
                 handled it. Add a `.catch()` (or `try`/`catch` around the `await`) to see \
                 and handle the error."
            );
            std::process::exit(1);
        }

        loop {
            // Drain any timeout jobs whose deadlines have passed
            self.host_hooks.drain_ready_timeout_jobs();

            while let Some(job) = self.host_hooks.pop_promise_job() {
                result = self.agent.run_in_realm(&self.realm_root, |agent, mut gc| {
                    job.run(agent, gc.reborrow()).unbind().map(|_| Value::Null)
                });
                // Running a job may have caused timeout deadlines to pass
                self.host_hooks.drain_ready_timeout_jobs();
            }

            // An entry module that threw after its first `await` is uncaught too
            if !entry_promises.is_empty()
                && let Some(error) = self.entry_rejection(&entry_promises)
            {
                result = Err(error);
                break;
            }

            // Pump any extension-owned event loop (e.g. winit) before we
            // consider blocking on macro tasks.
            if let Some(ref hook) = self.config.pre_tick_hook {
                hook(&self.host_hooks.host_data);
            }

            // Try to handle a macro task without blocking
            // This handles the case where a task completed so fast that the counter
            // was already decremented but the message is still in the channel
            let has_macro_task = self.try_handle_macro_task();

            let has_pending_timeouts = self.host_hooks.has_pending_timeout_jobs();
            let has_pending_macros = self.host_hooks.any_pending_macro_tasks();

            // Only exit if there are no pending tasks AND no message was processed
            // AND no timeout jobs are waiting
            if !has_macro_task && !has_pending_macros && !has_pending_timeouts {
                break;
            }

            // If we saw pending macro tasks but got no message, block waiting for one
            // (but respect timeout deadlines so we don't sleep past them)
            if !has_macro_task && has_pending_macros {
                if let Some(wait_duration) = self.host_hooks.time_until_next_timeout() {
                    // Wait for either a macro task or the next timeout, whichever comes first
                    if let Ok(task) = self.config.macro_task_rx.recv_timeout(wait_duration) {
                        self.dispatch_macro_task(task);
                    }
                    // If recv_timeout timed out, the next loop iteration will drain ready timeouts
                } else {
                    self.handle_macro_task();
                }
            } else if !has_macro_task && has_pending_timeouts {
                // Avoid busy-waiting while timers are the only pending work.
                if let Some(wait_duration) = self.host_hooks.time_until_next_timeout()
                    && !wait_duration.is_zero()
                {
                    std::thread::sleep(wait_duration);
                }
            }
        }

        RuntimeOutput {
            agent: self.agent,
            realm_root: self.realm_root,
            result,
        }
    }

    /// The error an entry module's evaluation rejected with, if any has.
    fn entry_rejection(&mut self, promises: &[Global<Value<'static>>]) -> Option<JsError<'static>> {
        if promises.is_empty() {
            return None;
        }
        self.agent.run_in_realm(&self.realm_root, |agent, gc| {
            promises
                .iter()
                .find_map(|promise| match promise.get(agent, gc.nogc()) {
                    Value::Promise(promise) => match promise.try_get_result(agent, gc.nogc()) {
                        Some(Err(error)) => Some(error.unbind()),
                        _ => None,
                    },
                    _ => None,
                })
        })
    }

    /// Dispatch a single macro task that was already received from the channel.
    pub fn dispatch_macro_task(&mut self, task: MacroTask<UserMacroTask>) {
        match task {
            MacroTask::ResolvePromise(root_value) => {
                self.agent.run_in_realm(&self.realm_root, |agent, gc| {
                    let value = root_value.take(agent);
                    if let Value::Promise(promise) = value {
                        let promise_capability = PromiseCapability::from_promise(promise, false);
                        promise_capability.resolve(agent, Value::Undefined, gc);
                    } else {
                        eprintln!(
                            "Warning: attempted to resolve a non-promise value in macro task, ignoring"
                        );
                    }
                });
            }
            // Let the user runtime handle its macro tasks
            MacroTask::User(e) => {
                (self.config.eventloop_handler)(
                    e,
                    &mut self.agent,
                    &self.realm_root,
                    &self.host_hooks.host_data,
                );
            }
        }
    }

    /// Block waiting for the next macro task, then dispatch it.
    /// Waits in slices since a fire-and-forget task may never send a message.
    pub fn handle_macro_task(&mut self) {
        loop {
            match self
                .config
                .macro_task_rx
                .recv_timeout(Duration::from_millis(50))
            {
                Ok(task) => {
                    self.dispatch_macro_task(task);
                    return;
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    if !self.host_hooks.any_pending_macro_tasks() {
                        return;
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
            }
        }
    }

    /// Try to handle a macro task without blocking. Returns true if a task was handled.
    pub fn try_handle_macro_task(&mut self) -> bool {
        match self.config.macro_task_rx.try_recv() {
            Ok(task) => {
                self.dispatch_macro_task(task);
                true
            }
            _ => false,
        }
    }
}

pub struct RuntimeOutput {
    pub agent: GcAgent,
    pub realm_root: RealmRoot,
    pub result: JsResult<'static, Value<'static>>,
}
