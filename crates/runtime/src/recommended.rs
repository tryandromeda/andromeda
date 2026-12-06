// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::sync::Arc;

use andromeda_core::{CompositeModuleLoader, Extension, HostData, PreTickHook};
use nova_vm::{
    ecmascript::{
        GcAgent, PromiseCapability, RealmRoot, String as NovaString, Value, uint8_array_from_slice,
    },
    engine::{Bindable, Global},
};

use crate::{
    CommandExt, ConsoleExt, CronExt, FetchExt, FfiExt, FileExt, NetExt, ProcessExt,
    RuntimeMacroTask, SocketsExt, StreamsExt, TimeExt, TlsExt, TtyExt, URLExt, WebExt, WebIDLExt,
    WebLocksExt, WorkerProfile, WorkersExt,
};

#[cfg(not(feature = "virtualfs"))]
use crate::FsExt;
#[cfg(feature = "virtualfs")]
use crate::VirtualFsExt;

pub fn web_extensions() -> Vec<Extension> {
    vec![
        WebIDLExt::new_extension(),
        ConsoleExt::new_extension(),
        TimeExt::new_extension(),
        URLExt::new_extension(),
        WebExt::new_extension(),
        WebLocksExt::new_extension(),
        FileExt::new_extension(),
        FetchExt::new_extension(),
        NetExt::new_extension(),
        SocketsExt::new_extension(),
        StreamsExt::new_extension(),
        TlsExt::new_extension(),
    ]
}

#[hotpath::measure]
pub fn recommended_extensions() -> Vec<Extension> {
    demo_extensions(true)
}

fn demo_extensions(include_window: bool) -> Vec<Extension> {
    let mut extensions = web_extensions();
    extensions.extend([
        #[cfg(not(feature = "virtualfs"))]
        FsExt::new_extension(),
        #[cfg(feature = "virtualfs")]
        VirtualFsExt::new_extension(),
        CronExt::new_extension(),
        ProcessExt::new_extension(),
        CommandExt::new_extension(),
        WorkersExt::new_extension(demo_worker_profile),
        TtyExt::new_extension(),
        FfiExt::new_extension(),
        #[cfg(feature = "serve")]
        crate::ServeExt::new_extension(),
        #[cfg(feature = "canvas")]
        crate::CanvasExt::new_extension(),
        #[cfg(feature = "crypto")]
        crate::CryptoExt::new_extension(),
        #[cfg(feature = "storage")]
        crate::LocalStorageExt::new_extension(),
        #[cfg(feature = "storage")]
        crate::SqliteExt::new_extension(),
        #[cfg(feature = "storage")]
        crate::CacheStorageExt::new_extension(),
    ]);
    if include_window {
        #[cfg(feature = "window")]
        extensions.push(crate::WindowExt::new_extension());
    }
    extensions
}

fn demo_worker_profile() -> WorkerProfile {
    let mut loader = CompositeModuleLoader::default_loaders();
    loader.add_loader(Box::new(SocketsExt));
    WorkerProfile {
        extensions: demo_extensions(false),
        builtins: recommended_builtins(),
        module_loader: Some(Arc::new(loader)),
        jsx_import_source: None,
    }
}

pub fn recommended_builtins() -> Vec<&'static str> {
    vec![include_str!("../../../namespace/mod.ts")]
}

/// Returns the per-iteration runtime hook when any bundled extension needs
/// to drive its own event loop on the main thread. Currently used by the
/// `window` extension to pump winit events; `None` otherwise.
pub fn recommended_pre_tick_hook() -> Option<PreTickHook<RuntimeMacroTask>> {
    #[cfg(feature = "window")]
    {
        Some(Box::new(crate::ext::window::pump_windowing_state))
    }
    #[cfg(not(feature = "window"))]
    {
        None
    }
}

#[hotpath::measure]
pub fn recommended_eventloop_handler(
    macro_task: RuntimeMacroTask,
    agent: &mut GcAgent,
    realm_root: &RealmRoot,
    host_data: &HostData<RuntimeMacroTask>,
) {
    match macro_task {
        RuntimeMacroTask::RunInterval(interval_id) => interval_id.run(agent, host_data, realm_root),
        RuntimeMacroTask::ClearInterval(interval_id) => {
            interval_id.clear_and_abort(host_data);
        }
        RuntimeMacroTask::RunAndClearTimeout(timeout_id) => {
            timeout_id.run_and_clear(agent, host_data, realm_root)
        }
        RuntimeMacroTask::ClearTimeout(timeout_id) => {
            timeout_id.clear_and_abort(host_data);
        }
        RuntimeMacroTask::RunCron(cron_id) => cron_id.run(agent, host_data, realm_root),
        RuntimeMacroTask::DispatchSignal(signal_num) => {
            crate::dispatch_signal(agent, host_data, realm_root, signal_num)
        }
        RuntimeMacroTask::ClearCron(cron_id) => {
            cron_id.clear_and_abort(host_data);
        }
        RuntimeMacroTask::ResolvePromiseWithValue(promise_root, value_root) => {
            agent.run_in_realm(realm_root, |agent, mut gc| {
                let promise_value = promise_root.take(agent);
                let resolve_value = value_root.take(agent);
                if let Value::Promise(promise) = promise_value {
                    let promise_capability = PromiseCapability::from_promise(promise, false);
                    promise_capability.resolve(agent, resolve_value, gc.reborrow());
                } else {
                    eprintln!("ResolvePromiseWithValue: expected a Promise, got {promise_value:?}");
                }
            });
        }
        RuntimeMacroTask::RejectPromise(root_value, error_message) => {
            agent.run_in_realm(realm_root, |agent, gc| {
                let value = root_value.take(agent);
                if let Value::Promise(promise) = value {
                    let promise_capability = PromiseCapability::from_promise(promise, false);
                    let error_val = NovaString::from_str(agent, &error_message, gc.nogc());
                    promise_capability.reject(agent, Value::from(error_val), gc.nogc());
                } else {
                    eprintln!("RejectPromise: expected a Promise, got {value:?}");
                }
            });
        }
        RuntimeMacroTask::ResolvePromiseWithString(root_value, string_value) => {
            // First, create the string value in a separate realm call
            let string_global = agent
                .run_in_realm(realm_root, |agent, gc| {
                    let string_val = Value::from_string(agent, string_value, gc.nogc());
                    Some(Global::new(agent, string_val.unbind()))
                })
                .unwrap();

            // Then resolve the promise with the pre-created string
            agent.run_in_realm(realm_root, |agent, gc| {
                let promise_value = root_value.take(agent);
                let string_value = string_global.take(agent);
                if let Value::Promise(promise) = promise_value {
                    let promise_capability = PromiseCapability::from_promise(promise, false);
                    promise_capability.resolve(agent, string_value, gc);
                } else {
                    eprintln!(
                        "ResolvePromiseWithString: expected a Promise, got {promise_value:?}"
                    );
                }
            });
        }
        RuntimeMacroTask::ResolvePromiseWithBytes(root_value, bytes_value) => {
            let hex_string_global = agent
                .run_in_realm(realm_root, |agent, gc| {
                    let mut hex_content = String::new();
                    for b in &bytes_value {
                        use std::fmt::Write;
                        write!(&mut hex_content, "{b:02x}").unwrap();
                    }
                    let string_val = Value::from_string(agent, hex_content, gc.nogc());
                    Some(Global::new(agent, string_val.unbind()))
                })
                .unwrap();

            agent.run_in_realm(realm_root, |agent, gc| {
                let promise_value = root_value.take(agent);
                let string_value = hex_string_global.take(agent);
                if let Value::Promise(promise) = promise_value {
                    let promise_capability = PromiseCapability::from_promise(promise, false);
                    promise_capability.resolve(agent, string_value, gc);
                } else {
                    eprintln!("ResolvePromiseWithBytes: expected a Promise, got {promise_value:?}");
                }
            });
        }
        RuntimeMacroTask::ResolvePromiseWithUint8Array(root_value, bytes_value) => {
            agent.run_in_realm(realm_root, |agent, mut gc| {
                let promise_value = root_value.take(agent);
                if let Value::Promise(promise) = promise_value {
                    let promise_capability = PromiseCapability::from_promise(promise, false);
                    match uint8_array_from_slice(agent, &bytes_value, gc.nogc()) {
                        Ok(array) => promise_capability.resolve(
                            agent,
                            Value::from(array).unbind(),
                            gc.reborrow(),
                        ),
                        Err(error) => {
                            promise_capability.reject(agent, error.value().unbind(), gc.nogc())
                        }
                    }
                } else {
                    eprintln!(
                        "ResolvePromiseWithUint8Array: expected a Promise, got {promise_value:?}"
                    );
                }
            });
        }
        RuntimeMacroTask::RegisterTlsStream(root_value, tls_stream) => {
            // Insert the tls stream into the runtime storage resources and resolve the promise
            let rid = {
                let storage = host_data.storage.borrow();
                let resources: &crate::ext::tls::TlsResources = storage.get().unwrap();
                // Wrap tls_stream into Arc<Mutex<..>> so it can be shared across tasks
                // tls_stream is boxed in the macro task; move the boxed stream out and store in Arc/Mutex
                let boxed = std::sync::Arc::new(tokio::sync::Mutex::new(*tls_stream));
                resources
                    .streams
                    .push(crate::ext::tls::TlsResource::Client(boxed))
            };

            // Resolve the original promise with the numeric rid as string. Pre-create the string value
            // in a separate realm call to avoid borrow conflicts.
            let string_global = agent
                .run_in_realm(realm_root, |agent, gc| {
                    let rid_str = rid.index().to_string();
                    let string_val = Value::from_string(agent, rid_str, gc.nogc());
                    Some(Global::new(agent, string_val.unbind()))
                })
                .unwrap();

            agent.run_in_realm(realm_root, |agent, gc| {
                let promise_value = root_value.take(agent);
                let string_value = string_global.take(agent);
                if let Value::Promise(promise) = promise_value {
                    let promise_capability = PromiseCapability::from_promise(promise, false);
                    promise_capability.resolve(agent, string_value, gc);
                } else {
                    eprintln!("RegisterTlsStream: expected a Promise, got {promise_value:?}");
                }
            });
        }
        RuntimeMacroTask::AcquireLock {
            promise,
            lock_id,
            name,
            mode,
        } => {
            let lock_info = format!(
                "{{\"lockId\":{},\"name\":\"{}\",\"mode\":\"{}\"}}",
                lock_id, name, mode
            );
            let string_global = agent
                .run_in_realm(realm_root, |agent, gc| {
                    let string_val = Value::from_string(agent, lock_info, gc.nogc());
                    Some(Global::new(agent, string_val.unbind()))
                })
                .unwrap();

            // Then resolve the promise with the pre-created string
            agent.run_in_realm(realm_root, |agent, gc| {
                let promise_value = promise.take(agent);
                let string_value = string_global.take(agent);
                if let Value::Promise(promise_obj) = promise_value {
                    let promise_capability = PromiseCapability::from_promise(promise_obj, false);
                    promise_capability.resolve(agent, string_value, gc);
                } else {
                    eprintln!("AcquireLock: expected a Promise, got {promise_value:?}");
                }
            });
        }
        RuntimeMacroTask::ReleaseLock { name, lock_id } => {
            println!("Released lock {} for '{}'", lock_id, name);
            // TODO Implement actual lock release logic that wakes pending tasks
        }
        RuntimeMacroTask::AbortLockRequest { name, lock_id } => {
            // Handle lock request abortion
            println!("Aborted lock request {} for '{}'", lock_id, name);
            // TODO Implement actual abort logic that cancels the associated promise
        }
        RuntimeMacroTask::WorkerDeliverMessage {
            worker_id,
            payload,
            blocks,
        } => {
            crate::ext::workers::dispatch_parent_event(
                agent,
                realm_root,
                worker_id,
                "message",
                vec![payload],
                blocks,
            );
        }
        RuntimeMacroTask::WorkerDeliverMessageError { worker_id, reason } => {
            crate::ext::workers::dispatch_parent_event(
                agent,
                realm_root,
                worker_id,
                "messageerror",
                vec![reason],
                vec![],
            );
        }
        RuntimeMacroTask::WorkerDeliverError {
            worker_id,
            message,
            filename,
            lineno,
            colno,
        } => {
            crate::ext::workers::dispatch_parent_event(
                agent,
                realm_root,
                worker_id,
                "error",
                vec![message, filename, lineno.to_string(), colno.to_string()],
                vec![],
            );
        }
        RuntimeMacroTask::WorkerSelfDeliverMessage { payload, blocks } => {
            crate::ext::workers::dispatch_self_event(
                agent,
                realm_root,
                host_data,
                "message",
                vec![payload],
                blocks,
            );
        }
        RuntimeMacroTask::WorkerForwarderClosed { worker_id } => {
            // Worker has fully exited. Remove its record from the Rust
            // map and let the JS side prune the workerRegistry entry.
            {
                let storage = host_data.storage.borrow();
                if let Some(res) = storage.get::<crate::ext::workers::WorkersResources>() {
                    let _ = res.workers.lock().unwrap().remove(&worker_id);
                }
            }
            crate::ext::workers::dispatch_parent_event(
                agent,
                realm_root,
                worker_id,
                "__cleanup__",
                vec![],
                vec![],
            );
        }
        RuntimeMacroTask::WorkerSelfClose => {
            // Pending timers must not keep a terminated worker alive.
            let storage = host_data.storage.borrow();
            if let Some(res) = storage.get::<crate::ext::workers::WorkersResources>() {
                res.self_close_flag
                    .store(true, std::sync::atomic::Ordering::Release);
            }
            host_data
                .macro_task_count
                .store(0, std::sync::atomic::Ordering::Release);
        }
    }
}
