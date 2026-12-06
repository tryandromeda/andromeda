// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU32, Ordering},
    mpsc,
};
use std::thread::JoinHandle;

use andromeda_core::{
    Extension, ExtensionHostData, ExtensionOp, HostData, ModuleLoader, OpsStorage, Runtime,
    RuntimeConfig, RuntimeFailure, TaskContext,
};
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, Array, ExceptionType, Function, HostDefined, InternalMethods,
        JsResult, PropertyKey, SharedArrayBuffer, SharedDataBlock, String as NovaString, Value,
        parse_module, parse_script, script_evaluation,
    },
    engine::{Bindable, GcScope},
};

thread_local! {
    /// Carries worker init data from `run_worker_thread` into the
    /// `WorkersResources` storage hook that fires during `Runtime::try_new`.
    static WORKER_INIT: std::cell::RefCell<Option<WorkerInitData>> =
        const { std::cell::RefCell::new(None) };
}

struct WorkerInitData {
    name: String,
    outbound: mpsc::Sender<WorkerOutbound>,
}

pub(crate) enum WorkerInbound {
    Message(String, Vec<SharedDataBlock>),
    Terminate,
}

// `SharedDataBlock` does not implement Debug.
impl std::fmt::Debug for WorkerInbound {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Message(payload, blocks) => f
                .debug_tuple("Message")
                .field(payload)
                .field(&format_args!("{} shared block(s)", blocks.len()))
                .finish(),
            Self::Terminate => f.write_str("Terminate"),
        }
    }
}

pub(crate) enum WorkerOutbound {
    Message(String, Vec<SharedDataBlock>),
    MessageError(String),
    UncaughtError {
        message: String,
        filename: String,
        lineno: u32,
        colno: u32,
    },
}

impl std::fmt::Debug for WorkerOutbound {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Message(payload, blocks) => f
                .debug_tuple("Message")
                .field(payload)
                .field(&format_args!("{} shared block(s)", blocks.len()))
                .finish(),
            Self::MessageError(reason) => f.debug_tuple("MessageError").field(reason).finish(),
            Self::UncaughtError {
                message,
                filename,
                lineno,
                colno,
            } => f
                .debug_struct("UncaughtError")
                .field("message", message)
                .field("filename", filename)
                .field("lineno", lineno)
                .field("colno", colno)
                .finish(),
        }
    }
}

pub struct WorkerRecord {
    pub id: u32,
    pub name: String,
    pub(crate) tx_inbound: mpsc::Sender<WorkerInbound>,
    pub terminate_flag: Arc<AtomicBool>,
    pub thread_join: Mutex<Option<JoinHandle<()>>>,
}

pub struct WorkersResources {
    pub workers: Mutex<HashMap<u32, Arc<WorkerRecord>>>,
    pub next_worker_id: AtomicU32,
    /// `true` if this runtime is itself running as a worker.
    pub is_worker: AtomicBool,
    /// Outbound channel back to the parent. `None` on the main runtime.
    pub(crate) outbound_to_parent: Mutex<Option<mpsc::Sender<WorkerOutbound>>>,
    /// Worker-local close flag, set by `self.close()`.
    pub self_close_flag: Arc<AtomicBool>,
    /// Name of this worker (when running in worker mode). Empty in the parent.
    pub worker_name: Mutex<String>,
    profile: Arc<dyn Fn() -> WorkerProfile + Send + Sync>,
}

pub struct WorkerProfile {
    pub extensions: Vec<Extension>,
    pub builtins: Vec<&'static str>,
    pub module_loader: Option<Arc<dyn ModuleLoader>>,
    pub jsx_import_source: Option<String>,
}

#[derive(Default)]
pub struct WorkersExt;

impl WorkersExt {
    #[hotpath::measure]
    pub fn new_extension(profile: impl Fn() -> WorkerProfile + Send + Sync + 'static) -> Extension {
        Extension {
            modules: &[],
            id: "andromeda:workers",
            dependencies: &["andromeda:web", "andromeda:url"],
            ops: vec![
                ExtensionOp::new("op_worker_spawn", Self::op_worker_spawn, 3, false),
                ExtensionOp::new(
                    "op_worker_post_to_worker",
                    Self::op_worker_post_to_worker,
                    2,
                    false,
                ),
                ExtensionOp::new(
                    "op_worker_post_to_parent",
                    Self::op_worker_post_to_parent,
                    1,
                    false,
                ),
                ExtensionOp::new(
                    "op_worker_post_messageerror_to_parent",
                    Self::op_worker_post_messageerror_to_parent,
                    1,
                    false,
                ),
                ExtensionOp::new("op_worker_terminate", Self::op_worker_terminate, 1, false),
                ExtensionOp::new("op_worker_close_self", Self::op_worker_close_self, 0, false),
                ExtensionOp::new("op_worker_is_worker", Self::op_worker_is_worker, 0, false),
                ExtensionOp::new("op_worker_get_name", Self::op_worker_get_name, 0, false),
            ],
            storage: Some(Box::new(move |storage: &mut OpsStorage| {
                let init = WORKER_INIT.with(|cell| cell.borrow_mut().take());
                let is_worker = init.is_some();
                let (name, outbound) = init
                    .map(|init| (init.name, Some(init.outbound)))
                    .unwrap_or_default();
                storage.insert(WorkersResources {
                    workers: Mutex::default(),
                    next_worker_id: AtomicU32::new(0),
                    is_worker: AtomicBool::new(is_worker),
                    outbound_to_parent: Mutex::new(outbound),
                    self_close_flag: Arc::default(),
                    worker_name: Mutex::new(name),
                    profile: Arc::new(profile),
                });
            })),
            files: vec![
                include_str!("./worker.ts"),
                include_str!("./worker_global.ts"),
                include_str!("./message_channel.ts"),
            ],
        }
    }

    fn with_resources<R>(agent: &mut Agent, f: impl FnOnce(&WorkersResources) -> R) -> R {
        let host_data = agent.get_host_data();
        let host_data: &ExtensionHostData = host_data.downcast_ref().unwrap();
        let storage = host_data.storage.borrow();
        let resources: &WorkersResources = storage.get().unwrap();
        f(resources)
    }

    /// spawns the worker threadand returns the worker id.
    pub fn op_worker_spawn<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let specifier_val = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
        let specifier = specifier_val
            .as_str(agent)
            .expect("worker specifier is not valid UTF-8")
            .to_string();

        let name_val = args.get(1).to_string(agent, gc.reborrow()).unbind()?;
        let name = name_val
            .as_str(agent)
            .expect("worker name is not valid UTF-8")
            .to_string();

        let type_val = args.get(2).to_string(agent, gc.reborrow()).unbind()?;
        let worker_type = type_val
            .as_str(agent)
            .expect("worker type is not valid UTF-8")
            .to_string();

        if worker_type != "module" {
            let gc = gc.into_nogc();
            return Err(agent
                .throw_exception(
                    ExceptionType::TypeError,
                    "Andromeda only supports module workers (type: \"module\")".to_string(),
                    gc,
                )
                .unbind());
        }

        // Worker entry modules currently depend on local filesystem loading.
        if specifier.starts_with("http://") || specifier.starts_with("https://") {
            let gc = gc.into_nogc();
            return Err(agent
                .throw_exception(
                    ExceptionType::TypeError,
                    "Andromeda workers do not support HTTP(S) script URLs yet - \
                     use a local file path or file:// URL"
                        .to_string(),
                    gc,
                )
                .unbind());
        }

        // Resolve the script path relative to the cwd. Absolute paths pass through unchanged.
        let resolved = {
            let p = PathBuf::from(&specifier);
            if p.is_absolute() {
                p.to_string_lossy().to_string()
            } else {
                std::env::current_dir()
                    .unwrap_or_else(|_| PathBuf::from("."))
                    .join(&p)
                    .to_string_lossy()
                    .to_string()
            }
        };

        let (tx_inbound, rx_inbound) = mpsc::channel::<WorkerInbound>();
        let (tx_outbound, rx_outbound) = mpsc::channel::<WorkerOutbound>();
        let terminate_flag = Arc::new(AtomicBool::new(false));

        let worker_id = Self::with_resources(agent, |res| {
            let id = res.next_worker_id.fetch_add(1, Ordering::Relaxed);
            let record = Arc::new(WorkerRecord {
                id,
                name: name.clone(),
                tx_inbound: tx_inbound.clone(),
                terminate_flag: terminate_flag.clone(),
                thread_join: Mutex::new(None),
            });
            res.workers.lock().unwrap().insert(id, record);
            id
        });

        let parent_macro_tx = {
            let host_data = agent.get_host_data();
            let host_data: &ExtensionHostData = host_data.downcast_ref().unwrap();
            host_data.event_loop_proxy()
        };

        let parent_macro_count = {
            let host_data = agent.get_host_data();
            let host_data: &ExtensionHostData = host_data.downcast_ref().unwrap();
            host_data.macro_task_count.clone()
        };
        parent_macro_count.fetch_add(1, Ordering::Release);

        std::thread::spawn(move || {
            while let Ok(message) = rx_outbound.recv() {
                if parent_macro_tx
                    .post(move |context| {
                        let (kind, args, blocks) = match message {
                            WorkerOutbound::Message(payload, blocks) => {
                                ("message", vec![payload], blocks)
                            }
                            WorkerOutbound::MessageError(reason) => {
                                ("messageerror", vec![reason], vec![])
                            }
                            WorkerOutbound::UncaughtError {
                                message,
                                filename,
                                lineno,
                                colno,
                            } => (
                                "error",
                                vec![message, filename, lineno.to_string(), colno.to_string()],
                                vec![],
                            ),
                        };
                        dispatch_parent_event(
                            context.agent,
                            context.realm_root,
                            worker_id,
                            kind,
                            args,
                            blocks,
                        );
                    })
                    .is_err()
                {
                    break;
                }
            }
            let _ = parent_macro_tx.post(move |context| {
                {
                    let storage = context.storage.borrow();
                    if let Some(resources) = storage.get::<WorkersResources>() {
                        let _ = resources.workers.lock().unwrap().remove(&worker_id);
                    }
                }
                dispatch_parent_event(
                    context.agent,
                    context.realm_root,
                    worker_id,
                    "__cleanup__",
                    vec![],
                    vec![],
                );
            });
            parent_macro_count.fetch_sub(1, Ordering::Release);
        });

        let profile = Self::with_resources(agent, |resources| resources.profile.clone());
        let worker_terminate = terminate_flag.clone();
        let worker_name = name.clone();
        let tokio_handle = tokio::runtime::Handle::try_current().ok();
        let join = std::thread::Builder::new()
            .name(format!("andromeda-worker-{worker_id}"))
            .spawn(move || {
                let _tokio_guard = tokio_handle.as_ref().map(|h| h.enter());
                run_worker_thread(
                    worker_name,
                    resolved,
                    rx_inbound,
                    tx_outbound,
                    worker_terminate,
                    profile(),
                );
            })
            .expect("failed to spawn worker thread");

        Self::with_resources(agent, |res| {
            let workers = res.workers.lock().unwrap();
            if let Some(record) = workers.get(&worker_id) {
                *record.thread_join.lock().unwrap() = Some(join);
            }
        });

        let gc = gc.into_nogc();
        Ok(Value::from_f64(agent, worker_id as f64, gc).unbind())
    }

    /// Collect the SharedDataBlocks of the SharedArrayBuffer arguments a
    fn collect_shared_blocks<'gc>(
        agent: &mut Agent,
        args: &ArgumentsList,
        start: usize,
        gc: &GcScope<'gc, '_>,
    ) -> JsResult<'gc, Vec<SharedDataBlock>> {
        let mut blocks = Vec::with_capacity(args.as_slice().len().saturating_sub(start));
        for value in &args.as_slice()[start.min(args.as_slice().len())..] {
            match value {
                Value::SharedArrayBuffer(sab) => {
                    blocks.push(sab.get_data_block(agent).clone());
                }
                _ => {
                    return Err(agent
                        .throw_exception(
                            ExceptionType::TypeError,
                            "worker postMessage shared values must be SharedArrayBuffers"
                                .to_string(),
                            gc.nogc(),
                        )
                        .unbind());
                }
            }
        }
        Ok(blocks)
    }

    pub fn op_worker_post_to_worker<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let id = args.get(0).to_uint32(agent, gc.reborrow()).unwrap();
        let payload_val = args.get(1).to_string(agent, gc.reborrow()).unbind()?;
        let payload = payload_val
            .as_str(agent)
            .expect("worker payload is not valid UTF-8")
            .to_string();
        let blocks = Self::collect_shared_blocks(agent, &args, 2, &gc)?;

        Self::with_resources(agent, |res| {
            let workers = res.workers.lock().unwrap();
            if let Some(record) = workers.get(&id)
                && !record.terminate_flag.load(Ordering::Acquire)
            {
                let _ = record
                    .tx_inbound
                    .send(WorkerInbound::Message(payload, blocks));
            }
        });

        Ok(Value::Undefined)
    }

    pub fn op_worker_post_to_parent<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let payload_val = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
        let payload = payload_val
            .as_str(agent)
            .expect("worker payload is not valid UTF-8")
            .to_string();
        let blocks = Self::collect_shared_blocks(agent, &args, 1, &gc)?;

        Self::with_resources(agent, |res| {
            if let Some(tx) = res.outbound_to_parent.lock().unwrap().as_ref() {
                let _ = tx.send(WorkerOutbound::Message(payload, blocks));
            }
        });

        Ok(Value::Undefined)
    }

    pub fn op_worker_post_messageerror_to_parent<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let reason_val = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
        let reason = reason_val
            .as_str(agent)
            .expect("reason is not valid UTF-8")
            .to_string();
        Self::with_resources(agent, |res| {
            if let Some(tx) = res.outbound_to_parent.lock().unwrap().as_ref() {
                let _ = tx.send(WorkerOutbound::MessageError(reason));
            }
        });
        Ok(Value::Undefined)
    }

    pub fn op_worker_terminate<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let id = args.get(0).to_uint32(agent, gc.reborrow()).unwrap();

        Self::with_resources(agent, |res| {
            let mut workers = res.workers.lock().unwrap();
            if let Some(record) = workers.remove(&id) {
                record.terminate_flag.store(true, Ordering::Release);
                let _ = record.tx_inbound.send(WorkerInbound::Terminate);
            }
        });

        Ok(Value::Undefined)
    }

    pub fn op_worker_close_self<'gc>(
        agent: &mut Agent,
        _this: Value,
        _args: ArgumentsList,
        _gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        Self::with_resources(agent, |res| {
            res.self_close_flag.store(true, Ordering::Release);
        });
        let host_data = agent.get_host_data();
        let host_data: &ExtensionHostData = host_data.downcast_ref().unwrap();
        let _ = host_data.event_loop_proxy().post(close_worker);
        Ok(Value::Undefined)
    }

    pub fn op_worker_is_worker<'gc>(
        agent: &mut Agent,
        _this: Value,
        _args: ArgumentsList,
        _gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let is_worker = Self::with_resources(agent, |res| res.is_worker.load(Ordering::Acquire));
        Ok(if is_worker {
            Value::Boolean(true)
        } else {
            Value::Boolean(false)
        })
    }

    pub fn op_worker_get_name<'gc>(
        agent: &mut Agent,
        _this: Value,
        _args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let name = Self::with_resources(agent, |res| res.worker_name.lock().unwrap().clone());
        let gc = gc.into_nogc();
        Ok(Value::from_string(agent, name, gc).unbind())
    }
}

fn close_worker(context: TaskContext<'_>) {
    let storage = context.storage.borrow();
    if let Some(resources) = storage.get::<WorkersResources>() {
        resources.self_close_flag.store(true, Ordering::Release);
    }
    context.host_data.stop_waiting_for_tasks();
}

fn run_worker_thread(
    name: String,
    script_path: String,
    rx_inbound: mpsc::Receiver<WorkerInbound>,
    tx_outbound: mpsc::Sender<WorkerOutbound>,
    terminate_flag: Arc<AtomicBool>,
    profile: WorkerProfile,
) {
    let (worker_macro_tx, worker_macro_rx) = mpsc::channel();
    let host_data = HostData::<()>::new(worker_macro_tx);
    let proxy = host_data.event_loop_proxy();
    host_data.macro_task_count.fetch_add(1, Ordering::Release);

    let config = RuntimeConfig {
        no_strict: false,
        files: vec![],
        verbose: false,
        extensions: profile.extensions,
        builtins: vec![],
        eventloop_handler: |(), _, _, _| {},
        macro_task_rx: worker_macro_rx,
        import_map: None,
        module_loader: profile.module_loader,
        pre_tick_hook: None,
        jsx_import_source: profile.jsx_import_source.clone(),
    };

    WORKER_INIT.with(|cell| {
        *cell.borrow_mut() = Some(WorkerInitData {
            name: name.clone(),
            outbound: tx_outbound.clone(),
        });
    });

    let mut runtime = match Runtime::try_new(config, host_data) {
        Ok(runtime) => runtime,
        Err(error) => {
            WORKER_INIT.with(|cell| cell.borrow_mut().take());
            let _ = tx_outbound.send(WorkerOutbound::UncaughtError {
                message: error.to_string(),
                filename: script_path,
                lineno: 0,
                colno: 0,
            });
            terminate_flag.store(true, Ordering::Release);
            return;
        }
    };

    std::thread::spawn(move || {
        while let Ok(message) = rx_inbound.recv() {
            let WorkerInbound::Message(payload, blocks) = message else {
                break;
            };
            if proxy
                .post(move |context| {
                    dispatch_self_event(
                        context.agent,
                        context.realm_root,
                        context.host_data,
                        "message",
                        vec![payload],
                        blocks,
                    );
                })
                .is_err()
            {
                return;
            }
        }
        let _ = proxy.post(close_worker);
    });

    let worker_name_for_init = name.clone();
    runtime
        .agent
        .run_in_realm(&runtime.realm_root, |agent, mut gc| {
            let global_obj = agent.current_realm(gc.nogc()).global_object(agent).unbind();
            let key =
                PropertyKey::from_static_str(agent, "__andromeda_init_worker_globals", gc.nogc())
                    .unbind();
            let init_fn = global_obj
                .internal_get(agent, key, Value::from(global_obj), gc.reborrow())
                .unbind();
            if let Ok(init_fn) = init_fn
                && let Ok(func) = Function::try_from(init_fn)
            {
                let name_val = Value::from_string(agent, worker_name_for_init, gc.nogc()).unbind();
                let _ = func.call(agent, Value::Undefined, &mut [name_val], gc.reborrow());
            }
        });

    runtime
        .agent
        .run_in_realm(&runtime.realm_root, |agent, mut gc| {
            for builtin in profile.builtins {
                let realm = agent.current_realm(gc.nogc());
                let source_text = NovaString::from_str(agent, builtin, gc.nogc());
                let script = match parse_script(agent, source_text, realm, true, None, gc.nogc()) {
                    Ok(s) => s,
                    Err(_) => continue,
                };
                let _ = script_evaluation(agent, script.unbind(), gc.reborrow()).unbind();
            }
        });

    let script_path_clone = script_path.clone();
    let entry_result: Result<(), String> =
        runtime
            .agent
            .run_in_realm(&runtime.realm_root, |agent, mut gc| {
                let source = match std::fs::read_to_string(&script_path_clone) {
                    Ok(s) => s,
                    Err(e) => {
                        return Err(format!(
                            "Failed to read worker script {script_path_clone}: {e}"
                        ));
                    }
                };
                let source_text = NovaString::from_string(agent, source, gc.nogc());
                let realm = agent.current_realm(gc.nogc());
                let host_defined = Some(std::rc::Rc::new(script_path_clone.clone()) as HostDefined);
                #[cfg(feature = "jsx")]
                let is_jsx =
                    script_path_clone.ends_with(".jsx") || script_path_clone.ends_with(".tsx");
                let module = match parse_module(
                    agent,
                    source_text,
                    realm,
                    host_defined,
                    #[cfg(feature = "jsx")]
                    profile.jsx_import_source.as_deref().filter(|_| is_jsx),
                    #[cfg(not(feature = "jsx"))]
                    None,
                    gc.nogc(),
                ) {
                    Ok(m) => m,
                    Err(diagnostics) => {
                        return Err(format!(
                            "Parse error in worker module {script_path_clone}: {diagnostics:?}"
                        ));
                    }
                };
                match agent
                    .run_module(module.unbind(), None, gc.reborrow())
                    .unbind()
                {
                    Ok(_) => Ok(()),
                    Err(e) => {
                        let msg = e
                            .value()
                            .string_repr(agent, gc.reborrow())
                            .as_str(agent)
                            .unwrap_or("<non-string error>")
                            .to_string();
                        Err(msg)
                    }
                }
            });

    let leaked_host_hooks = runtime.host_hooks;

    let entry_failed = entry_result.is_err();
    if let Err(msg) = entry_result {
        let _ = tx_outbound.send(WorkerOutbound::UncaughtError {
            message: msg,
            filename: script_path.clone(),
            lineno: 0,
            colno: 0,
        });
        terminate_flag.store(true, Ordering::Release);
    }

    if entry_failed {
        clear_leaked_outbound(leaked_host_hooks);
        return;
    }

    let mut output = runtime.run();
    let failure = match output.result {
        Ok(_) => None,
        Err(RuntimeFailure::Diagnostic(error)) => Some(error.to_string()),
        Err(RuntimeFailure::JavaScript(error)) => {
            Some(output.agent.run_in_realm(&output.realm_root, |agent, gc| {
                error
                    .value()
                    .string_repr(agent, gc)
                    .to_string_lossy(agent)
                    .into_owned()
            }))
        }
    };
    for message in output
        .diagnostics
        .into_iter()
        .map(|error| error.to_string())
        .chain(failure)
    {
        let _ = tx_outbound.send(WorkerOutbound::UncaughtError {
            message,
            filename: script_path.clone(),
            lineno: 0,
            colno: 0,
        });
    }
    clear_leaked_outbound(leaked_host_hooks);

    // Mark this worker as terminated.
    terminate_flag.store(true, Ordering::Release);
}

fn clear_leaked_outbound(host_hooks: &andromeda_core::RuntimeHostHooks<()>) {
    let storage = host_hooks.host_data.storage.borrow();
    if let Some(res) = storage.get::<WorkersResources>() {
        let _ = res.outbound_to_parent.lock().unwrap().take();
    }
}

/// Resolve a function stashed on `globalThis` by property name and call
/// it with the given string arguments. Errors are silently dropped.
///
/// `shared_blocks` carries the SharedDataBlocks of any SharedArrayBuffers
/// in the message; new SharedArrayBuffer objects are minted from them
/// inside the realm (Values cannot be created outside `run_in_realm`) and
/// appended as a trailing JS Array argument.
fn call_global_function(
    agent: &mut nova_vm::ecmascript::GcAgent,
    realm_root: &nova_vm::ecmascript::RealmRoot,
    property_name: &'static str,
    prefix_args_f64: &[f64],
    prefix_args_str: &[&str],
    payload_args: Vec<String>,
    shared_blocks: Vec<SharedDataBlock>,
) {
    let _ = call_global_function_capturing_err(
        agent,
        realm_root,
        property_name,
        prefix_args_f64,
        prefix_args_str,
        payload_args,
        shared_blocks,
    );
}

fn call_global_function_capturing_err(
    agent: &mut nova_vm::ecmascript::GcAgent,
    realm_root: &nova_vm::ecmascript::RealmRoot,
    property_name: &'static str,
    prefix_args_f64: &[f64],
    prefix_args_str: &[&str],
    payload_args: Vec<String>,
    shared_blocks: Vec<SharedDataBlock>,
) -> Option<String> {
    agent.run_in_realm(realm_root, |agent, mut gc| -> Option<String> {
        let global_obj = agent.current_realm(gc.nogc()).global_object(agent).unbind();
        let key = PropertyKey::from_static_str(agent, property_name, gc.nogc()).unbind();
        let value = global_obj
            .internal_get(agent, key, Value::from(global_obj), gc.reborrow())
            .ok()?
            .unbind();
        let func: Function = value.try_into().ok()?;

        let mut js_args: Vec<Value<'static>> = Vec::new();
        for v in prefix_args_f64 {
            js_args.push(Value::from_f64(agent, *v, gc.nogc()).unbind());
        }
        for s in prefix_args_str {
            js_args.push(Value::from_string(agent, s.to_string(), gc.nogc()).unbind());
        }
        for s in payload_args.into_iter() {
            js_args.push(Value::from_string(agent, s, gc.nogc()).unbind());
        }
        if !shared_blocks.is_empty() {
            // Agent-local wrappers preserve object ownership while retaining the shared backing memory.
            let sab_values: Vec<Value> = shared_blocks
                .into_iter()
                .map(|block| {
                    Value::SharedArrayBuffer(
                        SharedArrayBuffer::new_from_data_block(agent, block, gc.nogc()).unbind(),
                    )
                })
                .collect();
            let sab_array = Array::from_slice(agent, sab_values.as_slice(), gc.nogc());
            js_args.push(Value::from(sab_array).unbind());
        }

        let call_result = func
            .call(agent, Value::Undefined, &mut js_args[..], gc.reborrow())
            .map(|_| ())
            .map_err(|e| e.unbind());
        match call_result {
            Ok(()) => None,
            Err(e) => Some(
                e.value()
                    .string_repr(agent, gc.reborrow())
                    .as_str(agent)
                    .unwrap_or("<non-string error>")
                    .to_string(),
            ),
        }
    })
}

pub fn dispatch_parent_event(
    agent: &mut nova_vm::ecmascript::GcAgent,
    realm_root: &nova_vm::ecmascript::RealmRoot,
    worker_id: u32,
    kind: &'static str,
    payload_args: Vec<String>,
    shared_blocks: Vec<SharedDataBlock>,
) {
    call_global_function(
        agent,
        realm_root,
        "__andromeda_dispatch_worker_event",
        &[worker_id as f64],
        &[kind],
        payload_args,
        shared_blocks,
    );
}

pub fn dispatch_self_event(
    agent: &mut nova_vm::ecmascript::GcAgent,
    realm_root: &nova_vm::ecmascript::RealmRoot,
    host_data: &ExtensionHostData,
    kind: &'static str,
    payload_args: Vec<String>,
    shared_blocks: Vec<SharedDataBlock>,
) {
    let err_msg = call_global_function_capturing_err(
        agent,
        realm_root,
        "__andromeda_dispatch_self_event",
        &[],
        &[kind],
        payload_args,
        shared_blocks,
    );
    if let Some(msg) = err_msg {
        let storage = host_data.storage.borrow();
        if let Some(res) = storage.get::<WorkersResources>()
            && let Some(tx) = res.outbound_to_parent.lock().unwrap().as_ref()
        {
            let _ = tx.send(WorkerOutbound::UncaughtError {
                message: msg,
                filename: String::new(),
                lineno: 0,
                colno: 0,
            });
        }
    }
}
