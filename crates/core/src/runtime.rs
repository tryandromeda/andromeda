// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::{
    any::Any,
    cell::{Cell, RefCell},
    cmp::Ordering as CmpOrdering,
    collections::{BinaryHeap, HashMap, VecDeque},
    path::{Path, PathBuf},
    str,
    sync::{Arc, atomic::Ordering, mpsc::Receiver},
    time::{Duration, Instant},
};

use nova_vm::{
    ecmascript::{
        AbstractModule, Agent, AgentOptions, ExceptionType, GcAgent, GraphLoadingStateRecord,
        HostDefined, HostHooks, Job, JsError, JsResult, ModuleRequest, Object, OrdinaryObject,
        Promise, PromiseCapability, PromiseRejectionTrackerOperation, PropertyKey, Realm,
        RealmRoot, Referrer, SourceTextModule, String as NovaString, Value,
        finish_loading_imported_module, parse_module, parse_script, script_evaluation,
    },
    engine::{Bindable, GcScope, Global, NoGcScope},
};

use crate::{
    Extension, HostData, MacroTask, RuntimeError, RuntimeResult, exit_with_parse_errors,
    extension::ExtensionModuleLoader,
    module::{ImportMap, ModuleLoader, absolute_referrer},
};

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

struct RealmModules {
    realm: Global<Realm<'static>>,
    modules: HashMap<String, Global<SourceTextModule<'static>>>,
}

pub struct RuntimeHostHooks<UserMacroTask> {
    module_maps: RefCell<Vec<RealmModules>>,
    pub(crate) promise_job_queue: RefCell<VecDeque<Job>>,
    pub(crate) timeout_job_queue: RefCell<BinaryHeap<TimedJob>>,
    pub host_data: HostData<UserMacroTask>,
    pub(crate) base_path: PathBuf,
    pub(crate) import_map: Option<ImportMap>,
    module_loader: Option<Arc<dyn ModuleLoader>>,
    extension_modules: ExtensionModuleLoader,
    #[cfg(feature = "jsx")]
    pub(crate) jsx_import_source: Option<String>,
    /// Net count of rejected promises with no handler yet (up on `Reject`,
    /// down on `Handle`). `Runtime::run` exits non-zero if it's nonzero once drained.
    pub(crate) unhandled_rejection_count: Cell<i64>,
}

impl<UserMacroTask> std::fmt::Debug for RuntimeHostHooks<UserMacroTask> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Runtime").finish()
    }
}

impl<UserMacroTask> RuntimeHostHooks<UserMacroTask> {
    pub fn new(host_data: HostData<UserMacroTask>) -> Self {
        Self::with_base_path(
            host_data,
            std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
        )
    }

    pub fn with_base_path(host_data: HostData<UserMacroTask>, base_path: PathBuf) -> Self {
        Self {
            module_maps: RefCell::default(),
            promise_job_queue: RefCell::default(),
            timeout_job_queue: RefCell::new(BinaryHeap::new()),
            host_data,
            base_path,
            import_map: None,
            module_loader: None,
            extension_modules: ExtensionModuleLoader::default(),
            #[cfg(feature = "jsx")]
            jsx_import_source: None,
            unhandled_rejection_count: Cell::new(0),
        }
    }

    pub fn with_import_map(
        host_data: HostData<UserMacroTask>,
        base_path: PathBuf,
        import_map: ImportMap,
    ) -> Self {
        let mut hooks = Self::with_base_path(host_data, base_path);
        hooks.import_map = Some(import_map);
        hooks
    }

    pub fn with_module_loader(mut self, loader: Arc<dyn ModuleLoader>) -> Self {
        self.module_loader = Some(loader);
        self
    }

    pub fn with_extensions(mut self, extensions: &[Extension]) -> Self {
        self.extension_modules = ExtensionModuleLoader::new(extensions);
        self
    }

    fn loader_for(&self, specifier: &str) -> Option<&dyn ModuleLoader> {
        if self.extension_modules.module_exists(specifier) {
            Some(&self.extension_modules)
        } else {
            self.module_loader.as_deref()
        }
    }

    fn cached_module<'gc>(
        &self,
        agent: &mut Agent,
        key: &str,
        gc: NoGcScope<'gc, '_>,
    ) -> Option<SourceTextModule<'gc>> {
        let realm = agent.current_realm(gc);
        let maps = self.module_maps.borrow();
        let modules = maps.iter().find(|map| map.realm.get(agent, gc) == realm)?;
        modules.modules.get(key).map(|module| module.get(agent, gc))
    }

    fn remember_module(
        &self,
        agent: &mut Agent,
        key: String,
        module: SourceTextModule,
        gc: NoGcScope<'_, '_>,
    ) {
        let realm = agent.current_realm(gc);
        let mut maps = self.module_maps.borrow_mut();
        let module = Global::new(agent, module.unbind());
        if let Some(map) = maps
            .iter_mut()
            .find(|map| map.realm.get(agent, gc) == realm)
        {
            map.modules.insert(key, module);
        } else {
            maps.push(RealmModules {
                realm: Global::new(agent, realm.unbind()),
                modules: HashMap::from([(key, module)]),
            });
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
                self.base_path
                    .join("script.js")
                    .to_string_lossy()
                    .into_owned()
            }
        } else {
            self.base_path
                .join("script.js")
                .to_string_lossy()
                .into_owned()
        };

        let base = absolute_referrer(Path::new(&referrer_str));
        let mapped = self
            .import_map
            .as_ref()
            .filter(|_| !self.extension_modules.module_exists(&specifier_str))
            .and_then(|map| map.map_specifier(&specifier_str, &base));
        let target = mapped.as_deref().unwrap_or(&specifier_str);
        let resolved = self.loader_for(target).map_or_else(
            || Err(RuntimeError::module_not_found(target).boxed()),
            |loader| loader.resolve_specifier(target, mapped.is_none().then_some(base.as_str())),
        );
        let final_specifier = match resolved {
            Ok(specifier) => specifier,
            Err(error) => {
                let error = agent.throw_exception(ExceptionType::TypeError, error.to_string(), gc);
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
        };

        // Already loaded: hand back the same record. The borrow must end before
        // finish_loading_imported_module recurses into further loads.
        if let Some(module) = self.cached_module(agent, &final_specifier, gc) {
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

        let source = self.loader_for(&final_specifier).map_or_else(
            || Err(RuntimeError::module_not_found(&final_specifier).boxed()),
            |loader| loader.load_module(&final_specifier),
        );
        let source = match source {
            Ok(source) => source,
            Err(error) => {
                let error = agent.throw_exception(ExceptionType::TypeError, error.to_string(), gc);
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
        };
        let final_source = if final_specifier.ends_with(".json") {
            format!("export default {source};")
        } else {
            source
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
            self.jsx_import_source
                .as_deref()
                .filter(|_| is_jsx_specifier(&final_specifier)),
            #[cfg(not(feature = "jsx"))]
            None,
            gc,
        ) {
            Ok(module) => {
                // Recorded before finishing the load, so an import cycle
                // back to this module finds it rather than parsing it again.
                self.remember_module(agent, final_specifier, module, gc);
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
        let path_to_file_url = |path: &std::path::Path| -> String {
            let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
            if let Ok(url) = url::Url::from_file_path(&canonical) {
                return url.to_string();
            }
            format!("file://{}", canonical.to_string_lossy())
        };
        let referrer = Referrer::from(module_record);
        let module_url = if let Some(host_defined) = referrer.host_defined(agent) {
            // Try to get the module specifier from host_defined
            if let Some(specifier_rc) = host_defined.downcast_ref::<std::rc::Rc<String>>() {
                let specifier = specifier_rc.as_str();
                if !Path::new(specifier).is_absolute() && url::Url::parse(specifier).is_ok() {
                    specifier.to_string()
                } else {
                    path_to_file_url(std::path::Path::new(specifier))
                }
            } else if let Some(specifier_string) = host_defined.downcast_ref::<String>() {
                if !Path::new(specifier_string).is_absolute()
                    && url::Url::parse(specifier_string).is_ok()
                {
                    specifier_string.clone()
                } else {
                    path_to_file_url(std::path::Path::new(specifier_string))
                }
            } else {
                // Fallback to base_path
                path_to_file_url(&self.base_path.join("script.js"))
            }
        } else {
            // Fallback to base_path
            path_to_file_url(&self.base_path.join("script.js"))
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
    Source { path: String, content: String },
    Local { path: String },
}

impl RuntimeFile {
    fn read(&self) -> RuntimeResult<String> {
        match self {
            RuntimeFile::Source { content, .. } => Ok(content.clone()),
            RuntimeFile::Local { path } => std::fs::read_to_string(path)
                .map_err(|e| Box::new(RuntimeError::fs_error(e, "read", path))),
        }
    }

    fn get_path(&self) -> &str {
        match self {
            RuntimeFile::Source { path, .. } => path,
            RuntimeFile::Local { path } => path,
        }
    }

    fn module_key(&self) -> String {
        match self {
            Self::Source { path, .. } => path.clone(),
            Self::Local { path } => std::fs::canonicalize(path)
                .map(|path| path.to_string_lossy().into_owned())
                .unwrap_or_else(|_| path.clone()),
        }
    }

    fn validate(&self) -> RuntimeResult<()> {
        match self {
            RuntimeFile::Source { .. } => Ok(()),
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
    /// Host-selected resolver and source loader for imports.
    pub module_loader: Option<Arc<dyn ModuleLoader>>,
    /// Optional per-iteration hook invoked inside the main run loop. See
    /// [`PreTickHook`] for semantics and threading constraints.
    pub pre_tick_hook: Option<PreTickHook<UserMacroTask>>,
    /// Module prefix for automatic JSX imports when the parser supports JSX.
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

        let mut host_hooks = RuntimeHostHooks::with_base_path(host_data, base_path)
            .with_extensions(&config.extensions);
        host_hooks.import_map = config.import_map.take();
        host_hooks.module_loader = config.module_loader.take();
        #[cfg(feature = "jsx")]
        {
            host_hooks.jsx_import_source = config.jsx_import_source.clone();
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
                |agent: &mut Agent, global_object: Object<'_>, gc: GcScope<'_, '_>| {
                    Extension::install_all::<UserMacroTask>(
                        &mut config.extensions,
                        agent,
                        global_object,
                        gc,
                    );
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
                        .then_some(self.host_hooks.jsx_import_source.as_deref())
                        .flatten(),
                    #[cfg(not(feature = "jsx"))]
                    None,
                    gc.nogc(),
                ) {
                    Ok(module) => {
                        // The entry module is in the map too, so a module
                        // that imports it back gets this same instance.
                        self.host_hooks.remember_module(
                            agent,
                            file.module_key(),
                            module,
                            gc.nogc(),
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
