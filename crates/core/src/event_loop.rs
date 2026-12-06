// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::{
    fmt,
    sync::{Arc, mpsc::Sender},
};

use nova_vm::{
    ecmascript::{GcAgent, PromiseCapability, RealmRoot, Value, uint8_array_from_slice},
    engine::{Bindable, Global},
};

use crate::{ExtensionHostData, LocalOpsStorage};

pub struct TaskContext<'runtime> {
    pub agent: &'runtime mut GcAgent,
    pub realm_root: &'runtime RealmRoot,
    pub storage: &'runtime LocalOpsStorage,
    pub host_data: &'runtime ExtensionHostData,
}

pub fn complete_text_promise(
    agent: &mut GcAgent,
    realm_root: &RealmRoot,
    root: Global<Value<'static>>,
    result: Result<String, String>,
) {
    agent.run_in_realm(realm_root, |agent, gc| {
        let Value::Promise(promise) = root.take(agent) else {
            return;
        };
        let capability = PromiseCapability::from_promise(promise, false);
        match result {
            Ok(text) => {
                let value = Value::from_string(agent, text, gc.nogc()).unbind();
                capability.resolve(agent, value, gc);
            }
            Err(message) => {
                let value = Value::from_string(agent, message, gc.nogc());
                capability.reject(agent, value, gc.nogc());
            }
        }
    });
}

pub struct RuntimeCallback(Box<dyn FnOnce(TaskContext<'_>) + Send>);

impl RuntimeCallback {
    pub(crate) fn run(self, context: TaskContext<'_>) {
        (self.0)(context);
    }
}

impl fmt::Debug for RuntimeCallback {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("RuntimeCallback(..)")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EventLoopClosed;

impl fmt::Display for EventLoopClosed {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Runtime event loop is closed")
    }
}

impl std::error::Error for EventLoopClosed {}

#[derive(Clone)]
pub struct EventLoopProxy(Arc<dyn Fn(ExtensionTask) -> Result<(), EventLoopClosed> + Send + Sync>);

impl EventLoopProxy {
    pub(crate) fn new<UserMacroTask: Send + 'static>(
        sender: Sender<MacroTask<UserMacroTask>>,
    ) -> Self {
        Self(Arc::new(move |task| {
            sender
                .send(MacroTask::Extension(task))
                .map_err(|_| EventLoopClosed)
        }))
    }

    /// Queue work on the runtime thread without keeping the runtime alive.
    pub fn post(
        &self,
        callback: impl FnOnce(TaskContext<'_>) + Send + 'static,
    ) -> Result<(), EventLoopClosed> {
        self.send(ExtensionTask::Run(RuntimeCallback(Box::new(callback))))
    }

    pub fn send(&self, task: ExtensionTask) -> Result<(), EventLoopClosed> {
        (self.0)(task)
    }
}

#[derive(Debug)]
pub enum ExtensionTask {
    ResolvePromise(Global<Value<'static>>),
    ResolvePromiseWithValue(Global<Value<'static>>, Global<Value<'static>>),
    ResolvePromiseWithString(Global<Value<'static>>, String),
    ResolvePromiseWithHex(Global<Value<'static>>, Vec<u8>),
    ResolvePromiseWithUint8Array(Global<Value<'static>>, Vec<u8>),
    RejectPromise(Global<Value<'static>>, String),
    Run(RuntimeCallback),
}

impl ExtensionTask {
    pub fn complete_text_promise(
        root: Global<Value<'static>>,
        result: Result<String, String>,
    ) -> Self {
        match result {
            Ok(text) => Self::ResolvePromiseWithString(root, text),
            Err(message) => Self::RejectPromise(root, message),
        }
    }

    pub(crate) fn run(self, context: TaskContext<'_>) {
        let agent = &mut *context.agent;
        let realm = context.realm_root;
        match self {
            Self::Run(callback) => callback.run(context),
            Self::ResolvePromiseWithString(root, text) => {
                complete_text_promise(agent, realm, root, Ok(text))
            }
            Self::RejectPromise(root, message) => {
                complete_text_promise(agent, realm, root, Err(message))
            }
            Self::ResolvePromiseWithHex(root, bytes) => {
                const DIGITS: &[u8; 16] = b"0123456789abcdef";
                let mut encoded = String::with_capacity(bytes.len() * 2);
                for byte in bytes {
                    encoded.push(char::from(DIGITS[usize::from(byte >> 4)]));
                    encoded.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
                }
                complete_text_promise(agent, realm, root, Ok(encoded));
            }
            Self::ResolvePromise(root) => agent.run_in_realm(realm, |agent, gc| {
                if let Value::Promise(promise) = root.take(agent) {
                    PromiseCapability::from_promise(promise, false).resolve(
                        agent,
                        Value::Undefined,
                        gc,
                    );
                }
            }),
            Self::ResolvePromiseWithValue(root, value) => agent.run_in_realm(realm, |agent, gc| {
                let value = value.take(agent);
                if let Value::Promise(promise) = root.take(agent) {
                    PromiseCapability::from_promise(promise, false).resolve(agent, value, gc);
                }
            }),
            Self::ResolvePromiseWithUint8Array(root, bytes) => {
                agent.run_in_realm(realm, |agent, mut gc| {
                    if let Value::Promise(promise) = root.take(agent) {
                        let capability = PromiseCapability::from_promise(promise, false);
                        match uint8_array_from_slice(agent, &bytes, gc.nogc()) {
                            Ok(array) => capability.resolve(
                                agent,
                                Value::from(array).unbind(),
                                gc.reborrow(),
                            ),
                            Err(error) => {
                                capability.reject(agent, error.value().unbind(), gc.nogc())
                            }
                        }
                    }
                })
            }
        }
    }
}

#[derive(Debug)]
pub enum MacroTask<UserMacroTask> {
    Extension(ExtensionTask),
    User(UserMacroTask),
}
