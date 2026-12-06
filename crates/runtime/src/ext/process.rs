// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use andromeda_core::{
    ErrorReporter, Extension, ExtensionModule, ExtensionOp, HostData, MacroTask, OpsStorage,
    RuntimeError, TaskId,
};
use nova_vm::{
    ecmascript::{Agent, ArgumentsList, Array, JsResult, Value},
    engine::{Bindable, GcScope, Global},
};
use std::{collections::HashMap, env};

#[cfg(unix)]
use signal_hook::consts::*;
#[cfg(windows)]
use signal_hook::consts::{SIGBREAK, SIGINT};

use crate::RuntimeMacroTask;

struct ProcessExtResources {
    args: Vec<String>,
    handlers: HashMap<i32, SignalHandler>,
}

/// A registered signal listener: the macro task watching for the signal and its JS callback.
struct SignalHandler {
    task: TaskId,
    callback: Global<Value<'static>>,
}

/// Run the JS listener for `signal_num`. The callback is copied out of storage first.
pub fn dispatch_signal(
    agent: &mut nova_vm::ecmascript::GcAgent,
    host_data: &HostData<RuntimeMacroTask>,
    realm_root: &nova_vm::ecmascript::RealmRoot,
    signal_num: i32,
) {
    agent.run_in_realm(realm_root, |agent, gc| {
        let callback = {
            let storage = host_data.storage.borrow();
            let Some(handler) = storage
                .get::<ProcessExtResources>()
                .and_then(|resources| resources.handlers.get(&signal_num))
            else {
                return;
            };
            handler.callback.get(agent, gc.nogc()).unbind()
        };
        super::time::call_timer_callback(agent, callback, gc);
    });
}

/// Process extension for Andromeda.
/// This extension provides access to internal functions relating to the process.
#[derive(Default)]
pub struct ProcessExt;

#[hotpath::measure_all]
impl ProcessExt {
    pub fn new_extension() -> Extension {
        Self::with_args(vec![])
    }

    pub fn with_args(args: Vec<String>) -> Extension {
        Extension {
            modules: const {
                &[ExtensionModule::new(
                    "andromeda:process",
                    include_str!("./process.ts"),
                )]
            },
            name: "process",
            ops: vec![
                ExtensionOp::new("internal_exit", Self::internal_exit, 1, false),
                ExtensionOp::new("internal_get_args", Self::internal_get_args, 0, false),
                ExtensionOp::new("internal_get_version", Self::internal_get_version, 0, false),
                ExtensionOp::new(
                    "internal_get_exec_path",
                    Self::internal_get_exec_path,
                    0,
                    false,
                ),
                ExtensionOp::new("internal_get_cwd", Self::internal_get_cwd, 0, false),
                ExtensionOp::new("internal_get_env", Self::internal_get_env, 1, false),
                ExtensionOp::new("internal_set_env", Self::internal_set_env, 2, false),
                ExtensionOp::new("internal_delete_env", Self::internal_delete_env, 1, false),
                ExtensionOp::new(
                    "internal_get_env_keys",
                    Self::internal_get_env_keys,
                    0,
                    false,
                ),
                ExtensionOp::new(
                    "internal_add_signal_listener",
                    Self::internal_add_signal_listener,
                    2,
                    false,
                ),
                ExtensionOp::new(
                    "internal_remove_signal_listener",
                    Self::internal_remove_signal_listener,
                    2,
                    false,
                ),
            ],
            storage: Some(Box::new(move |storage: &mut OpsStorage| {
                storage.insert(ProcessExtResources {
                    args,
                    handlers: HashMap::new(),
                });
            })),
            files: vec![],
        }
    }

    /// Exit the process with the given exit code.
    fn internal_exit<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        std::process::exit(args[0].to_int32(agent, gc.reborrow()).unbind()?);
    }

    fn internal_get_version<'gc>(
        agent: &mut Agent,
        _this: Value,
        _: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let gc = gc.into_nogc();
        Ok(Value::from_string(agent, env!("CARGO_PKG_VERSION").to_string(), gc).unbind())
    }

    fn internal_get_args<'gc>(
        agent: &mut Agent,
        _this: Value,
        _: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let host_data = agent
            .get_host_data()
            .downcast_ref::<HostData<RuntimeMacroTask>>()
            .expect("the process extension requires runtime host data");
        let args = host_data
            .storage
            .borrow()
            .get::<ProcessExtResources>()
            .map(|resources| resources.args.clone())
            .unwrap_or_default();
        let args = args
            .into_iter()
            .map(|argument| Value::from_string(agent, argument, gc.nogc()))
            .collect::<Vec<_>>();

        Ok(Array::from_slice(agent, args.as_slice(), gc.nogc())
            .unbind()
            .into())
    }
    fn internal_get_exec_path<'gc>(
        agent: &mut Agent,
        _this: Value,
        _: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let path = env::current_exe().map_err(|error| {
            agent
                .throw_exception(
                    nova_vm::ecmascript::ExceptionType::Error,
                    format!("Cannot locate the running executable {error}"),
                    gc.nogc(),
                )
                .unbind()
        })?;
        Ok(Value::from_string(agent, path.to_string_lossy().into_owned(), gc.nogc()).unbind())
    }

    fn internal_get_cwd<'gc>(
        agent: &mut Agent,
        _this: Value,
        _: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let cwd = match env::current_dir() {
            Ok(path) => path.to_string_lossy().into_owned(),
            Err(e) => {
                let error = RuntimeError::process_error(
                    "get_cwd",
                    format!("Failed to get current working directory: {e}"),
                );
                format!("Error: {}", ErrorReporter::format_error(&error))
            }
        };
        Ok(
            nova_vm::ecmascript::String::from_string(agent, cwd, gc.nogc())
                .unbind()
                .into(),
        )
    }

    fn internal_get_env<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let key = args.get(0);
        let key = key.to_string(agent, gc.reborrow()).unbind()?;
        let key_str = key.as_str(agent).expect("String is not valid UTF-8");

        match env::var(key_str) {
            Ok(value) => Ok(
                nova_vm::ecmascript::String::from_string(agent, value, gc.nogc())
                    .unbind()
                    .into(),
            ),
            Err(env::VarError::NotPresent) => Ok(Value::Undefined),
            Err(env::VarError::NotUnicode(_)) => {
                let error = RuntimeError::encoding_error(
                    "UTF-8",
                    format!("Environment variable '{key_str}' contains invalid Unicode"),
                );
                let error_msg = ErrorReporter::format_error(&error);
                Ok(nova_vm::ecmascript::String::from_string(
                    agent,
                    format!("Error: {error_msg}"),
                    gc.nogc(),
                )
                .unbind()
                .into())
            }
        }
    }

    fn internal_set_env<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let key = args.get(0);
        let key = key.to_string(agent, gc.reborrow()).unbind()?;

        let value = args.get(1);
        let value = value.to_string(agent, gc.reborrow()).unbind().unbind()?;

        unsafe {
            env::set_var(
                key.as_str(agent).expect("String is not valid UTF-8"),
                value.as_str(agent).expect("String is not valid UTF-8"),
            );
        }

        Ok(Value::Undefined)
    }

    fn internal_delete_env<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let key = args.get(0);
        let key = key.to_string(agent, gc.reborrow()).unbind()?;

        unsafe {
            env::remove_var(key.as_str(agent).expect("String is not valid UTF-8"));
        }

        Ok(Value::Undefined)
    }
    fn internal_get_env_keys<'gc>(
        agent: &mut Agent,
        _this: Value,
        _: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let keys = env::vars()
            .map(|(k, _)| k)
            .map(|s| nova_vm::ecmascript::String::from_string(agent, s, gc.nogc()).into())
            .collect::<Vec<_>>();

        Ok(Array::from_slice(agent, keys.as_slice(), gc.nogc())
            .unbind()
            .into())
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

    /// Register a JS dispatcher to run each time the signal arrives. Keeps the process alive.
    fn internal_add_signal_listener<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let signal_name = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
        let signal_name = signal_name.as_str(agent).unwrap_or("").to_string();
        let callback = args.get(1);
        if !callback.is_function() {
            return Err(agent.throw_exception_with_static_message(
                nova_vm::ecmascript::ExceptionType::TypeError,
                "Signal listener must be a function",
                gc.into_nogc(),
            ));
        }
        let Some(signal_num) = Self::signal_number(&signal_name) else {
            return Err(agent.throw_exception(
                nova_vm::ecmascript::ExceptionType::TypeError,
                format!("Unsupported signal: {signal_name}"),
                gc.into_nogc(),
            ));
        };

        let callback = Global::new(agent, callback.unbind());
        let host_data = agent.get_host_data();
        let host_data: &HostData<RuntimeMacroTask> = host_data.downcast_ref().unwrap();
        let tx = host_data.macro_task_tx();
        let task = host_data.spawn_macro_task(async move {
            #[cfg(unix)]
            {
                use tokio::signal::unix::{SignalKind, signal};
                let Ok(mut stream) = signal(SignalKind::from_raw(signal_num)) else {
                    return;
                };
                while stream.recv().await.is_some() {
                    if tx
                        .send(MacroTask::User(RuntimeMacroTask::DispatchSignal(
                            signal_num,
                        )))
                        .is_err()
                    {
                        break;
                    }
                }
            }
            #[cfg(windows)]
            {
                // Windows delivers Ctrl+C / Ctrl+Break as console events.
                if signal_num == SIGINT {
                    let Ok(mut stream) = tokio::signal::windows::ctrl_c() else {
                        return;
                    };
                    while stream.recv().await.is_some() {
                        if tx
                            .send(MacroTask::User(RuntimeMacroTask::DispatchSignal(
                                signal_num,
                            )))
                            .is_err()
                        {
                            break;
                        }
                    }
                } else {
                    let Ok(mut stream) = tokio::signal::windows::ctrl_break() else {
                        return;
                    };
                    while stream.recv().await.is_some() {
                        if tx
                            .send(MacroTask::User(RuntimeMacroTask::DispatchSignal(
                                signal_num,
                            )))
                            .is_err()
                        {
                            break;
                        }
                    }
                }
            }
        });

        let previous = {
            let mut storage = host_data.storage.borrow_mut();
            let resources: &mut ProcessExtResources = storage.get_mut().unwrap();
            resources
                .handlers
                .insert(signal_num, SignalHandler { task, callback })
        };
        if let Some(previous) = previous {
            host_data.abort_macro_task(previous.task);
            host_data.clear_macro_task(previous.task);
        }
        Ok(Value::Undefined)
    }

    fn internal_remove_signal_listener<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let signal_name = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
        let signal_name = signal_name.as_str(agent).unwrap_or("").to_string();
        let Some(signal_num) = Self::signal_number(&signal_name) else {
            return Ok(Value::Undefined);
        };
        let host_data = agent.get_host_data();
        let host_data: &HostData<RuntimeMacroTask> = host_data.downcast_ref().unwrap();
        let removed = {
            let mut storage = host_data.storage.borrow_mut();
            let resources: &mut ProcessExtResources = storage.get_mut().unwrap();
            resources.handlers.remove(&signal_num)
        };
        if let Some(handler) = removed {
            host_data.abort_macro_task(handler.task);
            host_data.clear_macro_task(handler.task);
        }
        Ok(Value::Undefined)
    }
}
