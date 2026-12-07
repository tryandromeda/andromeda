// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use andromeda_core::{
    EventLoopProxy, Extension, ExtensionHostData, ExtensionModule, RuntimeResult,
};
use andromeda_native::{
    FromJsValue, NativeClass, create_closure, define_value_property, native_class, native_module,
};
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, Array, EmbedderObject, ExceptionType, Function, InternalMethods,
        JsResult, Object, OrdinaryObject, PromiseCapability, PropertyKey, ScopedArgumentsList,
        String as JsString, Value, call_function,
    },
    engine::{Bindable, GcScope, Global, Scopable},
};
use std::{
    collections::{HashMap, VecDeque},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU32, AtomicU64, Ordering},
    },
};
use wtf8::Wtf8Buf;

type Name = Vec<u16>;
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_CLIENT: AtomicU64 = AtomicU64::new(1);
static BROKER: OnceLock<Mutex<HashMap<String, Broker>>> = OnceLock::new();

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Exclusive,
    Shared,
}
impl Mode {
    fn text(self) -> &'static str {
        if self == Self::Shared {
            "shared"
        } else {
            "exclusive"
        }
    }
}
#[derive(Clone)]
struct Ticket {
    id: u64,
    client: u64,
    name: Name,
    mode: Mode,
    proxy: EventLoopProxy,
}
#[derive(Default)]
struct Broker {
    held: HashMap<Name, Vec<Ticket>>,
    pending: HashMap<Name, VecDeque<Ticket>>,
    revoked: HashMap<u64, u64>,
}
#[derive(Clone, Copy)]
enum Action {
    Grant(u64, bool),
    Revoke(u64),
}
impl Broker {
    fn grantable(&self, name: &Name, mode: Mode) -> bool {
        self.held.get(name).is_none_or(|items| {
            items.is_empty() || mode == Mode::Shared && items.iter().all(|t| t.mode == Mode::Shared)
        })
    }
    fn process(&mut self, name: &Name) -> Vec<(EventLoopProxy, Action)> {
        let mut actions = Vec::new();
        while let Some(mode) = self
            .pending
            .get(name)
            .and_then(|q| q.front())
            .map(|t| t.mode)
        {
            if !self.grantable(name, mode) {
                break;
            }
            let ticket = self.pending.get_mut(name).unwrap().pop_front().unwrap();
            actions.push((ticket.proxy.clone(), Action::Grant(ticket.id, true)));
            self.held.entry(name.clone()).or_default().push(ticket);
        }
        if self.pending.get(name).is_some_and(VecDeque::is_empty) {
            self.pending.remove(name);
        }
        actions
    }
    fn remove(&mut self, id: u64) -> Vec<(EventLoopProxy, Action)> {
        self.revoked.remove(&id);
        let mut changed = Vec::new();
        for (name, tickets) in &mut self.held {
            let before = tickets.len();
            tickets.retain(|t| t.id != id);
            if before != tickets.len() {
                changed.push(name.clone());
            }
        }
        for (name, tickets) in &mut self.pending {
            let before = tickets.len();
            tickets.retain(|t| t.id != id);
            if before != tickets.len() {
                changed.push(name.clone());
            }
        }
        self.held.retain(|_, tickets| !tickets.is_empty());
        let mut actions = Vec::new();
        for name in changed {
            actions.extend(self.process(&name));
        }
        actions
    }
}
fn broker() -> &'static Mutex<HashMap<String, Broker>> {
    BROKER.get_or_init(|| Mutex::new(HashMap::new()))
}
fn dispatch(actions: Vec<(EventLoopProxy, Action)>) {
    for (proxy, action) in actions {
        let _ = proxy.post(move |context| {
            context
                .agent
                .run_in_realm(context.realm_root, |agent, mut gc| match action {
                    Action::Grant(id, acquired) => grant(agent, id, acquired, &mut gc),
                    Action::Revoke(id) => {
                        let reason = exception(agent, "The lock was stolen", "AbortError", &mut gc);
                        settle(agent, id, reason, true, &mut gc);
                    }
                })
        });
    }
}
fn release(id: u64) {
    let actions = broker()
        .lock()
        .unwrap()
        .values_mut()
        .flat_map(|state| state.remove(id))
        .collect();
    dispatch(actions);
}
struct LiveTask(Arc<AtomicU32>);
impl LiveTask {
    fn new(counter: Arc<AtomicU32>) -> Self {
        counter.fetch_add(1, Ordering::Release);
        Self(counter)
    }
}
impl Drop for LiveTask {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Release);
    }
}
struct Request {
    name: Name,
    mode: Mode,
    callback: Option<Global<Function<'static>>>,
    promise: Global<Value<'static>>,
    signal: Option<Global<Value<'static>>>,
    abort: Option<Global<Value<'static>>>,
    _live: LiveTask,
}
struct Registry {
    client: u64,
    partition: String,
    requests: HashMap<u64, Request>,
    _lifetime: Global<EmbedderObject<'static>>,
}
fn release_client(partition: &str, client: u64) {
    let actions = {
        let mut partitions = broker().lock().unwrap();
        let Some(state) = partitions.get_mut(partition) else {
            return;
        };
        let ids: Vec<_> = state
            .held
            .values()
            .flatten()
            .chain(state.pending.values().flatten())
            .filter(|ticket| ticket.client == client)
            .map(|ticket| ticket.id)
            .chain(
                state
                    .revoked
                    .iter()
                    .filter(|(_, owner)| **owner == client)
                    .map(|(id, _)| *id),
            )
            .collect();
        ids.into_iter().flat_map(|id| state.remove(id)).collect()
    };
    dispatch(actions);
}
struct ClientLifetime {
    partition: String,
    client: u64,
}
impl Drop for ClientLifetime {
    fn drop(&mut self) {
        release_client(&self.partition, self.client);
    }
}
impl Drop for Registry {
    fn drop(&mut self) {
        release_client(&self.partition, self.client);
    }
}

fn read<'gc>(
    agent: &mut Agent,
    object: Object<'static>,
    name: &'static str,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let key = PropertyKey::from_static_str(agent, name, gc.nogc()).unbind();
    object.internal_get(agent, key, Value::from(object), gc)
}
fn dom_string<'gc>(
    agent: &mut Agent,
    value: Value<'static>,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Name> {
    let text = value.to_string(agent, gc.reborrow()).unbind()?;
    Ok(text.as_wtf8(agent).to_ill_formed_utf16().collect())
}
fn js_name(agent: &mut Agent, name: &[u16], gc: &GcScope<'_, '_>) -> Value<'static> {
    Value::from(JsString::from_wtf8_buf(
        agent,
        Wtf8Buf::from_ill_formed_utf16(name),
        gc.nogc(),
    ))
    .unbind()
}
fn exception(
    agent: &mut Agent,
    message: &str,
    name: &str,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let global = agent.current_global_object(gc.nogc()).unbind();
    if let Ok(value) = read(agent, global, "DOMException", gc.reborrow()).unbind()
        && let Ok(ctor) = Function::try_from(value)
    {
        let ctor = ctor.scope(agent, gc.nogc());
        let mut args = [
            Value::from_string(agent, message.to_string(), gc.nogc()).unbind(),
            Value::from_string(agent, name.to_string(), gc.nogc()).unbind(),
        ];
        let function = ctor.get(agent);
        if let Ok(object) = function
            .internal_construct(
                agent,
                ArgumentsList::from_mut_slice(&mut args),
                function,
                gc.reborrow(),
            )
            .unbind()
        {
            return Value::from(object);
        }
    }
    agent
        .throw_exception(ExceptionType::Error, format!("{name} {message}"), gc.nogc())
        .value()
        .unbind()
}
fn internal<'gc>(
    agent: &mut Agent,
    name: &'static str,
    args: &mut [Value<'static>],
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let global = agent.current_global_object(gc.nogc()).unbind();
    let internal = read(agent, global, "__andromeda__", gc.reborrow()).unbind()?;
    let object = Object::try_from(internal).unwrap();
    let function = read(agent, object, name, gc.reborrow()).unbind()?;
    let function = Function::try_from(function).unwrap();
    call_function(
        agent,
        function,
        Value::Undefined,
        Some(ArgumentsList::from_mut_slice(args)),
        gc,
    )
}
fn take_request(agent: &Agent, id: u64) -> Option<Request> {
    let host = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap();
    host.storage
        .borrow_mut()
        .get_mut::<Registry>()?
        .requests
        .remove(&id)
}
fn remove_abort(agent: &mut Agent, request: &mut Request, gc: &mut GcScope<'_, '_>) {
    if let Some(signal) = request.signal.take() {
        let signal = signal.take(agent);
        if let Some(handler) = request.abort.take() {
            let handler = handler.take(agent);
            let mut args = [signal, handler];
            let _ = internal(
                agent,
                "internal_abort_signal_remove",
                &mut args,
                gc.reborrow(),
            );
        }
    }
}
fn settle(
    agent: &mut Agent,
    id: u64,
    value: Value<'static>,
    rejected: bool,
    gc: &mut GcScope<'_, '_>,
) {
    let (revoked, actions) = {
        let mut partitions = broker().lock().unwrap();
        let revoked = partitions
            .values()
            .any(|state| state.revoked.contains_key(&id));
        let actions = partitions
            .values_mut()
            .flat_map(|state| state.remove(id))
            .collect();
        (revoked, actions)
    };
    let rejected = rejected || revoked;
    let value = if revoked {
        exception(agent, "The lock was stolen", "AbortError", gc)
    } else {
        value
    };
    let value = value.scope(agent, gc.nogc());
    if let Some(mut request) = take_request(agent, id) {
        remove_abort(agent, &mut request, gc);
        if let Some(callback) = request.callback {
            callback.take(agent);
        }
        if let Value::Promise(promise) = request.promise.take(agent) {
            let capability = PromiseCapability::from_promise(promise, false);
            if rejected {
                capability.reject(agent, value.get(agent), gc.nogc());
            } else {
                capability.resolve(agent, value.get(agent), gc.reborrow());
            }
        }
    }
    dispatch(actions);
}
struct Completion {
    id: u64,
    rejected: bool,
}
fn complete<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let object = EmbedderObject::try_from(this).unwrap();
    let state = object.data::<Completion>(agent).unwrap();
    let (id, rejected) = (state.id, state.rejected);
    settle(agent, id, args.get(0).unbind(), rejected, &mut gc);
    Ok(Value::Undefined)
}
struct Abort {
    id: u64,
}
fn abort<'gc>(
    agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let object = EmbedderObject::try_from(this).unwrap();
    let id = object.data::<Abort>(agent).unwrap().id;
    let signal = {
        let host = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let storage = host.storage.borrow();
        storage
            .get::<Registry>()
            .and_then(|registry| registry.requests.get(&id))
            .and_then(|request| request.signal.as_ref())
            .map(|signal| signal.get(agent, gc.nogc()))
    };
    if let Some(signal) = signal {
        let reason = internal(
            agent,
            "internal_abort_signal_reason",
            &mut [signal],
            gc.reborrow(),
        )
        .unbind()?;
        settle(agent, id, reason, true, &mut gc);
    }
    Ok(Value::Undefined)
}
fn grant(agent: &mut Agent, id: u64, acquired: bool, gc: &mut GcScope<'_, '_>) {
    let Some(mut request) = take_request(agent, id) else {
        release(id);
        return;
    };
    if let Some(signal) = request.signal.as_ref() {
        let signal = signal.get(agent, gc.nogc());
        let aborted = internal(
            agent,
            "internal_abort_signal_aborted",
            &mut [signal],
            gc.reborrow(),
        )
        .unbind();
        if matches!(aborted, Ok(Value::Boolean(true))) {
            let reason = internal(
                agent,
                "internal_abort_signal_reason",
                &mut [signal],
                gc.reborrow(),
            )
            .unbind()
            .unwrap_or(Value::Undefined);
            let host = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap();
            host.storage
                .borrow_mut()
                .get_mut::<Registry>()
                .unwrap()
                .requests
                .insert(id, request);
            settle(agent, id, reason, true, gc);
            return;
        }
    }
    remove_abort(agent, &mut request, gc);
    let callback = request.callback.take().unwrap().take(agent);
    let lock = if acquired {
        Value::from(
            Lock {
                name: request.name.clone(),
                mode: request.mode,
            }
            .into_embedder_object(agent, gc),
        )
    } else {
        Value::Null
    };
    let host = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap();
    host.storage
        .borrow_mut()
        .get_mut::<Registry>()
        .unwrap()
        .requests
        .insert(id, request);
    let mut callback_args = [lock];
    let result = call_function(
        agent,
        callback,
        Value::Undefined,
        Some(ArgumentsList::from_mut_slice(&mut callback_args)),
        gc.reborrow(),
    )
    .unbind();
    let value = match result {
        Ok(value) => value,
        Err(error) => {
            settle(agent, id, error.value().unbind(), true, gc);
            return;
        }
    };
    let waiting = match nova_vm::ecmascript::Promise::resolve(agent, value, gc.reborrow()).unbind()
    {
        Ok(promise) => promise.scope(agent, gc.nogc()),
        Err(error) => {
            settle(agent, id, error.value().unbind(), true, gc);
            return;
        }
    };
    let fulfilled = create_closure(
        agent,
        "lockFulfilled",
        1,
        complete,
        Completion {
            id,
            rejected: false,
        },
        gc,
    )
    .unwrap();
    let fulfilled = fulfilled.scope(agent, gc.nogc());
    let rejected = create_closure(
        agent,
        "lockRejected",
        1,
        complete,
        Completion { id, rejected: true },
        gc,
    )
    .unwrap();
    let rejected = rejected.scope(agent, gc.nogc());
    nova_vm::ecmascript::perform_promise_then(
        agent,
        waiting.get(agent),
        fulfilled.get(agent),
        rejected.get(agent),
        None,
        gc.nogc(),
    );
}
fn request_inner<'gc>(
    agent: &mut Agent,
    this: Value<'static>,
    args: ScopedArgumentsList<'_>,
    gc: &mut GcScope<'gc, '_>,
) -> JsResult<'static, Value<'static>> {
    let (client, partition) = {
        let manager = LockManager::borrow_from_this(agent, this, gc.reborrow())
            .map_err(|error| error.unbind())?;
        (manager.client, manager.partition.clone())
    };
    if args.len(agent) < 2 {
        return Err(agent
            .throw_exception_with_static_message(
                ExceptionType::TypeError,
                "request requires two arguments",
                gc.nogc(),
            )
            .unbind());
    }
    let name = dom_string(agent, args.get(agent, 0, gc.nogc()).unbind(), gc.reborrow()).unbind()?;
    let mut mode = Mode::Exclusive;
    let mut available = false;
    let mut steal = false;
    let mut signal = None;
    let callback_value = if args.len(agent) >= 3 {
        let options = args.get(agent, 1, gc.nogc()).unbind();
        if !options.is_undefined() && !options.is_null() {
            let Ok(object) = Object::try_from(options) else {
                return Err(agent
                    .throw_exception_with_static_message(
                        ExceptionType::TypeError,
                        "LockOptions must be an object",
                        gc.nogc(),
                    )
                    .unbind());
            };
            let object = object.scope(agent, gc.nogc());
            let value = read(agent, object.get(agent), "ifAvailable", gc.reborrow()).unbind()?;
            available = bool::from_js(agent, value, gc.reborrow()).unbind()?;
            let value = read(agent, object.get(agent), "mode", gc.reborrow()).unbind()?;
            if !value.is_undefined() {
                let text = dom_string(agent, value, gc.reborrow()).unbind()?;
                mode = if text == "exclusive".encode_utf16().collect::<Vec<_>>() {
                    Mode::Exclusive
                } else if text == "shared".encode_utf16().collect::<Vec<_>>() {
                    Mode::Shared
                } else {
                    return Err(agent
                        .throw_exception_with_static_message(
                            ExceptionType::TypeError,
                            "Invalid lock mode",
                            gc.nogc(),
                        )
                        .unbind());
                };
            }
            let value = read(agent, object.get(agent), "signal", gc.reborrow()).unbind()?;
            if !value.is_undefined() {
                internal(
                    agent,
                    "internal_abort_signal_aborted",
                    &mut [value],
                    gc.reborrow(),
                )
                .unbind()?;
                signal = Some(value.scope(agent, gc.nogc()));
            }
            let value = read(agent, object.get(agent), "steal", gc.reborrow()).unbind()?;
            steal = bool::from_js(agent, value, gc.reborrow()).unbind()?;
        }
        args.get(agent, 2, gc.nogc()).unbind()
    } else {
        args.get(agent, 1, gc.nogc()).unbind()
    };
    let Ok(callback) = Function::try_from(callback_value) else {
        return Err(agent
            .throw_exception_with_static_message(
                ExceptionType::TypeError,
                "Expected a lock callback",
                gc.nogc(),
            )
            .unbind());
    };
    let callback = callback.scope(agent, gc.nogc());
    if name.first() == Some(&45)
        || steal && (available || mode != Mode::Exclusive)
        || signal.is_some() && (steal || available)
    {
        let reason = exception(
            agent,
            "Unsupported lock request options",
            "NotSupportedError",
            gc,
        );
        return Err(andromeda_native::JsError::value(reason)
            .throw(agent, gc.reborrow())
            .unbind());
    }
    if let Some(signal) = &signal {
        let value = signal.get(agent);
        if matches!(
            internal(
                agent,
                "internal_abort_signal_aborted",
                &mut [value],
                gc.reborrow()
            )
            .unbind()?,
            Value::Boolean(true)
        ) {
            let reason = internal(
                agent,
                "internal_abort_signal_reason",
                &mut [value],
                gc.reborrow(),
            )
            .unbind()?;
            return Err(andromeda_native::JsError::value(reason)
                .throw(agent, gc.reborrow())
                .unbind());
        }
    }
    let capability = PromiseCapability::new(agent, gc.nogc()).unbind();
    let promise = Value::Promise(capability.promise());
    let promise = promise.scope(agent, gc.nogc());
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let abort = if let Some(signal) = &signal {
        let function =
            create_closure(agent, "abortLockRequest", 0, abort, Abort { id }, gc).unwrap();
        let function = function.scope(agent, gc.nogc());
        internal(
            agent,
            "internal_abort_signal_add",
            &mut [signal.get(agent), function.get(agent)],
            gc.reborrow(),
        )
        .unbind()?;
        Some(Global::new(agent, function.get(agent)))
    } else {
        None
    };
    let host = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap();
    let proxy = host.event_loop_proxy();
    let request = Request {
        name: name.clone(),
        mode,
        callback: Some(Global::new(agent, callback.get(agent))),
        promise: Global::new(agent, promise.get(agent)),
        signal: signal.map(|signal| Global::new(agent, signal.get(agent))),
        abort,
        _live: LiveTask::new(host.macro_task_count.clone()),
    };
    host.storage
        .borrow_mut()
        .get_mut::<Registry>()
        .unwrap()
        .requests
        .insert(id, request);
    let ticket = Ticket {
        id,
        client,
        name: name.clone(),
        mode,
        proxy: proxy.clone(),
    };
    let actions = {
        let mut partitions = broker().lock().unwrap();
        let state = partitions.entry(partition).or_default();
        let mut actions = Vec::new();
        if steal {
            if let Some(tickets) = state.held.remove(&name) {
                state
                    .revoked
                    .extend(tickets.iter().map(|ticket| (ticket.id, ticket.client)));
                actions.extend(
                    tickets
                        .into_iter()
                        .map(|ticket| (ticket.proxy, Action::Revoke(ticket.id))),
                );
            }
            state
                .pending
                .entry(name.clone())
                .or_default()
                .push_front(ticket);
        } else if available
            && (state
                .pending
                .get(&name)
                .is_some_and(|queue| !queue.is_empty())
                || !state.grantable(&name, mode))
        {
            actions.push((proxy, Action::Grant(id, false)));
        } else {
            state
                .pending
                .entry(name.clone())
                .or_default()
                .push_back(ticket);
        }
        actions.extend(state.process(&name));
        actions
    };
    dispatch(actions);
    Ok(promise.get(agent))
}
fn rejected(agent: &mut Agent, reason: Value<'static>, gc: &mut GcScope<'_, '_>) -> Value<'static> {
    let capability = PromiseCapability::new(agent, gc.nogc()).unbind();
    let promise = capability.promise();
    capability.reject(agent, reason, gc.nogc());
    Value::Promise(promise)
}
fn snapshot(agent: &mut Agent, partition: &str, gc: &mut GcScope<'_, '_>) -> Value<'static> {
    let (held, pending) = {
        let partitions = broker().lock().unwrap();
        let empty = Broker::default();
        let state = partitions.get(partition).unwrap_or(&empty);
        (
            state.held.values().flatten().cloned().collect::<Vec<_>>(),
            state
                .pending
                .values()
                .flatten()
                .cloned()
                .collect::<Vec<_>>(),
        )
    };
    let object = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind())
        .scope(agent, gc.nogc());
    for (key, tickets) in [("held", held), ("pending", pending)] {
        let mut entries = Vec::new();
        for ticket in tickets {
            let entry =
                Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind())
                    .scope(agent, gc.nogc());
            let name = js_name(agent, &ticket.name, gc);
            define_value_property(agent, entry.get(agent), "name", name, true, gc).unwrap();
            let mode = Value::from_static_str(agent, ticket.mode.text(), gc.nogc()).unbind();
            define_value_property(agent, entry.get(agent), "mode", mode, true, gc).unwrap();
            let client =
                Value::from_string(agent, format!("client-{}", ticket.client), gc.nogc()).unbind();
            define_value_property(agent, entry.get(agent), "clientId", client, true, gc).unwrap();
            entries.push(Value::from(entry.get(agent)).unbind());
        }
        let list = Array::from_slice(agent, &entries, gc.nogc()).unbind();
        define_value_property(agent, object.get(agent), key, Value::from(list), true, gc).unwrap();
    }
    Value::from(object.get(agent)).unbind()
}
pub use web_locks_module::{Lock, LockManager};
#[native_module("andromeda:web-locks")]
#[js(
    ts_decl = "export type LockMode = \"exclusive\" | \"shared\";\nexport interface LockOptions { mode?: LockMode; ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal; }\nexport interface LockInfo { name?: string; mode?: LockMode; clientId?: string; }\nexport interface LockManagerSnapshot { held?: LockInfo[]; pending?: LockInfo[]; }"
)]
pub mod web_locks_module {
    use super::*;
    #[derive(Clone)]
    pub struct Lock {
        pub(super) name: Name,
        pub(super) mode: Mode,
    }
    #[native_class]
    #[js(webidl)]
    impl Lock {
        #[getter]
        #[js(ts_return = "string")]
        pub fn name(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            js_name(agent, &self.name, gc)
        }
        #[getter]
        #[js(ts_return = "LockMode")]
        pub fn mode(&self) -> &'static str {
            self.mode.text()
        }
    }
    #[derive(Clone)]
    pub struct LockManager {
        pub(super) client: u64,
        pub(super) partition: String,
    }
    #[native_class]
    #[js(webidl)]
    impl LockManager {
        #[js(instance, length = 2)]
        #[js(
            ts_decl = "request<T>(name: string, callback: (lock: Lock) => T | PromiseLike<T>): Promise<T>;\nrequest<T>(name: string, options: LockOptions, callback: (lock: Lock | null) => T | PromiseLike<T>): Promise<T>;"
        )]
        pub fn request(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
            mut args: ArgumentsList,
        ) -> Value<'static> {
            let receiver = this.scope(agent, gc.nogc());
            let result = args.with_scoped(
                agent,
                |agent, args, mut gc| request_inner(agent, receiver.get(agent), args, &mut gc),
                gc.reborrow(),
            );
            match result {
                Ok(promise) => promise,
                Err(error) => rejected(agent, error.value().unbind(), gc),
            }
        }
        #[js(instance, ts_return = "Promise<LockManagerSnapshot>")]
        pub fn query(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Value<'static> {
            let partition = match LockManager::borrow_from_this(agent, this, gc.reborrow()) {
                Ok(manager) => manager.partition.clone(),
                Err(error) => return rejected(agent, error.value().unbind(), gc),
            };
            let capability = PromiseCapability::new(agent, gc.nogc()).unbind();
            let promise = capability.promise();
            let promise = Global::new(agent, Value::Promise(promise));
            let proxy = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap()
                .event_loop_proxy();
            let live = LiveTask::new(
                agent
                    .get_host_data()
                    .downcast_ref::<ExtensionHostData>()
                    .unwrap()
                    .macro_task_count
                    .clone(),
            );
            let returned = promise.get(agent, gc.nogc());
            let _ = proxy.post(move |context| {
                let _live = live;
                context
                    .agent
                    .run_in_realm(context.realm_root, |agent, mut gc| {
                        let value = snapshot(agent, &partition, &mut gc);
                        if let Value::Promise(promise) = promise.take(agent) {
                            PromiseCapability::from_promise(promise, false)
                                .resolve(agent, value, gc);
                        }
                    })
            });
            returned
        }
    }
}
fn init(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<Vec<(&'static str, Value<'static>)>> {
    let exports = web_locks_module::init_native_module(agent, gc)?;
    let client = NEXT_CLIENT.fetch_add(1, Ordering::Relaxed);
    let partition = andromeda_native::storage_directory()
        .map_err(|error| {
            andromeda_core::RuntimeError::extension_error("web-locks", error.to_string()).boxed()
        })?
        .to_string_lossy()
        .into_owned();
    let lifetime = EmbedderObject::new(
        agent,
        ClientLifetime {
            partition: partition.clone(),
            client,
        },
        None,
        gc.nogc(),
    )
    .unbind();
    let lifetime = Global::new(agent, lifetime);
    agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap()
        .storage
        .borrow_mut()
        .insert(Registry {
            client,
            partition: partition.clone(),
            requests: HashMap::new(),
            _lifetime: lifetime,
        });
    let global = agent
        .current_global_object(gc.nogc())
        .unbind()
        .scope(agent, gc.nogc());
    for (name, value) in &exports {
        define_value_property(agent, global.get(agent), name, *value, false, gc)?;
    }
    let manager = Value::from(LockManager { client, partition }.into_embedder_object(agent, gc));
    let manager = manager.scope(agent, gc.nogc());
    define_value_property(
        agent,
        global.get(agent),
        "__andromeda_locks__",
        manager.get(agent),
        false,
        gc,
    )?;
    if let Ok(value) = read(agent, global.get(agent), "navigator", gc.reborrow()).unbind()
        && let Ok(navigator) = Object::try_from(value)
    {
        define_value_property(agent, navigator, "locks", manager.get(agent), true, gc)?;
    }
    Ok(exports)
}
#[derive(Default)]
pub struct WebLocksExt;
impl WebLocksExt {
    pub fn new_extension() -> Extension {
        Extension {
            id: "andromeda:web-locks",
            dependencies: &[],
            ops: vec![],
            storage: None,
            files: vec![],
            modules: const { &[ExtensionModule::native("andromeda:web-locks", init)] },
        }
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn syncs_generated_dts() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/locks.d.ts");
        std::fs::write(path, crate::web_locks_module::DTS).unwrap();
    }
}
#[cfg(test)]
mod lifetime_tests {
    use andromeda_core::{
        HostData, Runtime, RuntimeConfig, RuntimeFailure, RuntimeFile, RuntimeOutput,
    };
    use andromeda_native::{native_fn, native_module};
    use nova_vm::ecmascript::Agent;
    use std::sync::mpsc;

    #[native_module("test:lock-lifetime")]
    mod fixture {
        use super::*;
        #[native_fn]
        pub fn stop(agent: &mut Agent) {
            agent
                .get_host_data()
                .downcast_ref::<andromeda_core::ExtensionHostData>()
                .unwrap()
                .stop_waiting_for_tasks();
        }
    }
    fn run(source: &str) -> RuntimeOutput {
        let (sender, receiver) = mpsc::channel::<andromeda_core::MacroTask<()>>();
        let runtime = Runtime::try_new(
            RuntimeConfig {
                no_strict: false,
                files: vec![RuntimeFile::Source {
                    path: "lock-lifetime.js".into(),
                    content: source.into(),
                }],
                verbose: false,
                extensions: vec![
                    super::WebLocksExt::new_extension(),
                    fixture::new_extension(),
                ],
                builtins: vec![],
                eventloop_handler: |(), _, _, _| {},
                macro_task_rx: receiver,
                import_map: None,
                module_loader: None,
                pre_tick_hook: None,
                jsx_import_source: None,
            },
            HostData::new(sender),
        )
        .unwrap();
        let mut output = runtime.run();
        if let Err(RuntimeFailure::JavaScript(error)) = output.result {
            output.agent.run_in_realm(&output.realm_root, |agent, gc| {
                panic!("{}", error.to_string(agent, gc).to_string_lossy(agent))
            });
        }
        assert!(output.result.is_ok(), "{:?}", output.result);
        output
    }
    #[test]
    fn dropping_an_agent_releases_its_shared_coordinator_locks() {
        let owner = run(
            "import { stop } from 'test:lock-lifetime'; globalThis.__andromeda_locks__.request('native-agent-lifetime', () => { stop(); return new Promise(() => {}); });",
        );
        let observer = run(
            "await globalThis.__andromeda_locks__.request('native-agent-lifetime', { ifAvailable: true }, lock => { if (lock !== null) throw new Error('Agent lock was not shared'); });",
        );
        drop(owner);
        let successor = run(
            "await globalThis.__andromeda_locks__.request('native-agent-lifetime', { ifAvailable: true }, lock => { if (lock === null) throw new Error('Agent drop did not release its lock'); });",
        );
        drop(observer);
        drop(successor);
    }
}
