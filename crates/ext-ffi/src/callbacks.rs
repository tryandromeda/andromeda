// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use andromeda_core::{EventLoopProxy, ExtensionHostData, RuntimeError};
use nova_vm::{
    ecmascript::{Function, call_function},
    engine::Global,
};
use std::{
    cell::RefCell,
    collections::HashMap,
    panic::{AssertUnwindSafe, catch_unwind},
    sync::{
        Weak,
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
        mpsc,
    },
    thread::{self, ThreadId},
};

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
type Replies = Mutex<HashMap<u64, mpsc::SyncSender<NativeValue>>>;
type ErrorQueue = Mutex<Vec<Global<Value<'static>>>>;
pub(super) type Errors = Arc<ErrorQueue>;

pub(super) struct State {
    id: u64,
    owner: ThreadId,
    client: u64,
    definition: ForeignFunction,
    proxy: EventLoopProxy,
    closed: AtomicBool,
    replies: Replies,
    executable: Mutex<Weak<Executable>>,
    operations: Mutex<HashMap<u64, Weak<ErrorQueue>>>,
}

pub(super) struct Executable {
    allocation: *mut libffi::low::ffi_closure,
    code: usize,
    _cif: Box<middle::Cif>,
    state: Arc<State>,
}

// The allocation is immutable after preparation and contains no VM references.
unsafe impl Send for Executable {}
unsafe impl Sync for Executable {}
impl Drop for Executable {
    fn drop(&mut self) {
        unsafe { libffi::low::closure_free(self.allocation) };
    }
}

struct Entry {
    definition: Global<Value<'static>>,
    function: Global<Value<'static>>,
    executable: Arc<Executable>,
    refs: u32,
}

pub(super) struct Registry {
    client: u64,
    entries: HashMap<u64, Entry>,
    retired: Vec<Arc<Executable>>,
    counter: Arc<AtomicU32>,
}
impl Drop for Registry {
    fn drop(&mut self) {
        for entry in self.entries.values() {
            entry.executable.state.cancel();
            self.counter.fetch_sub(entry.refs, Ordering::AcqRel);
        }
    }
}
impl State {
    fn cancel(&self) {
        self.closed.store(true, Ordering::Release);
        for (_, reply) in self.replies.lock().unwrap().drain() {
            let _ = reply.send(NativeValue::zero());
        }
    }
}

fn host(agent: &Agent) -> &ExtensionHostData {
    agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .expect("FFI requires extension host data")
}
fn ensure_registry(agent: &Agent) {
    let host = host(agent);
    let mut storage = host.storage.borrow_mut();
    if !storage.contains::<Registry>() {
        storage.insert(Registry {
            client: NEXT_ID.fetch_add(1, Ordering::Relaxed),
            entries: HashMap::new(),
            retired: Vec::new(),
            counter: host.macro_task_count.clone(),
        });
    }
}

#[derive(Clone)]
struct Frame {
    client: u64,
    context: *mut c_void,
    invoke: unsafe fn(*mut c_void, u64, Vec<NativeValue>) -> NativeValue,
    errors: Errors,
}
thread_local! { static FRAMES: RefCell<Vec<Frame>> = const { RefCell::new(Vec::new()) }; }
struct FrameGuard;
impl Drop for FrameGuard {
    fn drop(&mut self) {
        FRAMES.with(|frames| {
            frames.borrow_mut().pop();
        });
    }
}
struct Context<'a, 'gc, 'scope> {
    agent: &'a mut Agent,
    gc: &'a mut GcScope<'gc, 'scope>,
    errors: Errors,
}
unsafe fn invoke_frame(context: *mut c_void, id: u64, arguments: Vec<NativeValue>) -> NativeValue {
    // The frame is active only while its native call exclusively owns this thread.
    let context = unsafe { &mut *context.cast::<Context<'_, '_, '_>>() };
    match invoke_js(context.agent, id, arguments, context.gc) {
        Ok(result) => result,
        Err(error) => {
            let value = error
                .throw(context.agent, context.gc.reborrow())
                .value()
                .unbind();
            context
                .errors
                .lock()
                .unwrap()
                .push(Global::new(context.agent, value));
            NativeValue::zero()
        }
    }
}

pub(super) fn with_frame<R>(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
    errors: Errors,
    run: impl FnOnce() -> R,
) -> R {
    ensure_registry(agent);
    let client = host(agent)
        .storage
        .borrow()
        .get::<Registry>()
        .unwrap()
        .client;
    let mut context = Context {
        agent,
        gc,
        errors: errors.clone(),
    };
    FRAMES.with(|frames| {
        frames.borrow_mut().push(Frame {
            client,
            context: (&mut context as *mut Context<'_, '_, '_>).cast(),
            invoke: invoke_frame,
            errors,
        })
    });
    let _guard = FrameGuard;
    run()
}

pub(super) fn with_background_frame<R>(errors: Errors, run: impl FnOnce() -> R) -> R {
    FRAMES.with(|frames| {
        frames.borrow_mut().push(Frame {
            client: 0,
            context: ptr::null_mut(),
            invoke: invoke_frame,
            errors,
        })
    });
    let _guard = FrameGuard;
    run()
}

pub(super) fn pins(agent: &Agent) -> Vec<Arc<Executable>> {
    ensure_registry(agent);
    host(agent)
        .storage
        .borrow()
        .get::<Registry>()
        .unwrap()
        .entries
        .values()
        .map(|entry| entry.executable.clone())
        .collect()
}
pub(super) struct Operation {
    id: u64,
    _pins: Vec<Arc<Executable>>,
}
impl Operation {
    pub(super) fn new(pins: Vec<Arc<Executable>>, errors: &Errors) -> Self {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        for pin in &pins {
            pin.state
                .operations
                .lock()
                .unwrap()
                .insert(id, Arc::downgrade(errors));
        }
        Self { id, _pins: pins }
    }
}
impl Drop for Operation {
    fn drop(&mut self) {
        for pin in &self._pins {
            pin.state.operations.lock().unwrap().remove(&self.id);
        }
    }
}
pub(super) fn collect_retired(agent: &Agent) {
    ensure_registry(agent);
    host(agent)
        .storage
        .borrow_mut()
        .get_mut::<Registry>()
        .unwrap()
        .retired
        .retain(|entry| Arc::strong_count(entry) > 1);
}

pub(super) fn take_error(agent: &Agent, errors: &Errors) -> Option<JsError> {
    let mut errors = errors.lock().unwrap();
    let mut first = None;
    for root in errors.drain(..) {
        let value = root.take(agent);
        if first.is_none() {
            first = Some(value);
        }
    }
    first.map(JsError::value)
}

pub(super) fn create(
    agent: &mut Agent,
    definition: ForeignFunction,
    original_definition: Value<'static>,
    callback: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<UnsafeCallback, JsError> {
    Function::try_from(callback).map_err(|_| JsError::type_error("Callback must be callable"))?;
    if definition
        .parameters
        .iter()
        .any(|ty| matches!(ty, NativeType::Void))
    {
        return Err(JsError::type_error("Callback parameters cannot be void"));
    }
    if matches!(definition.result, NativeType::Buffer) {
        return Err(JsError::type_error(
            "Use pointer for a callback returning native memory",
        ));
    }
    ensure_registry(agent);
    let host = host(agent);
    let client = host.storage.borrow().get::<Registry>().unwrap().client;
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let state = Arc::new(State {
        id,
        client,
        owner: thread::current().id(),
        definition: definition.clone(),
        proxy: host.event_loop_proxy(),
        closed: AtomicBool::new(false),
        replies: Mutex::new(HashMap::new()),
        executable: Mutex::new(Weak::new()),
        operations: Mutex::new(HashMap::new()),
    });
    let cif = Box::new(middle::Cif::new(
        definition.parameters.iter().map(NativeType::to_ffi_type),
        definition.result.to_ffi_type(),
    ));
    let (allocation, code) = libffi::low::closure_alloc();
    if allocation.is_null() {
        return Err(JsError::error("Could not allocate native callback"));
    }
    let status = unsafe {
        libffi::raw::ffi_prep_closure_loc(
            allocation,
            cif.as_raw_ptr(),
            Some(trampoline),
            Arc::as_ptr(&state).cast_mut().cast(),
            code.0,
        )
    };
    if status != libffi::raw::ffi_status_FFI_OK {
        unsafe { libffi::low::closure_free(allocation) };
        return Err(JsError::error("Could not prepare native callback"));
    }
    let executable = Arc::new(Executable {
        allocation,
        code: code.0 as usize,
        _cif: cif,
        state: state.clone(),
    });
    *state.executable.lock().unwrap() = Arc::downgrade(&executable);
    let addr = executable.code;
    host.storage
        .borrow_mut()
        .get_mut::<Registry>()
        .unwrap()
        .entries
        .insert(
            id,
            Entry {
                definition: Global::new(agent, original_definition),
                function: Global::new(agent, callback),
                executable,
                refs: 0,
            },
        );
    let _ = gc;
    Ok(UnsafeCallback { id, addr })
}

pub(super) fn reference(agent: &Agent, id: u64, add: bool) -> Result<u32, JsError> {
    ensure_registry(agent);
    let mut storage = host(agent).storage.borrow_mut();
    let registry = storage.get_mut::<Registry>().unwrap();
    let Some(entry) = registry.entries.get_mut(&id) else {
        return Err(JsError::type_error("Callback is closed"));
    };
    if add {
        entry.refs = entry
            .refs
            .checked_add(1)
            .ok_or_else(|| JsError::range_error("Callback reference count overflow"))?;
        registry.counter.fetch_add(1, Ordering::AcqRel);
    } else if entry.refs > 0 {
        entry.refs -= 1;
        registry.counter.fetch_sub(1, Ordering::AcqRel);
    }
    Ok(entry.refs)
}
pub(super) fn close(agent: &Agent, id: u64) {
    ensure_registry(agent);
    let mut storage = host(agent).storage.borrow_mut();
    let registry = storage.get_mut::<Registry>().unwrap();
    if let Some(entry) = registry.entries.remove(&id) {
        entry.executable.state.cancel();
        registry.counter.fetch_sub(entry.refs, Ordering::AcqRel);
        entry.function.take(agent);
        entry.definition.take(agent);
        // An active native call may still be returning through this trampoline.
        if Arc::strong_count(&entry.executable) > 1 {
            registry.retired.push(entry.executable);
        }
    }
}
pub(super) fn retain_metadata(
    agent: &mut Agent,
    id: u64,
    this: Value<'static>,
    gc: &GcScope<'_, '_>,
) {
    let metadata = {
        let storage = host(agent).storage.borrow();
        storage
            .get::<Registry>()
            .and_then(|registry| registry.entries.get(&id))
            .map(|entry| {
                (
                    entry.definition.get(agent, gc.nogc()).unbind(),
                    entry.function.get(agent, gc.nogc()).unbind(),
                )
            })
    };
    if let (Some((definition, callback)), Value::EmbedderObject(object)) = (metadata, this) {
        object.set_internal_value(agent, 0, definition);
        object.set_internal_value(agent, 1, callback);
    }
}

pub(super) fn is_open(agent: &Agent, id: u64) -> bool {
    ensure_registry(agent);
    host(agent)
        .storage
        .borrow()
        .get::<Registry>()
        .unwrap()
        .entries
        .contains_key(&id)
}

fn invoke_js(
    agent: &mut Agent,
    id: u64,
    arguments: Vec<NativeValue>,
    gc: &mut GcScope<'_, '_>,
) -> Result<NativeValue, JsError> {
    let (callback, definition) = {
        let storage = host(agent).storage.borrow();
        let Some(entry) = storage
            .get::<Registry>()
            .and_then(|registry| registry.entries.get(&id))
        else {
            return Ok(NativeValue::zero());
        };
        (
            entry.function.get(agent, gc.nogc()),
            entry.executable.state.definition.clone(),
        )
    };
    let callback = callback.scope(agent, gc.nogc());
    let mut roots = Vec::with_capacity(arguments.len());
    for (value, ty) in arguments.into_iter().zip(&definition.parameters) {
        let value = native_to_js(agent, value, ty, gc)?;
        roots.push(Global::new(agent, value));
    }
    let mut values: Vec<_> = roots
        .iter()
        .map(|root| root.get(agent, gc.nogc()).unbind())
        .collect();
    let function = Function::try_from(callback.get(agent)).unwrap();
    let result = call_function(
        agent,
        function,
        Value::Undefined,
        Some(ArgumentsList::from_mut_slice(&mut values)),
        gc.reborrow(),
    )
    .unbind();
    for root in roots {
        root.take(agent);
    }
    let result = result.map_err(|error| JsError::value(error.value().unbind()))?;
    marshal_js_arg(agent, result, &definition.result, gc)
}

unsafe extern "C" fn trampoline(
    _cif: *mut libffi::low::ffi_cif,
    result: *mut c_void,
    args: *mut *mut c_void,
    userdata: *mut c_void,
) {
    // libffi owns the ABI frame while the registered allocation owns userdata.
    let state = unsafe { &*userdata.cast::<State>() };
    let _pin = state.executable.lock().unwrap().upgrade();
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        if state.closed.load(Ordering::Acquire) {
            return NativeValue::zero();
        }
        let arguments = state
            .definition
            .parameters
            .iter()
            .enumerate()
            .map(|(index, ty)| unsafe { read_argument(*args.add(index), ty) })
            .collect();
        let frame = FRAMES.with(|frames| {
            frames
                .borrow()
                .iter()
                .rev()
                .find(|frame| frame.client == state.client)
                .cloned()
        });
        if state.owner == thread::current().id() {
            return frame.map_or_else(NativeValue::zero, |frame| unsafe {
                (frame.invoke)(frame.context, state.id, arguments)
            });
        }
        let errors = FRAMES
            .with(|frames| frames.borrow().last().map(|frame| frame.errors.clone()))
            .or_else(|| {
                let operations = state.operations.lock().unwrap();
                (operations.len() == 1)
                    .then(|| operations.values().next().and_then(Weak::upgrade))
                    .flatten()
            });
        let ticket = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = mpsc::sync_channel(1);
        {
            let mut replies = state.replies.lock().unwrap();
            if state.closed.load(Ordering::Acquire) {
                return NativeValue::zero();
            }
            replies.insert(ticket, sender);
        }
        let Some(executable) = state.executable.lock().unwrap().upgrade() else {
            return NativeValue::zero();
        };
        let state = executable.state.clone();
        let state_for_task = state.clone();
        if state
            .proxy
            .post(move |context| {
                let state = state_for_task;
                let Some(sender) = state.replies.lock().unwrap().remove(&ticket) else {
                    return;
                };
                let result = if state.closed.load(Ordering::Acquire) {
                    NativeValue::zero()
                } else {
                    context
                        .agent
                        .run_in_realm(context.realm_root, |agent, mut gc| {
                            match invoke_js(agent, state.id, arguments, &mut gc) {
                                Ok(value) => value,
                                Err(error) => {
                                    let value = error.throw(agent, gc.reborrow()).value().unbind();
                                    if let Some(errors) = errors {
                                        errors.lock().unwrap().push(Global::new(agent, value));
                                    } else {
                                        context.host_data.report_diagnostic(
                                            RuntimeError::runtime_error(
                                                "Uncaught exception in native callback",
                                            ),
                                        );
                                    }
                                    NativeValue::zero()
                                }
                            }
                        })
                };
                let _ = sender.send(result);
            })
            .is_err()
        {
            state.replies.lock().unwrap().remove(&ticket);
            return NativeValue::zero();
        }
        receiver.recv().unwrap_or_else(|_| NativeValue::zero())
    }));
    unsafe {
        write_result(
            result,
            outcome.unwrap_or_else(|_| NativeValue::zero()),
            &state.definition.result,
        )
    };
}

unsafe fn read_argument(pointer: *mut c_void, ty: &NativeType) -> NativeValue {
    macro_rules! read {
        ($field:ident, $ty:ty) => {
            NativeValue {
                $field: unsafe { pointer.cast::<$ty>().read_unaligned() },
            }
        };
    }
    match ty {
        NativeType::Void => NativeValue::zero(),
        NativeType::Bool => read!(u8_value, u8),
        NativeType::U8 => read!(u8_value, u8),
        NativeType::I8 => read!(i8_value, i8),
        NativeType::U16 => read!(u16_value, u16),
        NativeType::I16 => read!(i16_value, i16),
        NativeType::U32 => read!(u32_value, u32),
        NativeType::I32 => read!(i32_value, i32),
        NativeType::U64 => read!(u64_value, u64),
        NativeType::I64 => read!(i64_value, i64),
        NativeType::USize => read!(usize_value, usize),
        NativeType::ISize => read!(isize_value, isize),
        NativeType::F32 => read!(f32_value, f32),
        NativeType::F64 => read!(f64_value, f64),
        _ => read!(pointer, *mut c_void),
    }
}
unsafe fn write_result(pointer: *mut c_void, value: NativeValue, ty: &NativeType) {
    macro_rules! write {
        ($ty:ty, $value:expr) => {
            unsafe { pointer.cast::<$ty>().write_unaligned($value) }
        };
    }
    match ty {
        NativeType::Void => {}
        NativeType::Bool => write!(usize, usize::from(value.bool_value)),
        NativeType::U8 => write!(usize, value.u8_value as usize),
        NativeType::I8 => write!(isize, value.i8_value as isize),
        NativeType::U16 => write!(usize, value.u16_value as usize),
        NativeType::I16 => write!(isize, value.i16_value as isize),
        NativeType::U32 => write!(usize, value.u32_value as usize),
        NativeType::I32 => write!(isize, value.i32_value as isize),
        NativeType::U64 => write!(u64, value.u64_value),
        NativeType::I64 => write!(i64, value.i64_value),
        NativeType::USize => write!(usize, value.usize_value),
        NativeType::ISize => write!(isize, value.isize_value),
        NativeType::F32 => write!(f32, value.f32_value),
        NativeType::F64 => write!(f64, value.f64_value),
        _ => write!(*mut c_void, value.pointer),
    }
}

#[cfg(test)]
mod tests {
    use andromeda_core::{HostData, Runtime, RuntimeConfig, RuntimeFile};
    use andromeda_native::{native_fn, native_module};
    use nova_vm::{ecmascript::Agent, engine::GcScope};
    use std::sync::mpsc;

    #[native_module("test:ffi-gc")]
    mod fixture {
        use super::*;
        #[native_fn]
        pub fn collect(agent: &mut Agent, gc: &mut GcScope<'_, '_>) {
            agent.gc(gc.reborrow());
        }
    }

    #[test]
    fn callbacks_preserve_gc_roots_and_thrown_values() {
        let source = r#"
import { UnsafeCallback, UnsafeFnPointer } from 'andromeda:ffi';
import { collect } from 'test:ffi-gc';
function assert(value) { if (!value) throw new Error('Callback GC regression'); }
const definition = { parameters: ['i32'], result: 'i32' };
let garbage = Array.from({length: 100}, () => ({}));
let callback = new UnsafeCallback(definition, value => { collect(); return value + 41; });
const pointer = new UnsafeFnPointer(callback.pointer, definition);
garbage = null;
callback = null;
collect();
assert(pointer.call(1) === 42);
const reason = {};
const coercing = new UnsafeCallback(definition, () => ({ valueOf() { collect(); throw reason; } }));
const coercingPointer = new UnsafeFnPointer(coercing.pointer, definition);
let caught;
try { coercingPointer.call(0); } catch (error) { caught = error; }
assert(caught === reason);
coercing.close();
collect();
"#;
        let (sender, receiver) = mpsc::channel::<andromeda_core::MacroTask<()>>();
        let runtime = Runtime::try_new(
            RuntimeConfig {
                no_strict: false,
                files: vec![RuntimeFile::Source {
                    path: "ffi-gc.js".into(),
                    content: source.into(),
                }],
                verbose: false,
                extensions: vec![crate::FfiExt::new_extension(), fixture::new_extension()],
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
        if let Err(andromeda_core::RuntimeFailure::JavaScript(error)) = output.result {
            output.agent.run_in_realm(&output.realm_root, |agent, gc| {
                panic!("{}", error.to_string(agent, gc).to_string_lossy(agent));
            });
        }
        assert!(output.result.is_ok(), "{:?}", output.result);
    }
}
