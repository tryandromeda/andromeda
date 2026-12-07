// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::{collections::HashMap, env};

use andromeda_core::{
    Extension, ExtensionHostData, ExtensionModule, OpsStorage, RuntimeError, RuntimeResult,
    TaskContext, TaskId, call_callback,
};
use andromeda_native::{define_method, prelude::*};
use nova_vm::{
    ecmascript::{Agent, Array, Function, Object, OrdinaryObject, Value},
    engine::{Bindable, GcScope, Global, Scopable},
};

#[cfg(unix)]
use signal_hook::consts::*;
#[cfg(windows)]
use signal_hook::consts::{SIGBREAK, SIGINT};

struct ProcessExtResources {
    args: Vec<String>,
    handlers: HashMap<i32, SignalHandler>,
}

struct SignalHandler {
    task: TaskId,
    listeners: Vec<Global<Function<'static>>>,
}

fn dispatch_signal(context: TaskContext<'_>, signal_num: i32) {
    context
        .agent
        .run_in_realm(context.realm_root, |agent, mut gc| {
            let callbacks: Vec<Value<'static>> = {
                let storage = context.storage.borrow();
                let Some(handler) = storage
                    .get::<ProcessExtResources>()
                    .and_then(|resources| resources.handlers.get(&signal_num))
                else {
                    return;
                };
                handler
                    .listeners
                    .iter()
                    .map(|cb| Value::from(cb.get(agent, gc.nogc())).unbind())
                    .collect()
            };
            for cb in callbacks {
                call_callback(agent, cb, gc.reborrow());
            }
        });
}

fn signal_number(name: &str) -> Option<i32> {
    Some(match name {
        #[cfg(unix)]
        "SIGTERM" => SIGTERM,
        #[cfg(unix)]
        "SIGINT" => SIGINT,
        #[cfg(unix)]
        "SIGHUP" => SIGHUP,
        #[cfg(unix)]
        "SIGQUIT" => SIGQUIT,
        #[cfg(unix)]
        "SIGUSR1" => SIGUSR1,
        #[cfg(unix)]
        "SIGUSR2" => SIGUSR2,
        #[cfg(unix)]
        "SIGWINCH" => SIGWINCH,
        #[cfg(unix)]
        "SIGALRM" => SIGALRM,
        #[cfg(unix)]
        "SIGCHLD" => SIGCHLD,
        #[cfg(unix)]
        "SIGPIPE" => SIGPIPE,
        #[cfg(windows)]
        "SIGINT" => SIGINT,
        #[cfg(windows)]
        "SIGBREAK" => SIGBREAK,
        _ => return None,
    })
}

#[native_fn]
fn env_get(agent: &mut Agent, gc: &mut GcScope<'_, '_>, key: String) -> Value<'static> {
    match env::var(&key) {
        Ok(val) => Value::from_string(agent, val, gc.nogc()).unbind(),
        Err(_) => Value::Undefined,
    }
}

#[native_fn]
fn env_set(key: String, value: String) {
    unsafe {
        env::set_var(&key, &value);
    }
}

#[native_fn]
fn env_remove(key: String) {
    unsafe {
        env::remove_var(&key);
    }
}

#[native_fn]
fn env_keys(agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
    let keys: Vec<Value> = env::vars()
        .map(|(k, _)| nova_vm::ecmascript::String::from_string(agent, k, gc.nogc()).into())
        .collect();
    Array::from_slice(agent, &keys, gc.nogc()).unbind().into()
}

#[native_module("andromeda:process")]
#[js(
    ts_decl = "export const args: string[];\nexport const version: string;\nexport type Signal = \"SIGABRT\" | \"SIGALRM\" | \"SIGBREAK\" | \"SIGBUS\" | \"SIGCHLD\" | \"SIGCONT\" | \"SIGEMT\" | \"SIGFPE\" | \"SIGHUP\" | \"SIGILL\" | \"SIGINFO\" | \"SIGINT\" | \"SIGIO\" | \"SIGPOLL\" | \"SIGUNUSED\" | \"SIGKILL\" | \"SIGPIPE\" | \"SIGPROF\" | \"SIGPWR\" | \"SIGQUIT\" | \"SIGSEGV\" | \"SIGSTKFLT\" | \"SIGSTOP\" | \"SIGSYS\" | \"SIGTERM\" | \"SIGTRAP\" | \"SIGTSTP\" | \"SIGTTIN\" | \"SIGTTOU\" | \"SIGURG\" | \"SIGUSR1\" | \"SIGUSR2\" | \"SIGVTALRM\" | \"SIGWINCH\" | \"SIGXCPU\" | \"SIGXFSZ\";\nexport namespace env {\n  function get(key: string): string | undefined;\n  function set(key: string, value: string): void;\n  function remove(key: string): void;\n  function keys(): string[];\n}"
)]
pub mod process_module {
    use super::*;

    /// Locate the executable running this process.
    #[native_fn(name = "execPath")]
    pub fn exec_path() -> Result<String, JsError> {
        env::current_exe()
            .map(|p| p.to_string_lossy().into_owned())
            .map_err(|e| JsError::error(format!("Failed to get executable path {e}")))
    }

    /// Return the current working directory as an absolute path.
    #[native_fn]
    pub fn cwd() -> Result<String, JsError> {
        env::current_dir()
            .map(|p| p.to_string_lossy().into_owned())
            .map_err(|e| {
                JsError::error(RuntimeError::process_error("cwd", e.to_string()).to_string())
            })
    }

    /// Exit the program with an optional exit code.
    #[native_fn]
    pub fn exit(code: Option<i32>) {
        std::process::exit(code.unwrap_or(0));
    }

    /// Register a listener for the given OS signal.
    #[native_fn(name = "addSignalListener")]
    pub fn add_signal_listener(
        agent: &mut Agent,
        #[js(ts_type = "Signal")] signal_name: String,
        #[js(ts_type = "() => void")] handler: Value<'static>,
    ) -> Result<(), JsError> {
        let func = Function::try_from(handler)
            .map_err(|_| JsError::type_error("Handler must be a function"))?
            .unbind();
        let signal_num = signal_number(&signal_name)
            .ok_or_else(|| JsError::type_error(format!("Unsupported signal {signal_name}")))?;

        let global_fn = Global::new(agent, func);
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();

        let needs_spawn = {
            let mut storage = host_data.storage.borrow_mut();
            let resources = storage.get_mut::<ProcessExtResources>().unwrap();
            if let Some(existing) = resources.handlers.get_mut(&signal_num) {
                existing.listeners.push(global_fn);
                false
            } else {
                let proxy = host_data.event_loop_proxy();
                let task = host_data.spawn_macro_task(async move {
                    let post_signal =
                        || proxy.post(move |context| dispatch_signal(context, signal_num));
                    #[cfg(unix)]
                    {
                        use tokio::signal::unix::{SignalKind, signal};
                        let Ok(mut stream) = signal(SignalKind::from_raw(signal_num)) else {
                            return;
                        };
                        while stream.recv().await.is_some() {
                            if post_signal().is_err() {
                                break;
                            }
                        }
                    }
                    #[cfg(windows)]
                    {
                        if signal_num == SIGINT {
                            let Ok(mut stream) = tokio::signal::windows::ctrl_c() else {
                                return;
                            };
                            while stream.recv().await.is_some() {
                                if post_signal().is_err() {
                                    break;
                                }
                            }
                        } else {
                            let Ok(mut stream) = tokio::signal::windows::ctrl_break() else {
                                return;
                            };
                            while stream.recv().await.is_some() {
                                if post_signal().is_err() {
                                    break;
                                }
                            }
                        }
                    }
                });
                resources.handlers.insert(
                    signal_num,
                    SignalHandler {
                        task,
                        listeners: vec![global_fn],
                    },
                );
                true
            }
        };
        let _ = needs_spawn;
        Ok(())
    }

    /// Remove a previously registered signal listener.
    #[native_fn(name = "removeSignalListener")]
    pub fn remove_signal_listener(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        #[js(ts_type = "Signal")] signal_name: String,
        #[js(ts_type = "() => void")] handler: Value<'static>,
    ) {
        let Ok(func) = Function::try_from(handler) else {
            return;
        };
        let func = func.unbind();
        let Some(signal_num) = signal_number(&signal_name) else {
            return;
        };
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let abort_task = {
            let mut storage = host_data.storage.borrow_mut();
            let resources = storage.get_mut::<ProcessExtResources>().unwrap();
            if let Some(entry) = resources.handlers.get_mut(&signal_num) {
                entry
                    .listeners
                    .retain(|g| g.get(agent, gc.nogc()).unbind() != func);
                if entry.listeners.is_empty() {
                    resources.handlers.remove(&signal_num).map(|h| h.task)
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some(task) = abort_task {
            host_data.abort_macro_task(task);
            host_data.clear_macro_task(task);
        }
    }
}

fn init_process_module(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<Vec<(&'static str, Value<'static>)>> {
    let mut exports = process_module::init_native_module(agent, gc)?;

    let args_vec: Vec<String> = {
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let storage = host_data.storage.borrow();
        storage
            .get::<ProcessExtResources>()
            .map(|r| r.args.clone())
            .unwrap_or_default()
    };
    let js_args: Vec<Value> = args_vec
        .into_iter()
        .map(|s| nova_vm::ecmascript::String::from_string(agent, s, gc.nogc()).into())
        .collect();
    let args_arr: Value<'static> = Array::from_slice(agent, &js_args, gc.nogc())
        .unbind()
        .into();
    exports.push(("args", args_arr));

    let version_val = Value::from_static_str(agent, env!("CARGO_PKG_VERSION"), gc.nogc()).unbind();
    exports.push(("version", version_val));

    let env_obj: Object<'static> = OrdinaryObject::create_empty_object(agent, gc.nogc())
        .unbind()
        .into();
    let scoped_env = env_obj.scope(agent, gc.nogc());
    define_method(
        agent,
        scoped_env.get(agent).unbind(),
        "get",
        __nova_env_get,
        1,
        gc,
    )?;
    define_method(
        agent,
        scoped_env.get(agent).unbind(),
        "set",
        __nova_env_set,
        2,
        gc,
    )?;
    define_method(
        agent,
        scoped_env.get(agent).unbind(),
        "remove",
        __nova_env_remove,
        1,
        gc,
    )?;
    define_method(
        agent,
        scoped_env.get(agent).unbind(),
        "keys",
        __nova_env_keys,
        0,
        gc,
    )?;
    exports.push(("env", Value::from(scoped_env.get(agent)).unbind()));

    Ok(exports)
}

/// Process extension providing env, args, cwd, exit, and OS signals.
#[derive(Default)]
pub struct ProcessExt;

impl ProcessExt {
    pub fn new_extension() -> Extension {
        Self::with_args(vec![])
    }

    pub fn with_args(args: Vec<String>) -> Extension {
        Extension {
            modules: const {
                &[ExtensionModule::native(
                    "andromeda:process",
                    init_process_module,
                )]
            },
            id: "andromeda:process",
            dependencies: &[],
            ops: vec![],
            storage: Some(Box::new(move |storage: &mut OpsStorage| {
                storage.insert(ProcessExtResources {
                    args,
                    handlers: HashMap::new(),
                });
            })),
            files: vec![],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn syncs_generated_dts() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/process.d.ts");
        std::fs::write(&path, process_module::DTS).unwrap();
        assert!(process_module::DTS.contains("export function cwd("));
        assert!(process_module::DTS.contains("export namespace env"));
    }
}
