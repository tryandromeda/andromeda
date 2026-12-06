// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unified filesystem extension behind Andromeda's sync and async fs APIs.
//! `fs_op` runs an op on a blocking thread and `fs_op_sync` runs it in place.

use std::{
    fs::{self, File, FileTimes, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use andromeda_core::{
    Extension, ExtensionModule, ExtensionOp, HostData, MacroTask, OpsStorage, Rid,
    SyncResourceTable,
};
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, ExceptionType, JsResult, PromiseCapability, Value,
        uint8_array_copy_to_vec, uint8_array_from_slice,
    },
    engine::{Bindable, GcScope, Global},
};
use serde::Deserialize;

use super::io_error::io_error_message;
use crate::RuntimeMacroTask;

/// An open file. `None` once closed, so a closed handle reports BadResource.
type FileResource = Arc<Mutex<Option<File>>>;

#[derive(Clone, Default)]
struct FsResources {
    files: SyncResourceTable<FileResource>,
}

enum Arg {
    Text(String),
    Bytes(Vec<u8>),
}

enum Out {
    Text(String),
    Bytes(Vec<u8>),
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct OpenOptionsJson {
    #[serde(default)]
    read: bool,
    #[serde(default)]
    write: bool,
    #[serde(default)]
    append: bool,
    #[serde(default)]
    truncate: bool,
    #[serde(default)]
    create: bool,
    #[serde(default)]
    create_new: bool,
    #[cfg_attr(not(unix), allow(dead_code))]
    mode: Option<u32>,
}

fn text(args: &[Arg], index: usize) -> &str {
    match args.get(index) {
        Some(Arg::Text(text)) => text,
        _ => "",
    }
}

fn number<T: std::str::FromStr>(args: &[Arg], index: usize, what: &str) -> Result<T, String> {
    text(args, index)
        .parse()
        .map_err(|_| format!("TypeError: {what} must be a number"))
}

fn file(files: &SyncResourceTable<FileResource>, args: &[Arg]) -> Result<FileResource, String> {
    let rid: u32 = number(args, 0, "rid")?;
    files
        .get(Rid::from_index(rid))
        .ok_or_else(|| "BadResource: Bad resource ID".to_string())
}

/// Run `f` on the open file, or report BadResource if it was closed.
fn with_file<T>(
    files: &SyncResourceTable<FileResource>,
    args: &[Arg],
    f: impl FnOnce(&mut File) -> std::io::Result<T>,
    context: &str,
) -> Result<T, String> {
    let resource = file(files, args)?;
    let mut guard = resource.lock().unwrap();
    let file = guard.as_mut().ok_or("BadResource: Bad resource ID")?;
    f(file).map_err(|e| io_error_message(&e, context))
}

fn millis(time: std::io::Result<SystemTime>) -> String {
    time.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or("null".to_string(), |d| {
            (d.as_secs_f64() * 1000.0).floor().to_string()
        })
}

/// A `FileInfo` as JSON, with times in epoch milliseconds. Missing fields are null.
fn file_info_json(metadata: &fs::Metadata) -> String {
    let file_type = metadata.file_type();
    #[cfg(unix)]
    let unix = {
        use std::os::unix::fs::{FileTypeExt, MetadataExt};
        format!(
            "\"dev\":{},\"ino\":{},\"mode\":{},\"nlink\":{},\"uid\":{},\"gid\":{},\"rdev\":{},\"blksize\":{},\"blocks\":{},\"ctime\":{},\"isBlockDevice\":{},\"isCharDevice\":{},\"isFifo\":{},\"isSocket\":{}",
            metadata.dev(),
            metadata.ino(),
            metadata.mode(),
            metadata.nlink(),
            metadata.uid(),
            metadata.gid(),
            metadata.rdev(),
            metadata.blksize(),
            metadata.blocks(),
            (metadata.ctime() as f64 * 1000.0 + metadata.ctime_nsec() as f64 / 1_000_000.0).floor(),
            file_type.is_block_device(),
            file_type.is_char_device(),
            file_type.is_fifo(),
            file_type.is_socket(),
        )
    };
    #[cfg(not(unix))]
    let unix = "\"dev\":0,\"ino\":null,\"mode\":null,\"nlink\":null,\"uid\":null,\"gid\":null,\"rdev\":null,\"blksize\":null,\"blocks\":null,\"ctime\":null,\"isBlockDevice\":null,\"isCharDevice\":null,\"isFifo\":null,\"isSocket\":null".to_string();
    format!(
        "{{\"isFile\":{},\"isDirectory\":{},\"isSymlink\":{},\"size\":{},\"mtime\":{},\"atime\":{},\"birthtime\":{},{unix}}}",
        file_type.is_file(),
        file_type.is_dir(),
        file_type.is_symlink(),
        metadata.len(),
        millis(metadata.modified()),
        millis(metadata.accessed()),
        millis(metadata.created()),
    )
}

/// Seconds since the epoch (fractional allowed) to SystemTime.
fn time_arg(args: &[Arg], index: usize, what: &str) -> Result<SystemTime, String> {
    let seconds: f64 = number(args, index, what)?;
    if !seconds.is_finite() || seconds < 0.0 {
        return Err(format!(
            "TypeError: {what} must be a non-negative number of seconds"
        ));
    }
    Ok(UNIX_EPOCH + Duration::from_secs_f64(seconds))
}

fn json_string(value: &str) -> String {
    serde_json::Value::String(value.to_string()).to_string()
}

fn run(op: &str, args: &[Arg], files: &SyncResourceTable<FileResource>) -> Result<Out, String> {
    let path = text(args, 0);
    let ok = || Ok(Out::Text(String::new()));
    match op {
        "readTextFile" => {
            let content = fs::read_to_string(path)
                .map_err(|e| io_error_message(&e, &format!("readtextfile '{path}'")))?;
            Ok(Out::Text(content))
        }
        "writeTextFile" => {
            let data = text(args, 1);
            fs::write(path, data)
                .map_err(|e| io_error_message(&e, &format!("writetextfile '{path}'")))?;
            ok()
        }
        "readFile" => {
            let bytes =
                fs::read(path).map_err(|e| io_error_message(&e, &format!("readfile '{path}'")))?;
            Ok(Out::Bytes(bytes))
        }
        "writeFile" => {
            let Some(Arg::Bytes(data)) = args.get(1) else {
                return Err("TypeError: writeFile expects a Uint8Array".to_string());
            };
            fs::write(path, data)
                .map_err(|e| io_error_message(&e, &format!("writefile '{path}'")))?;
            ok()
        }
        "copyFile" => {
            let to = text(args, 1);
            fs::copy(path, to)
                .map_err(|e| io_error_message(&e, &format!("copyfile '{path}' -> '{to}'")))?;
            ok()
        }
        "exists" => {
            let found = Path::new(path).exists();
            Ok(Out::Text(if found { "true" } else { "false" }.to_string()))
        }
        "open" => {
            let options: OpenOptionsJson = serde_json::from_str(text(args, 1))
                .map_err(|e| format!("TypeError: invalid open options: {e}"))?;
            if !options.read && !options.write && !options.append {
                return Err("Error: 'options' requires at least one option to be true".to_string());
            }
            if (options.create || options.create_new || options.truncate)
                && !options.write
                && !options.append
            {
                return Err(
                    "TypeError: 'create', 'createNew' and 'truncate' need 'write' or 'append'"
                        .to_string(),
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
            let file = open
                .open(path)
                .map_err(|e| io_error_message(&e, &format!("open '{path}'")))?;
            let rid = files.push(Arc::new(Mutex::new(Some(file))));
            Ok(Out::Text(rid.index().to_string()))
        }
        "read" => {
            let size: usize = number(args, 1, "size")?;
            let mut buffer = vec![0u8; size.min(16 << 20)];
            let n = with_file(files, args, |f| f.read(&mut buffer), "read")?;
            buffer.truncate(n);
            Ok(Out::Bytes(buffer))
        }
        "write" => {
            let Some(Arg::Bytes(data)) = args.get(1) else {
                return Err("TypeError: write expects a Uint8Array".to_string());
            };
            let n = with_file(files, args, |f| f.write(data), "write")?;
            Ok(Out::Text(n.to_string()))
        }
        "seek" => {
            let offset: i64 = number(args, 1, "offset")?;
            let whence: u8 = number(args, 2, "whence")?;
            let from = match whence {
                0 => SeekFrom::Start(
                    u64::try_from(offset).map_err(|_| "TypeError: negative offset from start")?,
                ),
                1 => SeekFrom::Current(offset),
                2 => SeekFrom::End(offset),
                _ => return Err(format!("TypeError: Invalid seek mode: {whence}")),
            };
            let position = with_file(files, args, |f| f.seek(from), "seek")?;
            Ok(Out::Text(position.to_string()))
        }
        "fstat" => {
            let metadata = with_file(files, args, |f| f.metadata(), "fstat")?;
            Ok(Out::Text(file_info_json(&metadata)))
        }
        "ftruncate" => {
            let len: u64 = number(args, 1, "len")?;
            with_file(files, args, |f| f.set_len(len), "ftruncate")?;
            ok()
        }
        "fsync" => {
            with_file(files, args, |f| f.sync_all(), "fsync")?;
            ok()
        }
        "fdatasync" => {
            with_file(files, args, |f| f.sync_data(), "fdatasync")?;
            ok()
        }
        "futime" => {
            let times = FileTimes::new()
                .set_accessed(time_arg(args, 1, "atime")?)
                .set_modified(time_arg(args, 2, "mtime")?);
            with_file(files, args, |f| f.set_times(times), "futime")?;
            ok()
        }
        "close" => {
            let rid: u32 = number(args, 0, "rid")?;
            let resource = files
                .remove(Rid::from_index(rid))
                .ok_or("BadResource: Bad resource ID")?;
            resource.lock().unwrap().take();
            ok()
        }
        "stat" | "lstat" => {
            let metadata = if op == "stat" {
                fs::metadata(path)
            } else {
                fs::symlink_metadata(path)
            };
            let metadata = metadata.map_err(|e| io_error_message(&e, &format!("{op} '{path}'")))?;
            Ok(Out::Text(file_info_json(&metadata)))
        }
        "readDir" => {
            let context = format!("readdir '{path}'");
            let mut entries = Vec::new();
            for entry in fs::read_dir(path).map_err(|e| io_error_message(&e, &context))? {
                let entry = entry.map_err(|e| io_error_message(&e, &context))?;
                let file_type = entry
                    .file_type()
                    .map_err(|e| io_error_message(&e, &context))?;
                entries.push(format!(
                    "{{\"name\":{},\"isFile\":{},\"isDirectory\":{},\"isSymlink\":{}}}",
                    json_string(&entry.file_name().to_string_lossy()),
                    file_type.is_file(),
                    file_type.is_dir(),
                    file_type.is_symlink(),
                ));
            }
            Ok(Out::Text(format!("[{}]", entries.join(","))))
        }
        "mkdir" => {
            let mut builder = fs::DirBuilder::new();
            builder.recursive(text(args, 1) == "true");
            #[cfg(unix)]
            if let Ok(mode) = text(args, 2).parse::<u32>() {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(mode);
            }
            builder
                .create(path)
                .map_err(|e| io_error_message(&e, &format!("mkdir '{path}'")))?;
            ok()
        }
        "remove" => {
            let context = format!("remove '{path}'");
            let metadata =
                fs::symlink_metadata(path).map_err(|e| io_error_message(&e, &context))?;
            let result = if metadata.is_dir() {
                if text(args, 1) == "true" {
                    fs::remove_dir_all(path)
                } else {
                    fs::remove_dir(path)
                }
            } else {
                fs::remove_file(path)
            };
            result.map_err(|e| io_error_message(&e, &context))?;
            ok()
        }
        "rename" => {
            let to = text(args, 1);
            fs::rename(path, to)
                .map_err(|e| io_error_message(&e, &format!("rename '{path}' -> '{to}'")))?;
            ok()
        }
        "chmod" => {
            let mode: u32 = number(args, 1, "mode")?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(path, fs::Permissions::from_mode(mode))
                    .map_err(|e| io_error_message(&e, &format!("chmod '{path}'")))?;
                ok()
            }
            #[cfg(not(unix))]
            {
                let _ = mode;
                Err("NotSupported: chmod is not supported on this platform".to_string())
            }
        }
        "utime" => {
            let times = FileTimes::new()
                .set_accessed(time_arg(args, 1, "atime")?)
                .set_modified(time_arg(args, 2, "mtime")?);
            let context = format!("utime '{path}'");
            // A read handle is enough to set times, and works for directories too.
            File::open(path)
                .and_then(|f| f.set_times(times))
                .map_err(|e| io_error_message(&e, &context))?;
            ok()
        }
        "symlink" => {
            let link = text(args, 1);
            let context = format!("symlink '{path}' -> '{link}'");
            #[cfg(unix)]
            std::os::unix::fs::symlink(path, link).map_err(|e| io_error_message(&e, &context))?;
            #[cfg(windows)]
            {
                let result = if text(args, 2) == "dir" {
                    std::os::windows::fs::symlink_dir(path, link)
                } else {
                    std::os::windows::fs::symlink_file(path, link)
                };
                result.map_err(|e| io_error_message(&e, &context))?;
            }
            ok()
        }
        "readLink" => {
            let target = fs::read_link(path)
                .map_err(|e| io_error_message(&e, &format!("readlink '{path}'")))?;
            Ok(Out::Text(target.to_string_lossy().to_string()))
        }
        "realPath" => {
            let real = fs::canonicalize(path)
                .map_err(|e| io_error_message(&e, &format!("realpath '{path}'")))?;
            Ok(Out::Text(real.to_string_lossy().to_string()))
        }
        "truncate" => {
            let len: u64 = number(args, 1, "len")?;
            OpenOptions::new()
                .write(true)
                .open(path)
                .and_then(|f| f.set_len(len))
                .map_err(|e| io_error_message(&e, &format!("truncate '{path}'")))?;
            ok()
        }
        other => Err(format!("TypeError: unknown filesystem operation '{other}'")),
    }
}

#[derive(Default)]
pub struct FsExt;

impl FsExt {
    pub fn new_extension() -> Extension {
        Extension {
            modules: const {
                &[
                    ExtensionModule::new("andromeda:fs", include_str!("./fs.ts")),
                    crate::ext::io_error::IO_MODULE,
                ]
            },
            name: "fs",
            ops: vec![
                ExtensionOp::new("fs_op", Self::fs_op, 5, false),
                ExtensionOp::new("fs_op_sync", Self::fs_op_sync, 5, false),
            ],
            storage: Some(Box::new(|storage: &mut OpsStorage| {
                storage.insert(FsResources::default());
            })),
            files: vec![],
        }
    }

    fn files(agent: &Agent) -> SyncResourceTable<FileResource> {
        let host_data: &HostData<RuntimeMacroTask> = agent.get_host_data().downcast_ref().unwrap();
        host_data
            .storage
            .borrow()
            .get::<FsResources>()
            .expect("fs extension storage")
            .files
            .clone()
    }

    /// Collect the op name and arguments. Uint8Arrays stay bytes and anything else becomes text.
    fn collect(
        agent: &mut Agent,
        args: &ArgumentsList,
        mut gc: GcScope,
    ) -> JsResult<'static, (String, Vec<Arg>)> {
        let mut values = Vec::new();
        for index in 0..args.len() {
            let value = args.get(index);
            if let Value::Uint8Array(array) = value {
                values.push(Arg::Bytes(uint8_array_copy_to_vec(agent, array)));
            } else {
                let text = value.to_string(agent, gc.reborrow()).unbind()?;
                values.push(Arg::Text(text.as_str(agent).unwrap_or("").to_string()));
            }
        }
        let op = match values.first() {
            Some(Arg::Text(op)) => op.clone(),
            _ => String::new(),
        };
        Ok((op, values.into_iter().skip(1).collect()))
    }

    fn fs_op<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let (op, values) = Self::collect(agent, &args, gc.reborrow())?;
        let files = Self::files(agent);
        let capability = PromiseCapability::new(agent, gc.nogc());
        let root = Global::new(agent, Value::from(capability.promise()).unbind());
        let host_data: &HostData<RuntimeMacroTask> = agent.get_host_data().downcast_ref().unwrap();
        let tx = host_data.macro_task_tx();
        host_data.spawn_macro_task(async move {
            // Filesystem calls block, so use tokio's blocking pool.
            let result = tokio::task::spawn_blocking(move || run(&op, &values, &files))
                .await
                .unwrap_or_else(|e| Err(format!("Error: filesystem task failed: {e}")));
            let task = match result {
                Ok(Out::Text(text)) => RuntimeMacroTask::ResolvePromiseWithString(root, text),
                Ok(Out::Bytes(bytes)) => {
                    RuntimeMacroTask::ResolvePromiseWithUint8Array(root, bytes)
                }
                Err(message) => RuntimeMacroTask::RejectPromise(root, message),
            };
            let _ = tx.send(MacroTask::User(task));
        });
        Ok(Value::Promise(capability.promise()).unbind())
    }

    fn fs_op_sync<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let (op, values) = Self::collect(agent, &args, gc.reborrow())?;
        let files = Self::files(agent);
        match run(&op, &values, &files) {
            Ok(Out::Text(text)) => Ok(Value::from_string(agent, text, gc.nogc()).unbind()),
            Ok(Out::Bytes(bytes)) => {
                let array = uint8_array_from_slice(agent, &bytes, gc.nogc()).unbind()?;
                Ok(Value::from(array).unbind())
            }
            Err(message) => {
                Err(agent.throw_exception(ExceptionType::Error, message, gc.into_nogc()))
            }
        }
    }
}
