// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unified native filesystem extension behind Andromeda's sync and async fs APIs.

use std::{
    collections::VecDeque,
    fs::{self, File, FileTimes, Metadata, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use andromeda_core::{Extension, ExtensionHostData, ExtensionModule, RuntimeResult};
use andromeda_ext_io::{get_or_init_io_errors, io_error_js, io_error_message, io_error_value};
use andromeda_native::{
    FromJsValue, JsError, JsSignedBigInt, NativeClass, create_closure, define_symbol_method,
    define_value_property, native_class, native_fn, native_module,
};
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, Array, EmbedderObject, Function, InternalMethods, JsResult, Number,
        Object, OrdinaryObject, Promise, PromiseCapability, PropertyKey, TypedArray, Value,
        call_function, uint8_array_copy_to_vec, uint8_array_from_slice,
    },
    engine::{Bindable, GcScope, Global, Scopable},
    heap::WellKnownSymbols,
};

struct DirEntryData {
    name: String,
    is_file: bool,
    is_directory: bool,
    is_symlink: bool,
}

#[derive(Default)]
struct OpenOpts {
    read: bool,
    write: bool,
    append: bool,
    truncate: bool,
    create: bool,
    create_new: bool,
    #[cfg_attr(not(unix), allow(dead_code))]
    mode: Option<u32>,
}

fn spawn_fs_promise<T, F, C>(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
    work: F,
    convert: C,
) -> Value<'static>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
    C: FnOnce(&mut Agent, T, &mut GcScope<'_, '_>) -> Result<Value<'static>, String>
        + Send
        + 'static,
{
    let capability = PromiseCapability::new(agent, gc.nogc()).unbind();
    let promise = capability.promise();
    let promise_root = Global::new(agent, Value::from(promise));
    let host_data = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap();
    let proxy = host_data.event_loop_proxy();
    host_data.spawn_macro_task(async move {
        let result = tokio::task::spawn_blocking(work)
            .await
            .unwrap_or_else(|e| Err(format!("Error: filesystem task failed: {e}")));
        let _ = proxy.post(move |ctx| {
            ctx.agent.run_in_realm(ctx.realm_root, |agent, mut gc| {
                let promise_val = promise_root.take(agent);
                let Ok(promise) = Promise::try_from(promise_val) else {
                    return;
                };
                let cap = PromiseCapability::from_promise(promise, false);
                match result {
                    Ok(value) => match convert(agent, value, &mut gc) {
                        Ok(js_val) => {
                            cap.resolve(agent, js_val, gc);
                        }
                        Err(msg) => {
                            let err = io_error_value(agent, &msg, &mut gc);
                            cap.reject(agent, err, gc.nogc());
                        }
                    },
                    Err(msg) => {
                        let err = io_error_value(agent, &msg, &mut gc);
                        cap.reject(agent, err, gc.nogc());
                    }
                }
            });
        });
    });
    Value::Promise(promise)
}

fn make_date_or_null(
    agent: &mut Agent,
    time: std::io::Result<SystemTime>,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let Some(ms) = time
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| (d.as_secs_f64() * 1000.0).floor())
    else {
        return Value::Null;
    };
    make_date_from_ms(agent, ms, gc)
}

fn make_date_from_ms(agent: &mut Agent, ms: f64, gc: &mut GcScope<'_, '_>) -> Value<'static> {
    let global = agent.current_global_object(gc.nogc()).unbind();
    let date_val = read_prop_val(agent, global, "Date", gc);
    let Ok(date_ctor) = Function::try_from(date_val) else {
        return Value::Null;
    };
    let mut arg = [Value::from_f64(agent, ms, gc.nogc()).unbind()];
    date_ctor
        .internal_construct(
            agent,
            ArgumentsList::from_mut_slice(&mut arg),
            date_ctor,
            gc.reborrow(),
        )
        .unbind()
        .map(Value::from)
        .unwrap_or(Value::Null)
}

fn set_prop(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &'static str,
    val: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) {
    let _ = define_value_property(agent, obj, name, val, true, gc);
}

fn metadata_to_js(
    agent: &mut Agent,
    metadata: &Metadata,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let obj = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
    let scoped = obj.scope(agent, gc.nogc());
    let file_type = metadata.file_type();

    set_prop(
        agent,
        scoped.get(agent),
        "isFile",
        Value::Boolean(file_type.is_file()),
        gc,
    );
    set_prop(
        agent,
        scoped.get(agent),
        "isDirectory",
        Value::Boolean(file_type.is_dir()),
        gc,
    );
    set_prop(
        agent,
        scoped.get(agent),
        "isSymlink",
        Value::Boolean(file_type.is_symlink()),
        gc,
    );
    let size = Value::from_f64(agent, metadata.len() as f64, gc.nogc()).unbind();
    set_prop(agent, scoped.get(agent), "size", size, gc);

    let mtime = make_date_or_null(agent, metadata.modified(), gc);
    set_prop(agent, scoped.get(agent), "mtime", mtime, gc);
    let atime = make_date_or_null(agent, metadata.accessed(), gc);
    set_prop(agent, scoped.get(agent), "atime", atime, gc);
    let birthtime = make_date_or_null(agent, metadata.created(), gc);
    set_prop(agent, scoped.get(agent), "birthtime", birthtime, gc);

    #[cfg(unix)]
    {
        use std::os::unix::fs::{FileTypeExt, MetadataExt};
        let ctime_ms =
            (metadata.ctime() as f64 * 1000.0 + metadata.ctime_nsec() as f64 / 1_000_000.0).floor();
        let ctime = make_date_from_ms(agent, ctime_ms, gc);
        set_prop(agent, scoped.get(agent), "ctime", ctime, gc);

        let dev = Value::from_f64(agent, metadata.dev() as f64, gc.nogc()).unbind();
        set_prop(agent, scoped.get(agent), "dev", dev, gc);
        let ino = Value::from_f64(agent, metadata.ino() as f64, gc.nogc()).unbind();
        set_prop(agent, scoped.get(agent), "ino", ino, gc);
        let mode = Value::from_f64(agent, metadata.mode() as f64, gc.nogc()).unbind();
        set_prop(agent, scoped.get(agent), "mode", mode, gc);
        let nlink = Value::from_f64(agent, metadata.nlink() as f64, gc.nogc()).unbind();
        set_prop(agent, scoped.get(agent), "nlink", nlink, gc);
        let uid = Value::from_f64(agent, metadata.uid() as f64, gc.nogc()).unbind();
        set_prop(agent, scoped.get(agent), "uid", uid, gc);
        let gid = Value::from_f64(agent, metadata.gid() as f64, gc.nogc()).unbind();
        set_prop(agent, scoped.get(agent), "gid", gid, gc);
        let rdev = Value::from_f64(agent, metadata.rdev() as f64, gc.nogc()).unbind();
        set_prop(agent, scoped.get(agent), "rdev", rdev, gc);
        let blksize = Value::from_f64(agent, metadata.blksize() as f64, gc.nogc()).unbind();
        set_prop(agent, scoped.get(agent), "blksize", blksize, gc);
        let blocks = Value::from_f64(agent, metadata.blocks() as f64, gc.nogc()).unbind();
        set_prop(agent, scoped.get(agent), "blocks", blocks, gc);
        set_prop(
            agent,
            scoped.get(agent),
            "isBlockDevice",
            Value::Boolean(file_type.is_block_device()),
            gc,
        );
        set_prop(
            agent,
            scoped.get(agent),
            "isCharDevice",
            Value::Boolean(file_type.is_char_device()),
            gc,
        );
        set_prop(
            agent,
            scoped.get(agent),
            "isFifo",
            Value::Boolean(file_type.is_fifo()),
            gc,
        );
        set_prop(
            agent,
            scoped.get(agent),
            "isSocket",
            Value::Boolean(file_type.is_socket()),
            gc,
        );
    }
    #[cfg(not(unix))]
    {
        set_prop(agent, scoped.get(agent), "ctime", Value::Null, gc);
        let zero = Value::from(Number::from_i64(agent, 0, gc.nogc())).unbind();
        set_prop(agent, scoped.get(agent), "dev", zero, gc);
        for field in [
            "ino",
            "mode",
            "nlink",
            "uid",
            "gid",
            "rdev",
            "blksize",
            "blocks",
            "isBlockDevice",
            "isCharDevice",
            "isFifo",
            "isSocket",
        ] {
            set_prop(agent, scoped.get(agent), field, Value::Null, gc);
        }
    }

    Value::from(scoped.get(agent)).unbind()
}

fn dir_entry_to_js(
    agent: &mut Agent,
    entry: &DirEntryData,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let obj = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
    let scoped = obj.scope(agent, gc.nogc());
    let name = Value::from_string(agent, entry.name.clone(), gc.nogc()).unbind();
    set_prop(agent, scoped.get(agent), "name", name, gc);
    set_prop(
        agent,
        scoped.get(agent),
        "isFile",
        Value::Boolean(entry.is_file),
        gc,
    );
    set_prop(
        agent,
        scoped.get(agent),
        "isDirectory",
        Value::Boolean(entry.is_directory),
        gc,
    );
    set_prop(
        agent,
        scoped.get(agent),
        "isSymlink",
        Value::Boolean(entry.is_symlink),
        gc,
    );
    Value::from(scoped.get(agent)).unbind()
}

fn read_prop_val(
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

fn read_bool_prop(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &'static str,
    gc: &mut GcScope<'_, '_>,
) -> bool {
    let val = read_prop_val(agent, obj, name, gc);
    matches!(val, Value::Boolean(true))
}

fn read_u32_prop(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &'static str,
    gc: &mut GcScope<'_, '_>,
) -> Option<u32> {
    let val = read_prop_val(agent, obj, name, gc);
    if val.is_undefined() || val.is_null() {
        return None;
    }
    val.to_number(agent, gc.reborrow())
        .unbind()
        .ok()
        .map(|n| n.into_f64(agent) as u32)
}

fn parse_open_options(
    agent: &mut Agent,
    options: Option<Value<'static>>,
    gc: &mut GcScope<'_, '_>,
) -> Result<OpenOpts, JsError> {
    let Some(val) = options else {
        return Ok(OpenOpts {
            read: true,
            ..Default::default()
        });
    };
    if val.is_undefined() || val.is_null() {
        return Ok(OpenOpts {
            read: true,
            ..Default::default()
        });
    }
    if val.is_string() {
        let s = val
            .to_string(agent, gc.reborrow())
            .unbind()
            .map_err(|_| JsError::type_error("Invalid open mode"))?;
        let mode = s.as_str(agent).unwrap_or("");
        return match mode {
            "r" => Ok(OpenOpts {
                read: true,
                ..Default::default()
            }),
            "r+" => Ok(OpenOpts {
                read: true,
                write: true,
                ..Default::default()
            }),
            "w" => Ok(OpenOpts {
                write: true,
                create: true,
                truncate: true,
                ..Default::default()
            }),
            "w+" => Ok(OpenOpts {
                read: true,
                write: true,
                create: true,
                truncate: true,
                ..Default::default()
            }),
            "a" => Ok(OpenOpts {
                append: true,
                create: true,
                ..Default::default()
            }),
            "a+" => Ok(OpenOpts {
                read: true,
                append: true,
                create: true,
                ..Default::default()
            }),
            _ => Err(JsError::type_error(format!("Invalid open mode: {mode}"))),
        };
    }
    let Ok(obj) = Object::try_from(val) else {
        return Err(JsError::type_error("Invalid open options"));
    };
    let scoped = obj.scope(agent, gc.nogc());
    let opts = OpenOpts {
        read: read_bool_prop(agent, scoped.get(agent), "read", gc),
        write: read_bool_prop(agent, scoped.get(agent), "write", gc),
        append: read_bool_prop(agent, scoped.get(agent), "append", gc),
        truncate: read_bool_prop(agent, scoped.get(agent), "truncate", gc),
        create: read_bool_prop(agent, scoped.get(agent), "create", gc),
        create_new: read_bool_prop(agent, scoped.get(agent), "createNew", gc),
        mode: read_u32_prop(agent, scoped.get(agent), "mode", gc),
    };
    Ok(opts)
}

fn open_file_with_opts(path: &str, options: OpenOpts) -> Result<File, String> {
    if !options.read && !options.write && !options.append {
        return Err("Error: 'options' requires at least one option to be true".to_string());
    }
    if (options.create || options.create_new || options.truncate)
        && !options.write
        && !options.append
    {
        return Err(
            "TypeError: 'create', 'createNew' and 'truncate' need 'write' or 'append'".to_string(),
        );
    }
    let mut open = OpenOptions::new();
    open.read(options.read)
        .write(options.write)
        .append(options.append)
        .truncate(options.truncate)
        .create(options.create)
        .create_new(options.create_new);
    #[cfg(unix)]
    if let Some(mode) = options.mode {
        use std::os::unix::fs::OpenOptionsExt;
        open.mode(mode);
    }
    open.open(path)
        .map_err(|e| io_error_message(&e, &format!("open '{path}'")))
}

fn parse_epoch_time(
    agent: &mut Agent,
    value: Value<'static>,
    what: &str,
    gc: &mut GcScope<'_, '_>,
) -> Result<SystemTime, JsError> {
    let is_date = matches!(value, Value::Date(_));
    let num = value
        .to_number(agent, gc.reborrow())
        .unbind()
        .map_err(|_| JsError::type_error(format!("{what} must be a number or Date")))?
        .into_f64(agent);
    let seconds = if is_date { num / 1000.0 } else { num };
    if !seconds.is_finite() || seconds < 0.0 {
        return Err(JsError::type_error(format!(
            "{what} must be a non-negative number of seconds"
        )));
    }
    Ok(UNIX_EPOCH + Duration::from_secs_f64(seconds))
}

fn extract_uint8_bytes(agent: &Agent, value: Value<'static>) -> Result<Vec<u8>, JsError> {
    if let Value::Uint8Array(arr) = value {
        return Ok(uint8_array_copy_to_vec(agent, arr));
    }
    let Ok(ta) = TypedArray::try_from(value) else {
        return Err(JsError::type_error("Expected a Uint8Array"));
    };
    let ab = ta.get_viewed_array_buffer(agent);
    let offset = ta.byte_offset(agent);
    let slice = ab.as_slice(agent);
    Ok(slice[offset.min(slice.len())..].to_vec())
}

fn parse_seek_from(
    agent: &mut Agent,
    offset: Value<'static>,
    whence: u32,
    gc: &mut GcScope<'_, '_>,
) -> Result<SeekFrom, JsError> {
    let off = if matches!(offset, Value::BigInt(_) | Value::SmallBigInt(_)) {
        JsSignedBigInt::from_js(agent, offset, gc.reborrow())
            .map_err(|_| JsError::type_error("offset must be a number or bigint"))?
            .0
    } else {
        offset
            .to_number(agent, gc.reborrow())
            .unbind()
            .map_err(|_| JsError::type_error("offset must be a number or bigint"))?
            .into_f64(agent) as i64
    };
    match whence {
        0 => u64::try_from(off)
            .map(SeekFrom::Start)
            .map_err(|_| JsError::type_error("negative offset from start")),
        1 => Ok(SeekFrom::Current(off)),
        2 => Ok(SeekFrom::End(off)),
        _ => Err(JsError::type_error(format!("Invalid seek mode: {whence}"))),
    }
}

fn read_dir_entries(path: &str) -> Result<Vec<DirEntryData>, String> {
    let context = format!("readdir '{path}'");
    let mut entries = Vec::new();
    for entry in fs::read_dir(path).map_err(|e| io_error_message(&e, &context))? {
        let entry = entry.map_err(|e| io_error_message(&e, &context))?;
        let file_type = entry
            .file_type()
            .map_err(|e| io_error_message(&e, &context))?;
        entries.push(DirEntryData {
            name: entry.file_name().to_string_lossy().to_string(),
            is_file: file_type.is_file(),
            is_directory: file_type.is_dir(),
            is_symlink: file_type.is_symlink(),
        });
    }
    Ok(entries)
}

pub use fs_module::FsFile;

fn fs_readable_pull<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(env) = EmbedderObject::try_from(this) else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let Some(file_arc) = env.data::<Arc<Mutex<Option<File>>>>(agent).cloned() else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let controller = args.get(0).unbind();
    let ctrl_root = Global::new(agent, controller);
    let promise = spawn_fs_promise(
        agent,
        &mut gc,
        move || {
            let mut buf = vec![0u8; 65536];
            let n = FsFile::with_file(&file_arc, |f| f.read(&mut buf), "read")?;
            if n == 0 {
                let _ = file_arc.lock().unwrap().take();
            }
            buf.truncate(n);
            Ok(buf)
        },
        move |agent, bytes, gc| {
            let ctrl_val = ctrl_root.take(agent);
            if let Ok(ctrl_obj) = Object::try_from(ctrl_val) {
                let ctrl_scoped = ctrl_obj.scope(agent, gc.nogc());
                if bytes.is_empty() {
                    let close_val = read_prop_val(agent, ctrl_scoped.get(agent), "close", gc);
                    if let Ok(close_fn) = Function::try_from(close_val) {
                        let _ = call_function(
                            agent,
                            close_fn,
                            Value::from(ctrl_scoped.get(agent)),
                            None,
                            gc.reborrow(),
                        );
                    }
                } else {
                    let chunk = uint8_array_from_slice(agent, &bytes, gc.nogc())
                        .unbind()
                        .map_err(|_| "Error: failed to allocate Uint8Array".to_string())?;
                    let enqueue_val = read_prop_val(agent, ctrl_scoped.get(agent), "enqueue", gc);
                    if let Ok(enqueue_fn) = Function::try_from(enqueue_val) {
                        let mut call_args = [Value::from(chunk)];
                        let _ = call_function(
                            agent,
                            enqueue_fn,
                            Value::from(ctrl_scoped.get(agent)),
                            Some(ArgumentsList::from_mut_slice(&mut call_args)),
                            gc.reborrow(),
                        );
                    }
                }
            }
            Ok(Value::Undefined)
        },
    );
    Ok(promise.bind(gc.into_nogc()))
}

fn fs_writable_write<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(env) = EmbedderObject::try_from(this) else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let Some(file_arc) = env.data::<Arc<Mutex<Option<File>>>>(agent).cloned() else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let chunk = args.get(0).unbind();
    let bytes = match extract_uint8_bytes(agent, chunk) {
        Ok(b) => b,
        Err(e) => return Err(e.throw(agent, gc)),
    };
    let promise = spawn_fs_promise(
        agent,
        &mut gc,
        move || FsFile::with_file(&file_arc, |f| f.write_all(&bytes), "write"),
        |_, (), _| Ok(Value::Undefined),
    );
    Ok(promise.bind(gc.into_nogc()))
}

fn fs_stream_close<'gc>(
    agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    if let Ok(env) = EmbedderObject::try_from(this)
        && let Some(file_arc) = env.data::<Arc<Mutex<Option<File>>>>(agent)
    {
        let _ = file_arc.lock().unwrap().take();
    }
    Ok(Value::Undefined.bind(gc.into_nogc()))
}

fn build_seek_mode(agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> RuntimeResult<Value<'static>> {
    let obj = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
    let scoped = obj.scope(agent, gc.nogc());
    let v0 = Value::from(Number::from_i64(agent, 0, gc.nogc())).unbind();
    let v1 = Value::from(Number::from_i64(agent, 1, gc.nogc())).unbind();
    let v2 = Value::from(Number::from_i64(agent, 2, gc.nogc())).unbind();
    define_value_property(agent, scoped.get(agent), "Start", v0, true, gc)?;
    define_value_property(agent, scoped.get(agent), "Current", v1, true, gc)?;
    define_value_property(agent, scoped.get(agent), "End", v2, true, gc)?;
    let s0 = Value::from_static_str(agent, "Start", gc.nogc()).unbind();
    let s1 = Value::from_static_str(agent, "Current", gc.nogc()).unbind();
    let s2 = Value::from_static_str(agent, "End", gc.nogc()).unbind();
    define_value_property(agent, scoped.get(agent), "0", s0, true, gc)?;
    define_value_property(agent, scoped.get(agent), "1", s1, true, gc)?;
    define_value_property(agent, scoped.get(agent), "2", s2, true, gc)?;
    Ok(Value::from(scoped.get(agent)).unbind())
}

fn async_iter_self<'gc>(
    _agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    Ok(this.unbind().bind(gc.into_nogc()))
}

fn iter_result_obj(
    agent: &mut Agent,
    value: Value<'static>,
    done: bool,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let obj = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
    let scoped = obj.scope(agent, gc.nogc());
    set_prop(agent, scoped.get(agent), "value", value, gc);
    set_prop(agent, scoped.get(agent), "done", Value::Boolean(done), gc);
    Value::from(scoped.get(agent)).unbind()
}

struct ReadDirState {
    path: String,
    entries: Arc<Mutex<Option<VecDeque<DirEntryData>>>>,
}

fn read_dir_next<'gc>(
    agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(env) = EmbedderObject::try_from(this) else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let Some(state_ref) = env.data::<ReadDirState>(agent) else {
        return Ok(Value::Undefined.bind(gc.into_nogc()));
    };
    let entries_arc = state_ref.entries.clone();
    let path_str = state_ref.path.clone();

    let mut guard = entries_arc.lock().unwrap();
    if let Some(queue) = guard.as_mut() {
        let cap = PromiseCapability::new(agent, gc.nogc()).unbind();
        let promise = cap.promise();
        let result_obj = match queue.pop_front() {
            Some(entry) => {
                let val = dir_entry_to_js(agent, &entry, &mut gc);
                iter_result_obj(agent, val, false, &mut gc)
            }
            None => iter_result_obj(agent, Value::Undefined, true, &mut gc),
        };
        cap.resolve(agent, result_obj, gc.reborrow());
        return Ok(Value::Promise(promise).bind(gc.into_nogc()));
    }
    drop(guard);

    let promise = spawn_fs_promise(
        agent,
        &mut gc,
        move || read_dir_entries(&path_str),
        move |agent, entries, gc| {
            let mut queue = VecDeque::from(entries);
            let first = queue.pop_front();
            *entries_arc.lock().unwrap() = Some(queue);
            match first {
                Some(entry) => {
                    let val = dir_entry_to_js(agent, &entry, gc);
                    Ok(iter_result_obj(agent, val, false, gc))
                }
                None => Ok(iter_result_obj(agent, Value::Undefined, true, gc)),
            }
        },
    );
    Ok(promise.bind(gc.into_nogc()))
}

#[native_module("andromeda:fs")]
#[js(
    ts_decl = "export enum SeekMode {\n  Start = 0,\n  Current = 1,\n  End = 2,\n}\n\nexport interface FileInfo {\n  isFile: boolean;\n  isDirectory: boolean;\n  isSymlink: boolean;\n  size: number;\n  mtime: Date | null;\n  atime: Date | null;\n  birthtime: Date | null;\n  ctime: Date | null;\n  dev: number;\n  ino: number | null;\n  mode: number | null;\n  nlink: number | null;\n  uid: number | null;\n  gid: number | null;\n  rdev: number | null;\n  blksize: number | null;\n  blocks: number | null;\n  isBlockDevice: boolean | null;\n  isCharDevice: boolean | null;\n  isFifo: boolean | null;\n  isSocket: boolean | null;\n}\n\nexport interface DirEntry {\n  name: string;\n  isFile: boolean;\n  isDirectory: boolean;\n  isSymlink: boolean;\n}\n\nexport interface OpenOptions {\n  read?: boolean;\n  write?: boolean;\n  append?: boolean;\n  truncate?: boolean;\n  create?: boolean;\n  createNew?: boolean;\n  mode?: number;\n}\n\nexport interface RemoveOptions {\n  recursive?: boolean;\n}\n\nexport interface MkdirOptions {\n  recursive?: boolean;\n  mode?: number;\n}\n\nexport interface SymlinkOptions {\n  type: \"file\" | \"dir\";\n}\n\nexport const errors: Record<string, new (message?: string, options?: ErrorOptions) => Error>;"
)]
pub mod fs_module {
    use super::*;

    /// An open file handle returned by `open` or `openSync`.
    #[derive(Clone)]
    pub struct FsFile {
        pub(super) file: Arc<Mutex<Option<File>>>,
    }

    impl FsFile {
        pub(super) fn from_file(file: File) -> Self {
            Self {
                file: Arc::new(Mutex::new(Some(file))),
            }
        }

        pub(super) fn with_file<T>(
            file_arc: &Arc<Mutex<Option<File>>>,
            f: impl FnOnce(&mut File) -> std::io::Result<T>,
            context: &str,
        ) -> Result<T, String> {
            let mut guard = file_arc.lock().unwrap();
            let file = guard.as_mut().ok_or("BadResource: Bad resource ID")?;
            f(file).map_err(|e| io_error_message(&e, context))
        }
    }

    #[native_class]
    impl FsFile {
        /// Reads up to `p.length` bytes into `p`, resolving with bytes read or null at EOF.
        #[js(ts_return = "Promise<number | null>")]
        pub fn read(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "Uint8Array")] p: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let Ok(ta) = TypedArray::try_from(p) else {
                return Err(JsError::type_error("read expects a Uint8Array"));
            };
            let ab = ta.get_viewed_array_buffer(agent);
            let offset = ta.byte_offset(agent);
            let max_len = ab.as_slice(agent).len().saturating_sub(offset);
            if max_len == 0 {
                let cap = PromiseCapability::new(agent, gc.nogc()).unbind();
                let promise = cap.promise();
                let zero = Value::from(Number::from_i64(agent, 0, gc.nogc())).unbind();
                cap.resolve(agent, zero, gc.reborrow());
                return Ok(Value::Promise(promise));
            }
            let buf_root = Global::new(agent, p);
            let file_arc = self.file.clone();
            let read_size = max_len.min(16 << 20);
            Ok(spawn_fs_promise(
                agent,
                gc,
                move || {
                    let mut buf = vec![0u8; read_size];
                    let n = FsFile::with_file(&file_arc, |f| f.read(&mut buf), "read")?;
                    buf.truncate(n);
                    Ok(buf)
                },
                move |agent, bytes, gc| {
                    let buf_val = buf_root.take(agent);
                    if bytes.is_empty() {
                        return Ok(Value::Null);
                    }
                    let count = bytes.len();
                    if let Ok(ta) = TypedArray::try_from(buf_val) {
                        let ab = ta.get_viewed_array_buffer(agent).unbind();
                        let off = ta.byte_offset(agent);
                        let dest = &mut ab.as_mut_slice(agent)[off..];
                        let n = count.min(dest.len());
                        dest[..n].copy_from_slice(&bytes[..n]);
                    }
                    Ok(Value::from(Number::from_i64(agent, count as i64, gc.nogc())).unbind())
                },
            ))
        }

        /// Synchronously reads up to `p.length` bytes into `p`, returning bytes read or null at EOF.
        #[js(name = "readSync", ts_return = "number | null")]
        pub fn read_sync(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "Uint8Array")] p: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let Ok(ta) = TypedArray::try_from(p) else {
                return Err(JsError::type_error("readSync expects a Uint8Array"));
            };
            let ab = ta.get_viewed_array_buffer(agent).unbind();
            let offset = ta.byte_offset(agent);
            let max_len = ab.as_slice(agent).len().saturating_sub(offset);
            if max_len == 0 {
                return Ok(Value::from(Number::from_i64(agent, 0, gc.nogc())).unbind());
            }
            let mut buf = vec![0u8; max_len.min(16 << 20)];
            let n = FsFile::with_file(&self.file, |f| f.read(&mut buf), "read")
                .map_err(|msg| io_error_js(agent, &msg, gc))?;
            if n == 0 {
                return Ok(Value::Null);
            }
            let dest = &mut ab.as_mut_slice(agent)[offset..];
            let copy_len = n.min(dest.len());
            dest[..copy_len].copy_from_slice(&buf[..copy_len]);
            Ok(Value::from(Number::from_i64(agent, copy_len as i64, gc.nogc())).unbind())
        }

        /// Writes bytes from `p`, resolving with the number of bytes written.
        #[js(ts_return = "Promise<number>")]
        pub fn write(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "Uint8Array")] p: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let data = extract_uint8_bytes(agent, p)?;
            let file_arc = self.file.clone();
            Ok(spawn_fs_promise(
                agent,
                gc,
                move || FsFile::with_file(&file_arc, |f| f.write(&data), "write"),
                |agent, n, gc| {
                    Ok(Value::from(Number::from_i64(agent, n as i64, gc.nogc())).unbind())
                },
            ))
        }

        /// Synchronously writes bytes from `p`, returning the number of bytes written.
        #[js(name = "writeSync")]
        pub fn write_sync(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "Uint8Array")] p: Value<'static>,
        ) -> Result<f64, JsError> {
            let data = extract_uint8_bytes(agent, p)?;
            let n = FsFile::with_file(&self.file, |f| f.write(&data), "write")
                .map_err(|msg| io_error_js(agent, &msg, gc))?;
            Ok(n as f64)
        }

        /// Moves the file cursor and resolves with the new position from the start.
        #[js(ts_return = "Promise<number>")]
        pub fn seek(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "number | bigint")] offset: Value<'static>,
            #[js(ts_type = "SeekMode")] whence: u32,
        ) -> Result<Value<'static>, JsError> {
            let from = parse_seek_from(agent, offset, whence, gc)?;
            let file_arc = self.file.clone();
            Ok(spawn_fs_promise(
                agent,
                gc,
                move || FsFile::with_file(&file_arc, |f| f.seek(from), "seek"),
                |agent, pos, gc| Ok(Value::from_f64(agent, pos as f64, gc.nogc()).unbind()),
            ))
        }

        /// Synchronously moves the file cursor and returns the new position from the start.
        #[js(name = "seekSync")]
        pub fn seek_sync(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "number | bigint")] offset: Value<'static>,
            #[js(ts_type = "SeekMode")] whence: u32,
        ) -> Result<f64, JsError> {
            let from = parse_seek_from(agent, offset, whence, gc)?;
            let pos = FsFile::with_file(&self.file, |f| f.seek(from), "seek")
                .map_err(|msg| io_error_js(agent, &msg, gc))?;
            Ok(pos as f64)
        }

        /// Resolves with metadata about this open file.
        #[js(ts_return = "Promise<FileInfo>")]
        pub fn stat(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            let file_arc = self.file.clone();
            spawn_fs_promise(
                agent,
                gc,
                move || FsFile::with_file(&file_arc, |f| f.metadata(), "fstat"),
                |agent, meta, gc| Ok(metadata_to_js(agent, &meta, gc)),
            )
        }

        /// Synchronously returns metadata about this open file.
        #[js(name = "statSync", ts_return = "FileInfo")]
        pub fn stat_sync(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<Value<'static>, JsError> {
            let meta = FsFile::with_file(&self.file, |f| f.metadata(), "fstat")
                .map_err(|msg| io_error_js(agent, &msg, gc))?;
            Ok(metadata_to_js(agent, &meta, gc))
        }

        /// Truncates or extends the file to `len` bytes.
        #[js(ts_return = "Promise<void>")]
        pub fn truncate(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            len: Option<f64>,
        ) -> Value<'static> {
            let len = len.unwrap_or(0.0).max(0.0) as u64;
            let file_arc = self.file.clone();
            spawn_fs_promise(
                agent,
                gc,
                move || FsFile::with_file(&file_arc, |f| f.set_len(len), "ftruncate"),
                |_, (), _| Ok(Value::Undefined),
            )
        }

        /// Synchronously truncates or extends the file to `len` bytes.
        #[js(name = "truncateSync")]
        pub fn truncate_sync(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            len: Option<f64>,
        ) -> Result<(), JsError> {
            let len = len.unwrap_or(0.0).max(0.0) as u64;
            FsFile::with_file(&self.file, |f| f.set_len(len), "ftruncate")
                .map_err(|msg| io_error_js(agent, &msg, gc))
        }

        /// Flushes file data and metadata to disk.
        #[js(ts_return = "Promise<void>")]
        pub fn sync(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            let file_arc = self.file.clone();
            spawn_fs_promise(
                agent,
                gc,
                move || FsFile::with_file(&file_arc, |f| f.sync_all(), "fsync"),
                |_, (), _| Ok(Value::Undefined),
            )
        }

        /// Synchronously flushes file data and metadata to disk.
        #[js(name = "syncSync")]
        pub fn sync_sync(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Result<(), JsError> {
            FsFile::with_file(&self.file, |f| f.sync_all(), "fsync")
                .map_err(|msg| io_error_js(agent, &msg, gc))
        }

        /// Flushes file data to disk without flushing metadata.
        #[js(name = "syncData", ts_return = "Promise<void>")]
        pub fn sync_data(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            let file_arc = self.file.clone();
            spawn_fs_promise(
                agent,
                gc,
                move || FsFile::with_file(&file_arc, |f| f.sync_data(), "fdatasync"),
                |_, (), _| Ok(Value::Undefined),
            )
        }

        /// Synchronously flushes file data to disk without flushing metadata.
        #[js(name = "syncDataSync")]
        pub fn sync_data_sync(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<(), JsError> {
            FsFile::with_file(&self.file, |f| f.sync_data(), "fdatasync")
                .map_err(|msg| io_error_js(agent, &msg, gc))
        }

        /// Sets access and modification times on the open file.
        #[js(ts_return = "Promise<void>")]
        pub fn utime(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "number | Date")] atime: Value<'static>,
            #[js(ts_type = "number | Date")] mtime: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let atime = parse_epoch_time(agent, atime, "atime", gc)?;
            let mtime = parse_epoch_time(agent, mtime, "mtime", gc)?;
            let file_arc = self.file.clone();
            Ok(spawn_fs_promise(
                agent,
                gc,
                move || {
                    let times = FileTimes::new().set_accessed(atime).set_modified(mtime);
                    FsFile::with_file(&file_arc, |f| f.set_times(times), "futime")
                },
                |_, (), _| Ok(Value::Undefined),
            ))
        }

        /// Synchronously sets access and modification times on the open file.
        #[js(name = "utimeSync")]
        pub fn utime_sync(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "number | Date")] atime: Value<'static>,
            #[js(ts_type = "number | Date")] mtime: Value<'static>,
        ) -> Result<(), JsError> {
            let atime = parse_epoch_time(agent, atime, "atime", gc)?;
            let mtime = parse_epoch_time(agent, mtime, "mtime", gc)?;
            let times = FileTimes::new().set_accessed(atime).set_modified(mtime);
            FsFile::with_file(&self.file, |f| f.set_times(times), "futime")
                .map_err(|msg| io_error_js(agent, &msg, gc))
        }

        /// Closes the file handle.
        pub fn close(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Result<(), JsError> {
            let mut guard = self.file.lock().unwrap();
            if guard.take().is_none() {
                return Err(io_error_js(agent, "BadResource: Bad resource ID", gc));
            }
            Ok(())
        }

        /// Returns a ReadableStream over the file contents.
        #[getter]
        #[js(ts_return = "ReadableStream<Uint8Array>")]
        pub fn readable(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<Value<'static>, JsError> {
            let global = agent.current_global_object(gc.nogc()).unbind();
            let rs_val = read_prop_val(agent, global, "ReadableStream", gc);
            let Ok(rs_ctor) = Function::try_from(rs_val) else {
                return Err(JsError::error("ReadableStream is not available"));
            };
            let rs_ctor_scoped = rs_ctor.scope(agent, gc.nogc());

            let source =
                Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
            let source_scoped = source.scope(agent, gc.nogc());

            let pull_fn = create_closure(agent, "pull", 1, fs_readable_pull, self.file.clone(), gc)
                .map_err(|_| JsError::error("Failed to create pull closure"))?;
            set_prop(agent, source_scoped.get(agent), "pull", pull_fn, gc);

            let cancel_fn =
                create_closure(agent, "cancel", 0, fs_stream_close, self.file.clone(), gc)
                    .map_err(|_| JsError::error("Failed to create cancel closure"))?;
            set_prop(agent, source_scoped.get(agent), "cancel", cancel_fn, gc);

            let mut ctor_args = [Value::from(source_scoped.get(agent)).unbind()];
            let ctor = rs_ctor_scoped.get(agent);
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

        /// Returns a WritableStream that writes chunks to the file.
        #[getter]
        #[js(ts_return = "WritableStream<Uint8Array>")]
        pub fn writable(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<Value<'static>, JsError> {
            let global = agent.current_global_object(gc.nogc()).unbind();
            let ws_val = read_prop_val(agent, global, "WritableStream", gc);
            let Ok(ws_ctor) = Function::try_from(ws_val) else {
                return Err(JsError::error("WritableStream is not available"));
            };
            let ws_ctor_scoped = ws_ctor.scope(agent, gc.nogc());

            let sink = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
            let sink_scoped = sink.scope(agent, gc.nogc());

            let write_fn =
                create_closure(agent, "write", 1, fs_writable_write, self.file.clone(), gc)
                    .map_err(|_| JsError::error("Failed to create write closure"))?;
            set_prop(agent, sink_scoped.get(agent), "write", write_fn, gc);

            let close_fn =
                create_closure(agent, "close", 0, fs_stream_close, self.file.clone(), gc)
                    .map_err(|_| JsError::error("Failed to create close closure"))?;
            set_prop(agent, sink_scoped.get(agent), "close", close_fn, gc);

            let abort_fn =
                create_closure(agent, "abort", 0, fs_stream_close, self.file.clone(), gc)
                    .map_err(|_| JsError::error("Failed to create abort closure"))?;
            set_prop(agent, sink_scoped.get(agent), "abort", abort_fn, gc);

            let mut ctor_args = [Value::from(sink_scoped.get(agent)).unbind()];
            let ctor = ws_ctor_scoped.get(agent);
            let stream = ctor
                .internal_construct(
                    agent,
                    ArgumentsList::from_mut_slice(&mut ctor_args),
                    ctor,
                    gc.reborrow(),
                )
                .unbind()
                .map_err(|_| JsError::error("Failed to construct WritableStream"))?;
            Ok(Value::from(stream))
        }
    }

    /// Synchronously reads a UTF-8 text file from the filesystem.
    #[native_fn(name = "readTextFileSync")]
    pub fn read_text_file_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
    ) -> Result<String, JsError> {
        fs::read_to_string(&path).map_err(|e| {
            io_error_js(
                agent,
                &io_error_message(&e, &format!("readtextfile '{path}'")),
                gc,
            )
        })
    }

    /// Asynchronously reads a UTF-8 text file from the filesystem.
    #[native_fn(name = "readTextFile")]
    #[js(ts_return = "Promise<string>")]
    pub fn read_text_file(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
    ) -> Value<'static> {
        spawn_fs_promise(
            agent,
            gc,
            move || {
                fs::read_to_string(&path)
                    .map_err(|e| io_error_message(&e, &format!("readtextfile '{path}'")))
            },
            |agent, text, gc| Ok(Value::from_string(agent, text, gc.nogc()).unbind()),
        )
    }

    /// Synchronously writes text data to a file on the filesystem.
    #[native_fn(name = "writeTextFileSync")]
    pub fn write_text_file_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        data: String,
    ) -> Result<(), JsError> {
        fs::write(&path, data).map_err(|e| {
            io_error_js(
                agent,
                &io_error_message(&e, &format!("writetextfile '{path}'")),
                gc,
            )
        })
    }

    /// Asynchronously writes text data to a file on the filesystem.
    #[native_fn(name = "writeTextFile")]
    #[js(ts_return = "Promise<void>")]
    pub fn write_text_file(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        data: String,
    ) -> Value<'static> {
        spawn_fs_promise(
            agent,
            gc,
            move || {
                fs::write(&path, data)
                    .map_err(|e| io_error_message(&e, &format!("writetextfile '{path}'")))
            },
            |_, (), _| Ok(Value::Undefined),
        )
    }

    /// Synchronously reads binary data from a file.
    #[native_fn(name = "readFileSync")]
    #[js(ts_return = "Uint8Array")]
    pub fn read_file_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
    ) -> Result<Value<'static>, JsError> {
        let bytes = fs::read(&path).map_err(|e| {
            io_error_js(
                agent,
                &io_error_message(&e, &format!("readfile '{path}'")),
                gc,
            )
        })?;
        let arr = uint8_array_from_slice(agent, &bytes, gc.nogc())
            .unbind()
            .map_err(|_| JsError::error("Failed to create Uint8Array"))?;
        Ok(Value::from(arr))
    }

    /// Asynchronously reads binary data from a file.
    #[native_fn(name = "readFile")]
    #[js(ts_return = "Promise<Uint8Array>")]
    pub fn read_file(agent: &mut Agent, gc: &mut GcScope<'_, '_>, path: String) -> Value<'static> {
        spawn_fs_promise(
            agent,
            gc,
            move || {
                fs::read(&path).map_err(|e| io_error_message(&e, &format!("readfile '{path}'")))
            },
            |agent, bytes, gc| {
                let arr = uint8_array_from_slice(agent, &bytes, gc.nogc())
                    .unbind()
                    .map_err(|_| "Error: failed to create Uint8Array".to_string())?;
                Ok(Value::from(arr))
            },
        )
    }

    /// Synchronously writes binary data to a file.
    #[native_fn(name = "writeFileSync")]
    pub fn write_file_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        #[js(ts_type = "Uint8Array")] data: Value<'static>,
    ) -> Result<(), JsError> {
        let bytes = extract_uint8_bytes(agent, data)?;
        fs::write(&path, bytes).map_err(|e| {
            io_error_js(
                agent,
                &io_error_message(&e, &format!("writefile '{path}'")),
                gc,
            )
        })
    }

    /// Asynchronously writes binary data to a file.
    #[native_fn(name = "writeFile")]
    #[js(ts_return = "Promise<void>")]
    pub fn write_file(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        #[js(ts_type = "Uint8Array")] data: Value<'static>,
    ) -> Result<Value<'static>, JsError> {
        let bytes = extract_uint8_bytes(agent, data)?;
        Ok(spawn_fs_promise(
            agent,
            gc,
            move || {
                fs::write(&path, bytes)
                    .map_err(|e| io_error_message(&e, &format!("writefile '{path}'")))
            },
            |_, (), _| Ok(Value::Undefined),
        ))
    }

    /// Synchronously opens a file and returns an `FsFile` handle.
    #[native_fn(name = "openSync")]
    #[js(ts_return = "FsFile")]
    pub fn open_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        #[js(ts_type = "OpenOptions | string")] options: Option<Value<'static>>,
    ) -> Result<Value<'static>, JsError> {
        let opts = parse_open_options(agent, options, gc)?;
        let file = open_file_with_opts(&path, opts).map_err(|msg| io_error_js(agent, &msg, gc))?;
        let obj = FsFile::from_file(file).into_embedder_object(agent, gc);
        Ok(Value::from(obj))
    }

    /// Asynchronously opens a file and resolves with an `FsFile` handle.
    #[native_fn]
    #[js(ts_return = "Promise<FsFile>")]
    pub fn open(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        #[js(ts_type = "OpenOptions | string")] options: Option<Value<'static>>,
    ) -> Result<Value<'static>, JsError> {
        let opts = parse_open_options(agent, options, gc)?;
        Ok(spawn_fs_promise(
            agent,
            gc,
            move || open_file_with_opts(&path, opts),
            |agent, file, gc| {
                let obj = FsFile::from_file(file).into_embedder_object(agent, gc);
                Ok(Value::from(obj))
            },
        ))
    }

    /// Synchronously creates or truncates a file and opens it for reading and writing.
    #[native_fn(name = "createSync")]
    #[js(ts_return = "FsFile")]
    pub fn create_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
    ) -> Result<Value<'static>, JsError> {
        let opts = OpenOpts {
            read: true,
            write: true,
            create: true,
            truncate: true,
            ..Default::default()
        };
        let file = open_file_with_opts(&path, opts).map_err(|msg| io_error_js(agent, &msg, gc))?;
        let obj = FsFile::from_file(file).into_embedder_object(agent, gc);
        Ok(Value::from(obj))
    }

    /// Asynchronously creates or truncates a file and opens it for reading and writing.
    #[native_fn]
    #[js(ts_return = "Promise<FsFile>")]
    pub fn create(agent: &mut Agent, gc: &mut GcScope<'_, '_>, path: String) -> Value<'static> {
        let opts = OpenOpts {
            read: true,
            write: true,
            create: true,
            truncate: true,
            ..Default::default()
        };
        spawn_fs_promise(
            agent,
            gc,
            move || open_file_with_opts(&path, opts),
            |agent, file, gc| {
                let obj = FsFile::from_file(file).into_embedder_object(agent, gc);
                Ok(Value::from(obj))
            },
        )
    }

    /// Synchronously copies a file from `source` to `destination`.
    #[native_fn(name = "copyFileSync")]
    pub fn copy_file_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        source: String,
        destination: String,
    ) -> Result<(), JsError> {
        fs::copy(&source, &destination).map_err(|e| {
            io_error_js(
                agent,
                &io_error_message(&e, &format!("copyfile '{source}' -> '{destination}'")),
                gc,
            )
        })?;
        Ok(())
    }

    /// Asynchronously copies a file from `source` to `destination`.
    #[native_fn(name = "copyFile")]
    #[js(ts_return = "Promise<void>")]
    pub fn copy_file(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        source: String,
        destination: String,
    ) -> Value<'static> {
        spawn_fs_promise(
            agent,
            gc,
            move || {
                fs::copy(&source, &destination).map(|_| ()).map_err(|e| {
                    io_error_message(&e, &format!("copyfile '{source}' -> '{destination}'"))
                })
            },
            |_, (), _| Ok(Value::Undefined),
        )
    }

    /// Synchronously removes a file or directory.
    #[native_fn(name = "removeSync")]
    pub fn remove_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        #[js(ts_type = "RemoveOptions")] options: Option<Value<'static>>,
    ) -> Result<(), JsError> {
        let recursive = options
            .and_then(|v| Object::try_from(v).ok())
            .map(|o| read_bool_prop(agent, o, "recursive", gc))
            .unwrap_or(false);
        remove_path(&path, recursive).map_err(|msg| io_error_js(agent, &msg, gc))
    }

    /// Asynchronously removes a file or directory.
    #[native_fn]
    #[js(ts_return = "Promise<void>")]
    pub fn remove(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        #[js(ts_type = "RemoveOptions")] options: Option<Value<'static>>,
    ) -> Value<'static> {
        let recursive = options
            .and_then(|v| Object::try_from(v).ok())
            .map(|o| read_bool_prop(agent, o, "recursive", gc))
            .unwrap_or(false);
        spawn_fs_promise(
            agent,
            gc,
            move || remove_path(&path, recursive),
            |_, (), _| Ok(Value::Undefined),
        )
    }

    /// Synchronously removes a file or directory recursively.
    #[native_fn(name = "removeAllSync")]
    pub fn remove_all_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
    ) -> Result<(), JsError> {
        remove_path(&path, true).map_err(|msg| io_error_js(agent, &msg, gc))
    }

    /// Asynchronously removes a file or directory recursively.
    #[native_fn(name = "removeAll")]
    #[js(ts_return = "Promise<void>")]
    pub fn remove_all(agent: &mut Agent, gc: &mut GcScope<'_, '_>, path: String) -> Value<'static> {
        spawn_fs_promise(
            agent,
            gc,
            move || remove_path(&path, true),
            |_, (), _| Ok(Value::Undefined),
        )
    }

    /// Synchronously renames a file or directory.
    #[native_fn(name = "renameSync")]
    pub fn rename_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        old_path: String,
        new_path: String,
    ) -> Result<(), JsError> {
        fs::rename(&old_path, &new_path).map_err(|e| {
            io_error_js(
                agent,
                &io_error_message(&e, &format!("rename '{old_path}' -> '{new_path}'")),
                gc,
            )
        })
    }

    /// Asynchronously renames a file or directory.
    #[native_fn]
    #[js(ts_return = "Promise<void>")]
    pub fn rename(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        old_path: String,
        new_path: String,
    ) -> Value<'static> {
        spawn_fs_promise(
            agent,
            gc,
            move || {
                fs::rename(&old_path, &new_path).map_err(|e| {
                    io_error_message(&e, &format!("rename '{old_path}' -> '{new_path}'"))
                })
            },
            |_, (), _| Ok(Value::Undefined),
        )
    }

    /// Synchronously checks whether a path exists on the filesystem.
    #[native_fn(name = "existsSync")]
    pub fn exists_sync(path: String) -> bool {
        Path::new(&path).exists()
    }

    /// Asynchronously checks whether a path exists on the filesystem.
    #[native_fn]
    #[js(ts_return = "Promise<boolean>")]
    pub fn exists(agent: &mut Agent, gc: &mut GcScope<'_, '_>, path: String) -> Value<'static> {
        spawn_fs_promise(
            agent,
            gc,
            move || Ok(Path::new(&path).exists()),
            |_, found, _| Ok(Value::Boolean(found)),
        )
    }

    /// Synchronously truncates or extends a file to `len` bytes.
    #[native_fn(name = "truncateSync")]
    pub fn truncate_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        len: Option<f64>,
    ) -> Result<(), JsError> {
        let len = len.unwrap_or(0.0).max(0.0) as u64;
        OpenOptions::new()
            .write(true)
            .open(&path)
            .and_then(|f| f.set_len(len))
            .map_err(|e| {
                io_error_js(
                    agent,
                    &io_error_message(&e, &format!("truncate '{path}'")),
                    gc,
                )
            })
    }

    /// Asynchronously truncates or extends a file to `len` bytes.
    #[native_fn]
    #[js(ts_return = "Promise<void>")]
    pub fn truncate(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        len: Option<f64>,
    ) -> Value<'static> {
        let len = len.unwrap_or(0.0).max(0.0) as u64;
        spawn_fs_promise(
            agent,
            gc,
            move || {
                OpenOptions::new()
                    .write(true)
                    .open(&path)
                    .and_then(|f| f.set_len(len))
                    .map_err(|e| io_error_message(&e, &format!("truncate '{path}'")))
            },
            |_, (), _| Ok(Value::Undefined),
        )
    }

    /// Synchronously changes a file's permission bits.
    #[native_fn(name = "chmodSync")]
    pub fn chmod_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        mode: u32,
    ) -> Result<(), JsError> {
        chmod_path(&path, mode).map_err(|msg| io_error_js(agent, &msg, gc))
    }

    /// Asynchronously changes a file's permission bits.
    #[native_fn]
    #[js(ts_return = "Promise<void>")]
    pub fn chmod(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        mode: u32,
    ) -> Value<'static> {
        spawn_fs_promise(
            agent,
            gc,
            move || chmod_path(&path, mode),
            |_, (), _| Ok(Value::Undefined),
        )
    }

    /// Synchronously sets access and modification times for a path.
    #[native_fn(name = "utimeSync")]
    pub fn utime_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        #[js(ts_type = "number | Date")] atime: Value<'static>,
        #[js(ts_type = "number | Date")] mtime: Value<'static>,
    ) -> Result<(), JsError> {
        let atime = parse_epoch_time(agent, atime, "atime", gc)?;
        let mtime = parse_epoch_time(agent, mtime, "mtime", gc)?;
        let times = FileTimes::new().set_accessed(atime).set_modified(mtime);
        File::open(&path)
            .and_then(|f| f.set_times(times))
            .map_err(|e| io_error_js(agent, &io_error_message(&e, &format!("utime '{path}'")), gc))
    }

    /// Asynchronously sets access and modification times for a path.
    #[native_fn]
    #[js(ts_return = "Promise<void>")]
    pub fn utime(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        #[js(ts_type = "number | Date")] atime: Value<'static>,
        #[js(ts_type = "number | Date")] mtime: Value<'static>,
    ) -> Result<Value<'static>, JsError> {
        let atime = parse_epoch_time(agent, atime, "atime", gc)?;
        let mtime = parse_epoch_time(agent, mtime, "mtime", gc)?;
        Ok(spawn_fs_promise(
            agent,
            gc,
            move || {
                let times = FileTimes::new().set_accessed(atime).set_modified(mtime);
                File::open(&path)
                    .and_then(|f| f.set_times(times))
                    .map_err(|e| io_error_message(&e, &format!("utime '{path}'")))
            },
            |_, (), _| Ok(Value::Undefined),
        ))
    }

    /// Synchronously creates a symbolic link at `newpath` pointing to `oldpath`.
    #[native_fn(name = "symlinkSync")]
    pub fn symlink_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        oldpath: String,
        newpath: String,
        #[js(ts_type = "SymlinkOptions")] options: Option<Value<'static>>,
    ) -> Result<(), JsError> {
        let is_dir = parse_symlink_dir(agent, options, gc);
        symlink_path(&oldpath, &newpath, is_dir).map_err(|msg| io_error_js(agent, &msg, gc))
    }

    /// Asynchronously creates a symbolic link at `newpath` pointing to `oldpath`.
    #[native_fn]
    #[js(ts_return = "Promise<void>")]
    pub fn symlink(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        oldpath: String,
        newpath: String,
        #[js(ts_type = "SymlinkOptions")] options: Option<Value<'static>>,
    ) -> Value<'static> {
        let is_dir = parse_symlink_dir(agent, options, gc);
        spawn_fs_promise(
            agent,
            gc,
            move || symlink_path(&oldpath, &newpath, is_dir),
            |_, (), _| Ok(Value::Undefined),
        )
    }

    /// Synchronously reads the target of a symbolic link.
    #[native_fn(name = "readLinkSync")]
    pub fn read_link_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
    ) -> Result<String, JsError> {
        fs::read_link(&path)
            .map(|p| p.to_string_lossy().to_string())
            .map_err(|e| {
                io_error_js(
                    agent,
                    &io_error_message(&e, &format!("readlink '{path}'")),
                    gc,
                )
            })
    }

    /// Asynchronously reads the target of a symbolic link.
    #[native_fn(name = "readLink")]
    #[js(ts_return = "Promise<string>")]
    pub fn read_link(agent: &mut Agent, gc: &mut GcScope<'_, '_>, path: String) -> Value<'static> {
        spawn_fs_promise(
            agent,
            gc,
            move || {
                fs::read_link(&path)
                    .map(|p| p.to_string_lossy().to_string())
                    .map_err(|e| io_error_message(&e, &format!("readlink '{path}'")))
            },
            |agent, target, gc| Ok(Value::from_string(agent, target, gc.nogc()).unbind()),
        )
    }

    /// Synchronously resolves the canonical absolute path with symlinks expanded.
    #[native_fn(name = "realPathSync")]
    pub fn real_path_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
    ) -> Result<String, JsError> {
        fs::canonicalize(&path)
            .map(|p| p.to_string_lossy().to_string())
            .map_err(|e| {
                io_error_js(
                    agent,
                    &io_error_message(&e, &format!("realpath '{path}'")),
                    gc,
                )
            })
    }

    /// Asynchronously resolves the canonical absolute path with symlinks expanded.
    #[native_fn(name = "realPath")]
    #[js(ts_return = "Promise<string>")]
    pub fn real_path(agent: &mut Agent, gc: &mut GcScope<'_, '_>, path: String) -> Value<'static> {
        spawn_fs_promise(
            agent,
            gc,
            move || {
                fs::canonicalize(&path)
                    .map(|p| p.to_string_lossy().to_string())
                    .map_err(|e| io_error_message(&e, &format!("realpath '{path}'")))
            },
            |agent, real, gc| Ok(Value::from_string(agent, real, gc.nogc()).unbind()),
        )
    }

    /// Synchronously creates a directory.
    #[native_fn(name = "mkdirSync")]
    pub fn mkdir_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        #[js(ts_type = "MkdirOptions")] options: Option<Value<'static>>,
    ) -> Result<(), JsError> {
        let (recursive, mode) = parse_mkdir_opts(agent, options, gc);
        mkdir_path(&path, recursive, mode).map_err(|msg| io_error_js(agent, &msg, gc))
    }

    /// Asynchronously creates a directory.
    #[native_fn]
    #[js(ts_return = "Promise<void>")]
    pub fn mkdir(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
        #[js(ts_type = "MkdirOptions")] options: Option<Value<'static>>,
    ) -> Value<'static> {
        let (recursive, mode) = parse_mkdir_opts(agent, options, gc);
        spawn_fs_promise(
            agent,
            gc,
            move || mkdir_path(&path, recursive, mode),
            |_, (), _| Ok(Value::Undefined),
        )
    }

    /// Synchronously creates a directory and all missing parent directories.
    #[native_fn(name = "mkdirAllSync")]
    pub fn mkdir_all_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
    ) -> Result<(), JsError> {
        mkdir_path(&path, true, None).map_err(|msg| io_error_js(agent, &msg, gc))
    }

    /// Asynchronously creates a directory and all missing parent directories.
    #[native_fn(name = "mkdirAll")]
    #[js(ts_return = "Promise<void>")]
    pub fn mkdir_all(agent: &mut Agent, gc: &mut GcScope<'_, '_>, path: String) -> Value<'static> {
        spawn_fs_promise(
            agent,
            gc,
            move || mkdir_path(&path, true, None),
            |_, (), _| Ok(Value::Undefined),
        )
    }

    /// Synchronously lists the entries of a directory.
    #[native_fn(name = "readDirSync")]
    #[js(ts_return = "DirEntry[]")]
    pub fn read_dir_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
    ) -> Result<Value<'static>, JsError> {
        let entries = read_dir_entries(&path).map_err(|msg| io_error_js(agent, &msg, gc))?;
        let mut js_entries = Vec::with_capacity(entries.len());
        for entry in &entries {
            js_entries.push(dir_entry_to_js(agent, entry, gc));
        }
        let arr = Array::from_slice(agent, &js_entries, gc.nogc()).unbind();
        Ok(Value::from(arr))
    }

    /// Returns an async iterable over the entries of a directory.
    #[native_fn(name = "readDir")]
    #[js(ts_return = "AsyncIterable<DirEntry>")]
    pub fn read_dir(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
    ) -> Result<Value<'static>, JsError> {
        let iter_obj = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
        let iter_scoped = iter_obj.scope(agent, gc.nogc());

        define_symbol_method(
            agent,
            iter_scoped.get(agent),
            WellKnownSymbols::AsyncIterator,
            "[Symbol.asyncIterator]",
            async_iter_self,
            0,
            gc,
        )
        .map_err(|_| JsError::error("Failed to define Symbol.asyncIterator"))?;

        let state = ReadDirState {
            path,
            entries: Arc::new(Mutex::new(None)),
        };
        let next_fn = create_closure(agent, "next", 0, read_dir_next, state, gc)
            .map_err(|_| JsError::error("Failed to create next closure"))?;

        define_value_property(agent, iter_scoped.get(agent), "next", next_fn, true, gc)
            .map_err(|_| JsError::error("Failed to define next"))?;

        Ok(Value::from(iter_scoped.get(agent)).unbind())
    }

    /// Synchronously returns metadata for a path, following symlinks.
    #[native_fn(name = "statSync")]
    #[js(ts_return = "FileInfo")]
    pub fn stat_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
    ) -> Result<Value<'static>, JsError> {
        let meta = fs::metadata(&path).map_err(|e| {
            io_error_js(agent, &io_error_message(&e, &format!("stat '{path}'")), gc)
        })?;
        Ok(metadata_to_js(agent, &meta, gc))
    }

    /// Asynchronously returns metadata for a path, following symlinks.
    #[native_fn]
    #[js(ts_return = "Promise<FileInfo>")]
    pub fn stat(agent: &mut Agent, gc: &mut GcScope<'_, '_>, path: String) -> Value<'static> {
        spawn_fs_promise(
            agent,
            gc,
            move || {
                fs::metadata(&path).map_err(|e| io_error_message(&e, &format!("stat '{path}'")))
            },
            |agent, meta, gc| Ok(metadata_to_js(agent, &meta, gc)),
        )
    }

    /// Synchronously returns metadata for a path without following symlinks.
    #[native_fn(name = "lstatSync")]
    #[js(ts_return = "FileInfo")]
    pub fn lstat_sync(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        path: String,
    ) -> Result<Value<'static>, JsError> {
        let meta = fs::symlink_metadata(&path).map_err(|e| {
            io_error_js(agent, &io_error_message(&e, &format!("lstat '{path}'")), gc)
        })?;
        Ok(metadata_to_js(agent, &meta, gc))
    }

    /// Asynchronously returns metadata for a path without following symlinks.
    #[native_fn]
    #[js(ts_return = "Promise<FileInfo>")]
    pub fn lstat(agent: &mut Agent, gc: &mut GcScope<'_, '_>, path: String) -> Value<'static> {
        spawn_fs_promise(
            agent,
            gc,
            move || {
                fs::symlink_metadata(&path)
                    .map_err(|e| io_error_message(&e, &format!("lstat '{path}'")))
            },
            |agent, meta, gc| Ok(metadata_to_js(agent, &meta, gc)),
        )
    }
}

fn remove_path(path: &str, recursive: bool) -> Result<(), String> {
    let context = format!("remove '{path}'");
    let metadata = fs::symlink_metadata(path).map_err(|e| io_error_message(&e, &context))?;
    let result = if metadata.is_dir() {
        if recursive {
            fs::remove_dir_all(path)
        } else {
            fs::remove_dir(path)
        }
    } else {
        fs::remove_file(path)
    };
    result.map_err(|e| io_error_message(&e, &context))
}

fn chmod_path(path: &str, mode: u32) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode))
            .map_err(|e| io_error_message(&e, &format!("chmod '{path}'")))
    }
    #[cfg(not(unix))]
    {
        let _ = (path, mode);
        Err("NotSupported: chmod is not supported on this platform".to_string())
    }
}

fn parse_symlink_dir(
    agent: &mut Agent,
    options: Option<Value<'static>>,
    gc: &mut GcScope<'_, '_>,
) -> bool {
    let Some(val) = options else {
        return false;
    };
    let Ok(obj) = Object::try_from(val) else {
        return false;
    };
    let ty = read_prop_val(agent, obj, "type", gc);
    ty.is_string()
        && ty
            .to_string(agent, gc.reborrow())
            .unbind()
            .ok()
            .and_then(|s| s.as_str(agent).map(|s| s == "dir"))
            .unwrap_or(false)
}

fn symlink_path(oldpath: &str, newpath: &str, is_dir: bool) -> Result<(), String> {
    let context = format!("symlink '{oldpath}' -> '{newpath}'");
    #[cfg(unix)]
    {
        let _ = is_dir;
        std::os::unix::fs::symlink(oldpath, newpath).map_err(|e| io_error_message(&e, &context))
    }
    #[cfg(windows)]
    {
        let result = if is_dir {
            std::os::windows::fs::symlink_dir(oldpath, newpath)
        } else {
            std::os::windows::fs::symlink_file(oldpath, newpath)
        };
        result.map_err(|e| io_error_message(&e, &context))
    }
}

fn parse_mkdir_opts(
    agent: &mut Agent,
    options: Option<Value<'static>>,
    gc: &mut GcScope<'_, '_>,
) -> (bool, Option<u32>) {
    let Some(val) = options else {
        return (false, None);
    };
    let Ok(obj) = Object::try_from(val) else {
        return (false, None);
    };
    let scoped = obj.scope(agent, gc.nogc());
    let recursive = read_bool_prop(agent, scoped.get(agent), "recursive", gc);
    let mode = read_u32_prop(agent, scoped.get(agent), "mode", gc);
    (recursive, mode)
}

fn mkdir_path(path: &str, recursive: bool, mode: Option<u32>) -> Result<(), String> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(recursive);
    #[cfg(unix)]
    if let Some(m) = mode {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(m);
    }
    #[cfg(not(unix))]
    let _ = mode;
    builder
        .create(path)
        .map_err(|e| io_error_message(&e, &format!("mkdir '{path}'")))
}

fn init_fs_module(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<Vec<(&'static str, Value<'static>)>> {
    let mut exports = fs_module::init_native_module(agent, gc)?;
    let seek_mode = build_seek_mode(agent, gc)?;
    exports.push(("SeekMode", seek_mode));
    let errors_obj = get_or_init_io_errors(agent, gc)?;
    exports.push(("errors", Value::from(errors_obj)));
    Ok(exports)
}

#[derive(Default)]
pub struct FsExt;

impl FsExt {
    pub fn new_extension() -> Extension {
        Extension {
            id: "andromeda:fs",
            dependencies: &[],
            ops: vec![],
            storage: None,
            files: vec![],
            modules: const { &[ExtensionModule::native("andromeda:fs", init_fs_module)] },
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    #[test]
    fn syncs_generated_dts() {
        let dts_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/fs.d.ts");
        let generated = crate::fs_module::DTS;
        if std::fs::read_to_string(&dts_path).ok().as_deref() != Some(generated) {
            std::fs::write(&dts_path, generated).expect("write fs.d.ts");
        }
        assert!(generated.contains("declare module \"andromeda:fs\""));
        assert!(generated.contains("export class FsFile"));
        assert!(generated.contains("export function statSync"));
    }
}
