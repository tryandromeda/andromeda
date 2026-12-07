// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native W3C File API (`Blob`, `File`) and WHATWG `FormData`.

use std::{
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use andromeda_core::{Extension, ExtensionHostData, ExtensionModule, RuntimeResult};
use andromeda_native::{
    FromJsValue, JsError, NativeClass, create_closure, define_value_property, native_class,
    native_module,
};
use nova_vm::{
    ecmascript::{
        Agent, AnyTypedArray, ArgumentsList, Array, Behaviour, BuiltinFunctionArgs, DataView,
        EmbedderObject, Function, InternalMethods, JsResult, Object, OrdinaryObject,
        PromiseCapability, PropertyKey, TypedArray, Value, call_function, create_builtin_function,
        uint8_array_from_slice,
    },
    engine::{Bindable, GcScope, Global, Scopable},
    heap::WellKnownSymbols,
};

fn read_prop(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &'static str,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let key = PropertyKey::from_static_str(agent, name, gc.nogc()).unbind();
    obj.internal_get(agent, key, Value::from(obj), gc.reborrow())
        .unbind()
        .unwrap_or(Value::Undefined)
}

fn get_prop(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &'static str,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    let key = PropertyKey::from_static_str(agent, name, gc.nogc()).unbind();
    obj.internal_get(agent, key, Value::from(obj), gc.reborrow())
        .unbind()
        .map_err(|error| JsError::value(error.value().unbind()))
}

fn string_value(
    agent: &mut Agent,
    value: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<String, JsError> {
    value
        .to_string(agent, gc.reborrow())
        .unbind()
        .map(|s| s.to_string_lossy(agent).into_owned())
        .map_err(|error| JsError::value(error.value().unbind()))
}

fn normalize_mime_type(raw: &str) -> String {
    if raw.bytes().all(|b| (0x20..=0x7E).contains(&b)) {
        raw.to_ascii_lowercase()
    } else {
        String::new()
    }
}

fn normalize_line_endings(input: &str) -> String {
    #[cfg(windows)]
    const NATIVE_EOL: &str = "\r\n";
    #[cfg(not(windows))]
    const NATIVE_EOL: &str = "\n";

    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push_str(NATIVE_EOL);
        } else if c == '\n' {
            out.push_str(NATIVE_EOL);
        } else {
            out.push(c);
        }
    }
    out
}

pub fn extract_blob_bytes(agent: &Agent, val: Value<'static>) -> Option<Vec<u8>> {
    let emb = EmbedderObject::try_from(val).ok()?;
    if let Some(b) = emb.data::<Blob>(agent) {
        return Some((*b.data).clone());
    }
    if let Some(f) = emb.data::<File>(agent) {
        return Some((*f.data).clone());
    }
    None
}

pub fn blob_mime_type(agent: &Agent, val: Value<'static>) -> Option<String> {
    let emb = EmbedderObject::try_from(val).ok()?;
    emb.data::<Blob>(agent)
        .map(|b| b.content_type.clone())
        .or_else(|| emb.data::<File>(agent).map(|f| f.content_type.clone()))
}

pub struct BlobSnapshot {
    pub bytes: Vec<u8>,
    pub content_type: String,
    pub name: Option<String>,
    pub last_modified: Option<f64>,
}

pub fn blob_snapshot(agent: &Agent, value: Value<'static>) -> Option<BlobSnapshot> {
    let object = EmbedderObject::try_from(value).ok()?;
    if let Some(file) = object.data::<File>(agent) {
        return Some(BlobSnapshot {
            bytes: (*file.data).clone(),
            content_type: file.content_type.clone(),
            name: Some(file.name.clone()),
            last_modified: Some(file.last_modified),
        });
    }
    object.data::<Blob>(agent).map(|blob| BlobSnapshot {
        bytes: (*blob.data).clone(),
        content_type: blob.content_type.clone(),
        name: None,
        last_modified: None,
    })
}

pub fn restore_blob(
    agent: &mut Agent,
    snapshot: BlobSnapshot,
    gc: &GcScope<'_, '_>,
) -> Value<'static> {
    let data = Arc::new(snapshot.bytes);
    if let Some(name) = snapshot.name {
        Value::from(
            File {
                data,
                content_type: snapshot.content_type,
                name,
                last_modified: snapshot.last_modified.unwrap_or(0.0),
            }
            .into_embedder_object(agent, gc),
        )
    } else {
        Value::from(
            Blob {
                data,
                content_type: snapshot.content_type,
            }
            .into_embedder_object(agent, gc),
        )
    }
}

fn blob_data(agent: &Agent, value: Value<'static>) -> Result<(Arc<Vec<u8>>, String), JsError> {
    if let Ok(object) = EmbedderObject::try_from(value) {
        if let Some(blob) = object.data::<Blob>(agent) {
            return Ok((blob.data.clone(), blob.content_type.clone()));
        }
        if let Some(file) = object.data::<File>(agent) {
            return Ok((file.data.clone(), file.content_type.clone()));
        }
    }
    Err(JsError::type_error("Illegal Blob receiver"))
}

enum BlobPartData {
    Bytes(Vec<u8>),
    Text(String),
    Buffer(usize),
}
struct PreparedParts {
    parts: Vec<BlobPartData>,
}
struct PreparedOptions {
    mime: String,
    native_endings: bool,
    last_modified: Option<f64>,
}

fn buffer_bytes(agent: &Agent, value: Value<'static>) -> Vec<u8> {
    if let Value::ArrayBuffer(buffer) = value {
        return if buffer.is_detached(agent) {
            Vec::new()
        } else {
            buffer.as_slice(agent).to_vec()
        };
    }
    if let Ok(view) = DataView::try_from(value) {
        let buffer = view.viewed_array_buffer(agent);
        if buffer.is_detached(agent) {
            return Vec::new();
        }
        let offset = view.byte_offset(agent);
        let data = buffer.as_slice(agent);
        let length = view
            .byte_length(agent)
            .unwrap_or_else(|| data.len().saturating_sub(offset));
        return data
            .get(offset..offset.saturating_add(length))
            .unwrap_or_default()
            .to_vec();
    }
    if let Ok(view) = TypedArray::try_from(value) {
        let buffer = view.get_viewed_array_buffer(agent);
        if buffer.is_detached(agent) {
            return Vec::new();
        }
        let offset = view.byte_offset(agent);
        let data = buffer.as_slice(agent);
        let size = match view {
            TypedArray::Int8Array(_)
            | TypedArray::Uint8Array(_)
            | TypedArray::Uint8ClampedArray(_) => 1,
            TypedArray::Int16Array(_) | TypedArray::Uint16Array(_) => 2,
            TypedArray::Int32Array(_)
            | TypedArray::Uint32Array(_)
            | TypedArray::Float32Array(_) => 4,
            TypedArray::Float64Array(_)
            | TypedArray::BigInt64Array(_)
            | TypedArray::BigUint64Array(_) => 8,
            #[allow(unreachable_patterns)]
            _ => 2,
        };
        let length = view
            .array_length(agent)
            .map(|length| length * size)
            .unwrap_or_else(|| data.len().saturating_sub(offset));
        return data
            .get(offset..offset.saturating_add(length))
            .unwrap_or_default()
            .to_vec();
    }
    Vec::new()
}

fn prepare_parts(
    agent: &mut Agent,
    value: Value<'static>,
    optional: bool,
    gc: &mut GcScope<'_, '_>,
) -> Result<EmbedderObject<'static>, JsError> {
    let holder = EmbedderObject::new(agent, PreparedParts { parts: Vec::new() }, None, gc.nogc())
        .unbind()
        .scope(agent, gc.nogc());
    if optional && value.is_undefined() {
        return Ok(holder.get(agent));
    }
    let source = Object::try_from(value)
        .map_err(|_| JsError::type_error("Blob parts must be an iterable object"))?
        .scope(agent, gc.nogc());
    let iterator = source
        .get(agent)
        .internal_get(
            agent,
            PropertyKey::Symbol(WellKnownSymbols::Iterator.into()),
            Value::from(source.get(agent)),
            gc.reborrow(),
        )
        .unbind()
        .map_err(|error| JsError::value(error.value().unbind()))?;
    let iterator = Function::try_from(iterator)
        .map_err(|_| JsError::type_error("Blob parts must be iterable"))?;
    let iterator = call_function(
        agent,
        iterator,
        Value::from(source.get(agent)),
        None,
        gc.reborrow(),
    )
    .unbind()
    .map_err(|error| JsError::value(error.value().unbind()))?;
    let iterator = Object::try_from(iterator)
        .map_err(|_| JsError::type_error("Iterator must be an object"))?
        .scope(agent, gc.nogc());
    let next = get_prop(agent, iterator.get(agent), "next", gc)?;
    let next = Function::try_from(next)
        .map_err(|_| JsError::type_error("Iterator next must be callable"))?
        .scope(agent, gc.nogc());
    loop {
        let result = call_function(
            agent,
            next.get(agent),
            Value::from(iterator.get(agent)),
            None,
            gc.reborrow(),
        )
        .unbind()
        .map_err(|error| JsError::value(error.value().unbind()))?;
        let result = Object::try_from(result)
            .map_err(|_| JsError::type_error("Iterator result must be an object"))?
            .scope(agent, gc.nogc());
        let done = get_prop(agent, result.get(agent), "done", gc)?;
        if bool::from_js(agent, done, gc.reborrow()).unwrap() {
            break;
        }
        let value = get_prop(agent, result.get(agent), "value", gc)?;
        let part = (|| {
            if let Some(bytes) = extract_blob_bytes(agent, value) {
                return Ok(BlobPartData::Bytes(bytes));
            }
            if matches!(value, Value::ArrayBuffer(_))
                || TypedArray::try_from(value).is_ok()
                || DataView::try_from(value).is_ok()
            {
                let slot = holder
                    .get(agent)
                    .data::<PreparedParts>(agent)
                    .unwrap()
                    .parts
                    .len();
                holder.get(agent).set_internal_value(agent, slot, value);
                return Ok(BlobPartData::Buffer(slot));
            }
            if matches!(
                value,
                Value::SharedArrayBuffer(_) | Value::SharedDataView(_)
            ) || AnyTypedArray::try_from(value).is_ok()
            {
                return Err(JsError::type_error(
                    "Shared buffers are not valid Blob parts",
                ));
            }
            Ok(BlobPartData::Text(string_value(agent, value, gc)?))
        })();
        match part {
            Ok(part) => holder
                .get(agent)
                .data_mut::<PreparedParts>(agent)
                .unwrap()
                .parts
                .push(part),
            Err(error) => {
                if let Ok(value) = get_prop(agent, iterator.get(agent), "return", gc)
                    && let Ok(close) = Function::try_from(value)
                {
                    let _ = call_function(
                        agent,
                        close,
                        Value::from(iterator.get(agent)),
                        None,
                        gc.reborrow(),
                    );
                }
                return Err(error);
            }
        }
    }
    Ok(holder.get(agent))
}
fn finish_parts(agent: &Agent, holder: EmbedderObject<'static>, native_endings: bool) -> Vec<u8> {
    let mut bytes = Vec::new();
    for part in &holder.data::<PreparedParts>(agent).unwrap().parts {
        match part {
            BlobPartData::Bytes(data) => bytes.extend_from_slice(data),
            BlobPartData::Text(text) => bytes.extend_from_slice(
                if native_endings {
                    normalize_line_endings(text)
                } else {
                    text.clone()
                }
                .as_bytes(),
            ),
            BlobPartData::Buffer(slot) => {
                bytes.extend(buffer_bytes(agent, holder.get_internal_value(agent, *slot)))
            }
        }
    }
    bytes
}
fn prepare_blob_arguments(
    agent: &mut Agent,
    mut args: ArgumentsList,
    gc: &mut GcScope<'_, '_>,
) -> Result<Vec<Value<'static>>, JsError> {
    args.with_scoped(
        agent,
        |agent, args, mut gc| {
            let value = args.get(agent, 0, gc.nogc()).unbind();
            let parts = prepare_parts(agent, value, true, &mut gc)?.scope(agent, gc.nogc());
            let options = args.get(agent, 1, gc.nogc()).unbind();
            let (mime, native_endings, last_modified) =
                parse_blob_options(agent, Some(options), false, &mut gc)?;
            let options = EmbedderObject::new(
                agent,
                PreparedOptions {
                    mime,
                    native_endings,
                    last_modified,
                },
                None,
                gc.nogc(),
            )
            .unbind();
            Ok(vec![Value::from(parts.get(agent)), Value::from(options)])
        },
        gc.reborrow(),
    )
}
fn prepare_file_arguments(
    agent: &mut Agent,
    mut args: ArgumentsList,
    gc: &mut GcScope<'_, '_>,
) -> Result<Vec<Value<'static>>, JsError> {
    args.with_scoped(
        agent,
        |agent, args, mut gc| {
            let value = args.get(agent, 0, gc.nogc()).unbind();
            let parts = prepare_parts(agent, value, false, &mut gc)?.scope(agent, gc.nogc());
            let name = args.get(agent, 1, gc.nogc()).unbind();
            let name = string_value(agent, name, &mut gc)?;
            let options = args.get(agent, 2, gc.nogc()).unbind();
            let (mime, native_endings, last_modified) =
                parse_blob_options(agent, Some(options), true, &mut gc)?;
            let options = EmbedderObject::new(
                agent,
                PreparedOptions {
                    mime,
                    native_endings,
                    last_modified,
                },
                None,
                gc.nogc(),
            )
            .unbind();
            let name = Value::from_string(agent, name, gc.nogc()).unbind();
            Ok(vec![
                Value::from(parts.get(agent)),
                name,
                Value::from(options),
            ])
        },
        gc.reborrow(),
    )
}

fn parse_blob_options(
    agent: &mut Agent,
    options: Option<Value<'static>>,
    file_options: bool,
    gc: &mut GcScope<'_, '_>,
) -> Result<(String, bool, Option<f64>), JsError> {
    let mut mime = String::new();
    let mut native_endings = false;
    let mut last_modified = None;

    if let Some(val) = options
        && !val.is_undefined()
        && !val.is_null()
    {
        let obj = Object::try_from(val)
            .map_err(|_| JsError::type_error("Blob options must be a dictionary"))?;
        let scoped = obj.scope(agent, gc.nogc());
        let endings = get_prop(agent, scoped.get(agent), "endings", gc)?;
        if !endings.is_undefined() {
            let s = string_value(agent, endings, gc)?;
            match s.as_str() {
                "transparent" => native_endings = false,
                "native" => native_endings = true,
                other => {
                    return Err(JsError::type_error(format!(
                        "Invalid endings value '{other}'"
                    )));
                }
            }
        }
        let lm = if file_options {
            get_prop(agent, scoped.get(agent), "lastModified", gc)?
        } else {
            Value::Undefined
        };
        if !lm.is_undefined() {
            let n = lm
                .to_number(agent, gc.reborrow())
                .unbind()
                .map_err(|error| JsError::value(error.value().unbind()))?
                .into_f64(agent);
            let unsigned = if n.is_finite() {
                n.trunc().rem_euclid(18446744073709551616.0)
            } else {
                0.0
            };
            last_modified = Some(if unsigned >= 9223372036854775808.0 {
                unsigned - 18446744073709551616.0
            } else {
                unsigned
            });
        }
        let ty = get_prop(agent, scoped.get(agent), "type", gc)?;
        if !ty.is_undefined() {
            mime = normalize_mime_type(&string_value(agent, ty, gc)?);
        }
    }
    Ok((mime, native_endings, last_modified))
}

fn slice_bytes(data: &[u8], start: Option<f64>, end: Option<f64>) -> Vec<u8> {
    let size = data.len() as i64;
    let convert = |v: f64| {
        if v.is_nan() {
            0
        } else {
            v.clamp(i64::MIN as f64, i64::MAX as f64).round_ties_even() as i64
        }
    };
    let s = start.map(convert).unwrap_or(0);
    let e = end.map(convert).unwrap_or(size);
    let rel_start = if s < 0 {
        (size + s).max(0)
    } else {
        s.min(size)
    } as usize;
    let rel_end = if e < 0 {
        (size + e).max(0)
    } else {
        e.min(size)
    } as usize;
    if rel_end <= rel_start {
        Vec::new()
    } else {
        data[rel_start..rel_end].to_vec()
    }
}

fn resolved_promise(
    agent: &mut Agent,
    val: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let cap = PromiseCapability::new(agent, gc.nogc()).unbind();
    let promise = cap.promise();
    cap.resolve(agent, val, gc.reborrow());
    Value::Promise(promise)
}

fn build_array_buffer_promise(
    agent: &mut Agent,
    data: &[u8],
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let arr = uint8_array_from_slice(agent, data, gc.nogc()).unbind().ok();
    let val = if let Some(u8a) = arr {
        let ta = TypedArray::from(u8a);
        Value::from(ta.get_viewed_array_buffer(agent).unbind())
    } else {
        Value::Undefined
    };
    resolved_promise(agent, val, gc)
}

fn build_bytes_promise(agent: &mut Agent, data: &[u8], gc: &mut GcScope<'_, '_>) -> Value<'static> {
    let val = uint8_array_from_slice(agent, data, gc.nogc())
        .unbind()
        .map(Value::from)
        .unwrap_or(Value::Undefined);
    resolved_promise(agent, val, gc)
}

fn build_text_promise(agent: &mut Agent, data: &[u8], gc: &mut GcScope<'_, '_>) -> Value<'static> {
    let data = data.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(data);
    let text = String::from_utf8_lossy(data).into_owned();
    let val = Value::from_string(agent, text, gc.nogc()).unbind();
    resolved_promise(agent, val, gc)
}

fn blob_stream_start<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(env) = EmbedderObject::try_from(this) else {
        return Ok(Value::Undefined);
    };
    let Some(data) = env.data::<Arc<Vec<u8>>>(agent).cloned() else {
        return Ok(Value::Undefined);
    };
    if let Ok(ctrl_obj) = Object::try_from(args.get(0).unbind()) {
        let ctrl_scoped = ctrl_obj.scope(agent, gc.nogc());
        if !data.is_empty()
            && let Ok(chunk) = uint8_array_from_slice(agent, &data, gc.nogc()).unbind()
        {
            let enq_val = read_prop(agent, ctrl_scoped.get(agent), "enqueue", &mut gc);
            if let Ok(enq_fn) = Function::try_from(enq_val) {
                let mut call_args = [Value::from(chunk)];
                let _ = call_function(
                    agent,
                    enq_fn,
                    Value::from(ctrl_scoped.get(agent)),
                    Some(ArgumentsList::from_mut_slice(&mut call_args)),
                    gc.reborrow(),
                );
            }
        }
        let close_val = read_prop(agent, ctrl_scoped.get(agent), "close", &mut gc);
        if let Ok(close_fn) = Function::try_from(close_val) {
            let _ = call_function(
                agent,
                close_fn,
                Value::from(ctrl_scoped.get(agent)),
                None,
                gc.reborrow(),
            );
        }
    }
    Ok(Value::Undefined)
}

fn build_stream(
    agent: &mut Agent,
    data: Arc<Vec<u8>>,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    let global = agent.current_global_object(gc.nogc()).unbind();
    let rs_val = read_prop(agent, global, "ReadableStream", gc);
    let Ok(rs_ctor) = Function::try_from(rs_val) else {
        return Err(JsError::error("ReadableStream is not available"));
    };
    let rs_scoped = rs_ctor.scope(agent, gc.nogc());
    let src = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
    let src_scoped = src.scope(agent, gc.nogc());
    let byte_type = Value::from_static_str(agent, "bytes", gc.nogc()).unbind();
    define_value_property(agent, src_scoped.get(agent), "type", byte_type, true, gc)
        .map_err(|_| JsError::error("Failed to configure readable byte stream"))?;
    let start_fn = create_closure(agent, "start", 1, blob_stream_start, data, gc)
        .map_err(|_| JsError::error("Failed to create stream start closure"))?;
    let _ = define_value_property(agent, src_scoped.get(agent), "start", start_fn, true, gc);
    let mut ctor_args = [Value::from(src_scoped.get(agent)).unbind()];
    let ctor = rs_scoped.get(agent);
    let stream = ctor
        .internal_construct(
            agent,
            ArgumentsList::from_mut_slice(&mut ctor_args),
            ctor,
            gc.reborrow(),
        )
        .unbind()
        .map_err(|_| JsError::error("Failed to construct ReadableStream"))?;
    Ok(Value::from(stream))
}

#[derive(Clone)]
enum FormDataEntry {
    Text(String),
    File(usize),
}

impl FormDataEntry {
    fn to_js(
        &self,
        agent: &mut Agent,
        owner: EmbedderObject<'static>,
        gc: &mut GcScope<'_, '_>,
    ) -> Value<'static> {
        match self {
            FormDataEntry::Text(s) => Value::from_string(agent, s.clone(), gc.nogc()).unbind(),
            FormDataEntry::File(index) => owner.get_internal_value(agent, *index),
        }
    }
}

#[derive(Clone, Copy)]
enum IterKind {
    Entries,
    Keys,
    Values,
}

struct FormDataIterPrototype(Global<Object<'static>>);

struct FormDataIterState {
    kind: IterKind,
    index: usize,
    done: bool,
}

fn form_data_iter_next<'gc>(
    agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(env) = EmbedderObject::try_from(this) else {
        return Err(agent.throw_exception_with_static_message(
            nova_vm::ecmascript::ExceptionType::TypeError,
            "Illegal FormData iterator receiver",
            gc.into_nogc(),
        ));
    };
    let env = env.unbind();
    if !env.has_data::<FormDataIterState>(agent) {
        return Err(agent.throw_exception_with_static_message(
            nova_vm::ecmascript::ExceptionType::TypeError,
            "Illegal FormData iterator receiver",
            gc.into_nogc(),
        ));
    }
    let owner = env.get_internal_value(agent, 0).scope(agent, gc.nogc());
    let (kind, next_item) = {
        let Some(state) = env.data::<FormDataIterState>(agent) else {
            return Ok(Value::Undefined);
        };
        let found = if state.done {
            None
        } else {
            EmbedderObject::try_from(owner.get(agent))
                .ok()
                .and_then(|owner| owner.data::<FormData>(agent))
                .and_then(|fd| fd.entries.lock().unwrap().get(state.index).cloned())
        };
        (state.kind, found)
    };
    if let Some(state) = env.data_mut::<FormDataIterState>(agent) {
        if next_item.is_some() {
            state.index += 1;
        } else {
            state.done = true;
        }
    }
    if next_item.is_none() {
        env.set_internal_value(agent, 0, Value::Undefined);
    }
    let res = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
    let scoped = res.scope(agent, gc.nogc());
    match next_item {
        Some((k, v)) => {
            let val = match kind {
                IterKind::Keys => Value::from_string(agent, k, gc.nogc()).unbind(),
                IterKind::Values => v.to_js(
                    agent,
                    EmbedderObject::try_from(owner.get(agent)).unwrap(),
                    &mut gc,
                ),
                IterKind::Entries => {
                    let kv = Value::from_string(agent, k, gc.nogc()).unbind();
                    let vv = v.to_js(
                        agent,
                        EmbedderObject::try_from(owner.get(agent)).unwrap(),
                        &mut gc,
                    );
                    Value::from(Array::from_slice(agent, &[kv, vv], gc.nogc()).unbind())
                }
            };
            let _ = define_value_property(agent, scoped.get(agent), "value", val, true, &mut gc);
            let _ = define_value_property(
                agent,
                scoped.get(agent),
                "done",
                Value::Boolean(false),
                true,
                &mut gc,
            );
        }
        None => {
            let _ = define_value_property(
                agent,
                scoped.get(agent),
                "value",
                Value::Undefined,
                true,
                &mut gc,
            );
            let _ = define_value_property(
                agent,
                scoped.get(agent),
                "done",
                Value::Boolean(true),
                true,
                &mut gc,
            );
        }
    }
    Ok(Value::from(scoped.get(agent)).bind(gc.into_nogc()))
}

fn make_form_data_iter(
    agent: &mut Agent,
    owner: Value<'static>,
    kind: IterKind,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    let prototype = {
        let host = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        host.storage
            .borrow()
            .get::<FormDataIterPrototype>()
            .unwrap()
            .0
            .get(agent, gc.nogc())
    };
    let state = FormDataIterState {
        kind,
        index: 0,
        done: false,
    };
    let iter = EmbedderObject::new(agent, state, Some(prototype), gc.nogc()).unbind();
    iter.set_internal_value(agent, 0, owner);
    Ok(Value::from(iter))
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

fn coerce_form_data_entry(
    agent: &mut Agent,
    owner: EmbedderObject<'static>,
    value: Value<'static>,
    filename: Option<String>,
    gc: &mut GcScope<'_, '_>,
) -> Result<FormDataEntry, JsError> {
    let owner = owner.scope(agent, gc.nogc());
    let mut file_value = None;
    if let Ok(emb) = EmbedderObject::try_from(value) {
        if let Some(f) = emb.data::<File>(agent) {
            let mut file = f.clone();
            if let Some(new_name) = filename.as_ref() {
                file.name = new_name.clone();
            }
            file_value = Some(if filename.is_none() {
                value
            } else {
                Value::from(file.into_embedder_object(agent, gc))
            });
        }
        if let Some(b) = emb.data::<Blob>(agent) {
            file_value = Some(Value::from(
                File {
                    data: b.data.clone(),
                    content_type: b.content_type.clone(),
                    name: filename.clone().unwrap_or_else(|| "blob".to_string()),
                    last_modified: now_ms(),
                }
                .into_embedder_object(agent, gc),
            ));
        }
    }
    if let Some(file) = file_value {
        let mut index = 0;
        while !owner
            .get(agent)
            .get_internal_value(agent, index)
            .is_undefined()
        {
            index += 1;
        }
        owner.get(agent).set_internal_value(agent, index, file);
        return Ok(FormDataEntry::File(index));
    }
    if filename.is_some() {
        return Err(JsError::type_error(
            "FormData filename parameter is only valid when value is a Blob or File",
        ));
    }
    Ok(FormDataEntry::Text(string_value(agent, value, gc)?))
}

pub use file_module::{Blob, File, FormData};

#[native_module("andromeda:file")]
#[js(
    ts_decl = "export type BlobPart = BufferSource | string | Blob;\n\nexport interface BlobPropertyBag {\n  type?: string;\n  endings?: \"transparent\" | \"native\";\n}\n\nexport interface FilePropertyBag extends BlobPropertyBag {\n  lastModified?: number;\n}\n\nexport type FormDataEntryValue = File | string;\nexport interface File extends Blob {}"
)]
pub mod file_module {
    use super::*;

    /// Immutable raw binary data container following the W3C File API `Blob` interface.
    #[derive(Clone)]
    pub struct Blob {
        pub(super) data: Arc<Vec<u8>>,
        pub(super) content_type: String,
    }

    #[native_class]
    #[js(webidl)]
    impl Blob {
        /// Creates a new `Blob` from an optional array of parts and property bag.
        #[constructor]
        #[js(preconvert = "prepare_blob_arguments")]
        pub fn new(
            agent: &mut Agent,
            _gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "Iterable<BlobPart>")] blob_parts: Option<Value<'static>>,
            #[js(ts_type = "BlobPropertyBag")] options: Option<Value<'static>>,
        ) -> Result<Self, JsError> {
            let parts = EmbedderObject::try_from(blob_parts.unwrap()).unwrap();
            let options = EmbedderObject::try_from(options.unwrap()).unwrap();
            let options = options.data::<PreparedOptions>(agent).unwrap();
            let data = finish_parts(agent, parts, options.native_endings);
            let content_type = options.mime.clone();
            Ok(Self {
                data: Arc::new(data),
                content_type,
            })
        }

        #[getter]
        #[js(instance)]
        pub fn size(agent: &mut Agent, this: Value<'static>) -> Result<f64, JsError> {
            Ok(blob_data(agent, this)?.0.len() as f64)
        }

        #[getter]
        #[js(name = "type", instance)]
        pub fn mime_type(agent: &mut Agent, this: Value<'static>) -> Result<String, JsError> {
            Ok(blob_data(agent, this)?.1)
        }

        #[js(instance, ts_return = "Blob")]
        pub fn slice(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
            args: ArgumentsList,
            #[js(ts_type = "number")] _start: Option<Value<'static>>,
            #[js(ts_type = "number")] _end: Option<Value<'static>>,
            #[js(ts_type = "string")] _content_type: Option<Value<'static>>,
        ) -> Result<Value<'static>, JsError> {
            let data = blob_data(agent, this)?.0;
            let first = args.get(0).scope(agent, gc.nogc());
            let second = args.get(1).scope(agent, gc.nogc());
            let third = args.get(2).scope(agent, gc.nogc());
            fn number(
                agent: &mut Agent,
                gc: &mut GcScope<'_, '_>,
                value: Value<'static>,
            ) -> Result<Option<f64>, JsError> {
                if value.is_undefined() {
                    return Ok(None);
                }
                value
                    .to_number(agent, gc.reborrow())
                    .unbind()
                    .map(|value| Some(value.into_f64(agent)))
                    .map_err(|error| JsError::value(error.value().unbind()))
            }
            let value = first.get(agent);
            let start = number(agent, gc, value)?;
            let value = second.get(agent);
            let end = number(agent, gc, value)?;
            let content_type = if third.get(agent).is_undefined() {
                None
            } else {
                Some(string_value(agent, third.get(agent), gc)?)
            };
            Ok(Value::from(
                Blob {
                    data: Arc::new(slice_bytes(&data, start, end)),
                    content_type: content_type
                        .map(|t| normalize_mime_type(&t))
                        .unwrap_or_default(),
                }
                .into_embedder_object(agent, gc),
            ))
        }

        #[js(instance, ts_return = "ReadableStream<Uint8Array>")]
        pub fn stream(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            build_stream(agent, blob_data(agent, this)?.0, gc)
        }

        #[js(instance, name = "textStream", ts_return = "ReadableStream<string>")]
        pub fn text_stream(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let data = blob_data(agent, this)?.0;
            let stream = build_stream(agent, data, gc)?.scope(agent, gc.nogc());
            let global = agent.current_global_object(gc.nogc()).unbind();
            let constructor = get_prop(agent, global, "TextDecoderStream", gc)?;
            let constructor = Function::try_from(constructor)
                .map_err(|_| JsError::type_error("TextDecoderStream is unavailable"))?;
            let decoder = constructor
                .internal_construct(
                    agent,
                    ArgumentsList::from_mut_slice(&mut []),
                    constructor,
                    gc.reborrow(),
                )
                .unbind()
                .map_err(|error| JsError::value(error.value().unbind()))?
                .scope(agent, gc.nogc());
            let object = Object::try_from(stream.get(agent)).unwrap();
            let pipe = get_prop(agent, object, "pipeThrough", gc)?;
            let pipe = Function::try_from(pipe)
                .map_err(|_| JsError::type_error("ReadableStream pipeThrough is unavailable"))?;
            let mut args = [Value::from(decoder.get(agent))];
            call_function(
                agent,
                pipe,
                stream.get(agent),
                Some(ArgumentsList::from_mut_slice(&mut args)),
                gc.reborrow(),
            )
            .unbind()
            .map_err(|error| JsError::value(error.value().unbind()))
        }

        #[js(
            instance,
            promise,
            name = "arrayBuffer",
            ts_return = "Promise<ArrayBuffer>"
        )]
        pub fn array_buffer(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let data = blob_data(agent, this)?.0;
            Ok(build_array_buffer_promise(agent, &data, gc))
        }

        #[js(instance, promise, ts_return = "Promise<Uint8Array>")]
        pub fn bytes(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let data = blob_data(agent, this)?.0;
            Ok(build_bytes_promise(agent, &data, gc))
        }

        #[js(instance, promise, ts_return = "Promise<string>")]
        pub fn text(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let data = blob_data(agent, this)?.0;
            Ok(build_text_promise(agent, &data, gc))
        }

        #[js(instance, name = "_bytes", ts_return = "Uint8Array")]
        pub fn internal_bytes(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let data = blob_data(agent, this)?.0;
            uint8_array_from_slice(agent, &data, gc.nogc())
                .unbind()
                .map(Value::from)
                .map_err(|error| JsError::value(error.value().unbind()))
        }
    }

    /// Named file-like `Blob` following the W3C File API `File` interface.
    #[derive(Clone)]
    pub struct File {
        pub(super) data: Arc<Vec<u8>>,
        pub(super) content_type: String,
        pub(super) name: String,
        pub(super) last_modified: f64,
    }

    #[native_class]
    #[js(webidl)]
    impl File {
        /// Creates a new `File` from parts, a file name, and optional metadata.
        #[constructor]
        #[js(preconvert = "prepare_file_arguments")]
        pub fn new(
            agent: &mut Agent,
            _gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "Iterable<BlobPart>")] file_bits: Value<'static>,
            file_name: String,
            #[js(ts_type = "FilePropertyBag")] options: Option<Value<'static>>,
        ) -> Result<Self, JsError> {
            let parts = EmbedderObject::try_from(file_bits).unwrap();
            let options = EmbedderObject::try_from(options.unwrap()).unwrap();
            let options = options.data::<PreparedOptions>(agent).unwrap();
            let data = finish_parts(agent, parts, options.native_endings);
            let content_type = options.mime.clone();
            let lm = options.last_modified;
            Ok(Self {
                data: Arc::new(data),
                content_type,
                name: file_name,
                last_modified: lm.unwrap_or_else(now_ms),
            })
        }

        /// Name of the file.
        #[getter]
        pub fn name(&self) -> String {
            self.name.clone()
        }

        /// Last modified timestamp in milliseconds since the Unix epoch.
        #[getter]
        #[js(name = "lastModified")]
        pub fn last_modified(&self) -> f64 {
            self.last_modified
        }

        /// Relative path when selected from a directory input.
        #[getter]
        #[js(name = "webkitRelativePath")]
        pub fn webkit_relative_path(&self) -> String {
            String::new()
        }
    }

    /// Ordered key-value list of form fields and files following the WHATWG `FormData` spec.
    #[derive(Clone)]
    pub struct FormData {
        pub(super) entries: Arc<Mutex<Vec<(String, FormDataEntry)>>>,
    }

    #[native_class]
    #[js(webidl)]
    #[js(ts_decl = "[Symbol.iterator](): IterableIterator<[string, FormDataEntryValue]>;")]
    impl FormData {
        /// Creates an empty `FormData` instance.
        #[constructor]
        pub fn new(
            #[js(ts_type = "unknown")] form: Option<Value<'static>>,
        ) -> Result<Self, JsError> {
            if let Some(f) = form
                && !f.is_undefined()
            {
                return Err(JsError::type_error(
                    "FormData constructor form parameter is not supported in non-DOM environments",
                ));
            }
            Ok(Self {
                entries: Arc::new(Mutex::new(Vec::new())),
            })
        }

        /// Appends a new entry onto the end of the `FormData` list.
        #[allow(clippy::too_many_arguments)]
        pub fn append(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
            name: String,
            #[js(ts_type = "FormDataEntryValue | Blob")] value: Value<'static>,
            args: ArgumentsList,
            #[js(ts_type = "string")] _filename: Option<Value<'static>>,
        ) -> Result<(), JsError> {
            let value = value.scope(agent, gc.nogc());
            if args.len() >= 3 && blob_data(agent, value.get(agent)).is_err() {
                return Err(JsError::type_error(
                    "FormData filename requires a Blob value",
                ));
            }
            let filename = if args.get(2).is_undefined() {
                None
            } else {
                Some(string_value(agent, args.get(2).unbind(), gc)?)
            };
            let owner = EmbedderObject::try_from(this)
                .map_err(|_| JsError::type_error("Illegal FormData receiver"))?;
            let entry = coerce_form_data_entry(agent, owner, value.get(agent), filename, gc)?;
            self.entries.lock().unwrap().push((name, entry));
            Ok(())
        }

        /// Deletes all entries matching `name`.
        pub fn delete(self, agent: &mut Agent, this: Value<'static>, name: String) {
            let owner = EmbedderObject::try_from(this).unwrap();
            self.entries.lock().unwrap().retain(|(k, value)| {
                if k != &name {
                    return true;
                }
                if let FormDataEntry::File(slot) = value {
                    owner.set_internal_value(agent, *slot, Value::Undefined);
                }
                false
            });
        }

        /// Returns the first value matching `name`, or null.
        #[js(ts_return = "FormDataEntryValue | null")]
        pub fn get(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
            name: String,
        ) -> Value<'static> {
            let found = self
                .entries
                .lock()
                .unwrap()
                .iter()
                .find(|(k, _)| k == &name)
                .map(|(_, v)| v.clone());
            match found {
                Some(entry) => entry.to_js(agent, EmbedderObject::try_from(this).unwrap(), gc),
                None => Value::Null,
            }
        }

        /// Returns all values matching `name` in insertion order.
        #[js(name = "getAll", ts_return = "FormDataEntryValue[]")]
        pub fn get_all(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
            name: String,
        ) -> Value<'static> {
            let matches: Vec<FormDataEntry> = self
                .entries
                .lock()
                .unwrap()
                .iter()
                .filter(|(k, _)| k == &name)
                .map(|(_, v)| v.clone())
                .collect();
            let mut vals = Vec::with_capacity(matches.len());
            for entry in &matches {
                vals.push(entry.to_js(agent, EmbedderObject::try_from(this).unwrap(), gc));
            }
            Value::from(Array::from_slice(agent, &vals, gc.nogc()).unbind())
        }

        /// Returns true if at least one entry matches `name`.
        pub fn has(self, name: String) -> bool {
            self.entries.lock().unwrap().iter().any(|(k, _)| k == &name)
        }

        /// Replaces the first entry matching `name` in place and removes later duplicates, or appends.
        #[allow(clippy::too_many_arguments)]
        pub fn set(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
            name: String,
            #[js(ts_type = "FormDataEntryValue | Blob")] value: Value<'static>,
            args: ArgumentsList,
            #[js(ts_type = "string")] _filename: Option<Value<'static>>,
        ) -> Result<(), JsError> {
            let value = value.scope(agent, gc.nogc());
            if args.len() >= 3 && blob_data(agent, value.get(agent)).is_err() {
                return Err(JsError::type_error(
                    "FormData filename requires a Blob value",
                ));
            }
            let filename = if args.get(2).is_undefined() {
                None
            } else {
                Some(string_value(agent, args.get(2).unbind(), gc)?)
            };
            let owner = EmbedderObject::try_from(this)
                .map_err(|_| JsError::type_error("Illegal FormData receiver"))?
                .scope(agent, gc.nogc());
            let entry =
                coerce_form_data_entry(agent, owner.get(agent), value.get(agent), filename, gc)?;
            let mut list = self.entries.lock().unwrap();
            if let Some(first_idx) = list.iter().position(|(k, _)| k == &name) {
                if let FormDataEntry::File(slot) = list[first_idx].1 {
                    owner
                        .get(agent)
                        .set_internal_value(agent, slot, Value::Undefined);
                }
                list[first_idx].1 = entry;
                let mut i = first_idx + 1;
                while i < list.len() {
                    if list[i].0 == name {
                        if let FormDataEntry::File(slot) = list[i].1 {
                            owner
                                .get(agent)
                                .set_internal_value(agent, slot, Value::Undefined);
                        }
                        list.remove(i);
                    } else {
                        i += 1;
                    }
                }
            } else {
                list.push((name, entry));
            }
            Ok(())
        }

        /// Returns an iterator over `[name, value]` pairs in insertion order.
        #[js(ts_return = "IterableIterator<[string, FormDataEntryValue]>")]
        pub fn entries(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            make_form_data_iter(agent, this, IterKind::Entries, gc)
        }

        /// Returns an iterator over entry names in insertion order.
        #[js(ts_return = "IterableIterator<string>")]
        pub fn keys(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            make_form_data_iter(agent, this, IterKind::Keys, gc)
        }

        /// Returns an iterator over entry values in insertion order.
        #[js(ts_return = "IterableIterator<FormDataEntryValue>")]
        pub fn values(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            make_form_data_iter(agent, this, IterKind::Values, gc)
        }

        /// Calls `callback(value, key, this)` for each entry in insertion order.
        #[js(name = "forEach")]
        pub fn for_each(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
            #[js(ts_type = "(value: FormDataEntryValue, key: string, parent: FormData) => void")]
            callback: Value<'static>,
            this_arg: Option<Value<'static>>,
        ) -> Result<(), JsError> {
            let Ok(cb) = Function::try_from(callback) else {
                return Err(JsError::type_error("forEach callback must be a function"));
            };
            let cb_scoped = cb.scope(agent, gc.nogc());
            let receiver = this_arg.unwrap_or(Value::Undefined).scope(agent, gc.nogc());
            let owner = EmbedderObject::try_from(this)
                .unwrap()
                .scope(agent, gc.nogc());
            let mut index = 0;
            loop {
                let item = self.entries.lock().unwrap().get(index).cloned();
                let Some((k, v)) = item else {
                    break;
                };
                index += 1;
                let vv = v.to_js(agent, owner.get(agent), gc);
                let kv = Value::from_string(agent, k, gc.nogc()).unbind();
                let mut call_args = [vv, kv, Value::from(owner.get(agent))];
                call_function(
                    agent,
                    cb_scoped.get(agent),
                    receiver.get(agent),
                    Some(ArgumentsList::from_mut_slice(&mut call_args)),
                    gc.reborrow(),
                )
                .unbind()
                .map_err(|e| JsError::value(e.value().unbind()))?;
            }
            Ok(())
        }
    }
}

fn init_file_module(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<Vec<(&'static str, Value<'static>)>> {
    let exports = file_module::init_native_module(agent, gc)?;

    // Set File.prototype's [[Prototype]] to Blob.prototype so `file instanceof Blob` is true.
    if let (Some(blob_proto), Some(file_proto)) =
        (Blob::prototype(agent, gc), File::prototype(agent, gc))
    {
        let _ = file_proto.internal_set_prototype_of(agent, Some(blob_proto), gc.reborrow());
    }
    if let (Some((_, blob)), Some((_, file))) = (
        exports.iter().find(|(name, _)| *name == "Blob"),
        exports.iter().find(|(name, _)| *name == "File"),
    ) && let (Ok(blob), Ok(file)) = (Object::try_from(*blob), Object::try_from(*file))
    {
        file.internal_set_prototype_of(agent, Some(blob), gc.reborrow())
            .unbind()
            .map_err(|_| {
                andromeda_core::RuntimeError::extension_error(
                    "File",
                    "Failed to set File constructor prototype",
                )
            })?;
    }

    // Set Symbol.toStringTag on Blob, File, and FormData prototypes.
    for (proto_opt, tag) in [
        (Blob::prototype(agent, gc), "Blob"),
        (File::prototype(agent, gc), "File"),
        (FormData::prototype(agent, gc), "FormData"),
    ] {
        if let Some(proto) = proto_opt {
            let key = PropertyKey::Symbol(WellKnownSymbols::ToStringTag.into());
            let tag_val = Value::from_static_str(agent, tag, gc.nogc()).unbind();
            let _ = proto.internal_define_own_property(
                agent,
                key,
                nova_vm::ecmascript::PropertyDescriptor {
                    value: Some(tag_val),
                    writable: Some(false),
                    enumerable: Some(false),
                    configurable: Some(true),
                    ..Default::default()
                },
                gc.reborrow(),
            );
        }
    }

    let base = agent.iterator_prototype(gc.nogc()).unbind();
    let iterator_proto =
        Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind())
            .scope(agent, gc.nogc());
    iterator_proto
        .get(agent)
        .internal_set_prototype_of(agent, Some(base), gc.reborrow())
        .unbind()
        .map_err(|_| {
            andromeda_core::RuntimeError::extension_error(
                "FormData",
                "Failed to set iterator prototype",
            )
        })?;
    let next = create_builtin_function(
        agent,
        Behaviour::Regular(form_data_iter_next),
        BuiltinFunctionArgs::new(0, "next"),
        gc.nogc(),
    )
    .unbind();
    define_value_property(
        agent,
        iterator_proto.get(agent),
        "next",
        Value::from(next),
        true,
        gc,
    )?;
    let tag = Value::from_static_str(agent, "FormData Iterator", gc.nogc()).unbind();
    iterator_proto
        .get(agent)
        .internal_define_own_property(
            agent,
            PropertyKey::Symbol(WellKnownSymbols::ToStringTag.into()),
            nova_vm::ecmascript::PropertyDescriptor {
                value: Some(tag),
                writable: Some(false),
                enumerable: Some(false),
                configurable: Some(true),
                ..Default::default()
            },
            gc.reborrow(),
        )
        .unbind()
        .map_err(|_| {
            andromeda_core::RuntimeError::extension_error(
                "FormData",
                "Failed to define iterator tag",
            )
        })?;
    let root = Global::new(agent, iterator_proto.get(agent));
    agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap()
        .storage
        .borrow_mut()
        .insert(FormDataIterPrototype(root));
    if let Some(fd_proto) = FormData::prototype(agent, gc) {
        let entries = get_prop(agent, fd_proto, "entries", gc).map_err(|_| {
            andromeda_core::RuntimeError::extension_error(
                "FormData",
                "Failed to find entries method",
            )
        })?;
        fd_proto
            .internal_define_own_property(
                agent,
                PropertyKey::Symbol(WellKnownSymbols::Iterator.into()),
                nova_vm::ecmascript::PropertyDescriptor {
                    value: Some(entries),
                    writable: Some(true),
                    enumerable: Some(false),
                    configurable: Some(true),
                    ..Default::default()
                },
                gc.reborrow(),
            )
            .unbind()
            .map_err(|_| {
                andromeda_core::RuntimeError::extension_error(
                    "FormData",
                    "Failed to define iterator method",
                )
            })?;
    }

    let global = agent.current_global_object(gc.nogc()).unbind();
    let global_scoped = global.scope(agent, gc.nogc());
    for &(name, val) in &exports {
        define_value_property(agent, global_scoped.get(agent), name, val, false, gc)?;
    }

    Ok(exports)
}

#[derive(Default)]
pub struct FileExt;

impl FileExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        Extension {
            id: "andromeda:file",
            dependencies: &[],
            ops: vec![],
            storage: None,
            files: vec![],
            modules: const { &[ExtensionModule::native("andromeda:file", init_file_module)] },
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    #[test]
    fn syncs_generated_dts() {
        let dts_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/module.d.ts");
        let generated = crate::file_module::DTS;
        if std::fs::read_to_string(&dts_path).ok().as_deref() != Some(generated) {
            std::fs::write(&dts_path, generated).expect("write module.d.ts");
        }
        assert!(generated.contains("declare module \"andromeda:file\""));
        assert!(generated.contains("export class Blob"));
        assert!(generated.contains("export class File"));
        assert!(generated.contains("export class FormData"));
    }
}
