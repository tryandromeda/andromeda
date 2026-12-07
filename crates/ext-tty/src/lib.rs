// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Terminal access behind `andromeda:tty`.

#[cfg(not(unix))]
use std::io::Read;
use std::io::{IsTerminal, Write};
use std::sync::atomic::{AtomicU64, Ordering};

use andromeda_core::{Extension, ExtensionHostData, ExtensionModule, RuntimeResult};
use andromeda_native::{define_method, define_value_property, prelude::*};
use nova_vm::{
    ecmascript::{
        Agent, InternalMethods, Number, Object, OrdinaryObject, PromiseCapability, PropertyKey,
        TypedArray, Value, uint8_array_copy_to_vec,
    },
    engine::{Bindable, GcScope, Global, Scopable},
};

static CANCEL_GENERATION: AtomicU64 = AtomicU64::new(0);

#[cfg(unix)]
fn read_stdin(size: usize, generation: u64) -> std::io::Result<Vec<u8>> {
    loop {
        if CANCEL_GENERATION.load(Ordering::SeqCst) != generation {
            return Ok(Vec::new());
        }
        let mut fds = libc::pollfd {
            fd: libc::STDIN_FILENO,
            events: libc::POLLIN,
            revents: 0,
        };
        let ready = unsafe { libc::poll(&mut fds, 1, 50) };
        if ready < 0 {
            let error = std::io::Error::last_os_error();
            if error.kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            return Err(error);
        }
        if ready == 0 {
            continue;
        }
        let mut buffer = vec![0u8; size];
        let n = unsafe { libc::read(libc::STDIN_FILENO, buffer.as_mut_ptr().cast(), size) };
        if n < 0 {
            let error = std::io::Error::last_os_error();
            if error.kind() == std::io::ErrorKind::Interrupted
                || error.kind() == std::io::ErrorKind::WouldBlock
            {
                continue;
            }
            return Err(error);
        }
        buffer.truncate(n as usize);
        return Ok(buffer);
    }
}

#[cfg(not(unix))]
fn read_stdin(size: usize, _generation: u64) -> std::io::Result<Vec<u8>> {
    let mut buffer = vec![0u8; size];
    let n = std::io::stdin().lock().read(&mut buffer)?;
    buffer.truncate(n);
    Ok(buffer)
}

#[cfg(unix)]
mod raw {
    use std::sync::Mutex;

    static ORIGINAL: Mutex<Option<libc::termios>> = Mutex::new(None);
    static ATEXIT: std::sync::Once = std::sync::Once::new();
    pub static EXIT_SEQUENCE: Mutex<Vec<u8>> = Mutex::new(Vec::new());

    extern "C" fn restore_at_exit() {
        if let Ok(sequence) = EXIT_SEQUENCE.lock()
            && !sequence.is_empty()
        {
            use std::io::Write;
            let mut out = std::io::stdout();
            let _ = out.write_all(&sequence);
            let _ = out.flush();
        }
        let _ = set_raw(false, false);
    }

    pub fn set_raw(enabled: bool, cbreak: bool) -> std::io::Result<()> {
        let fd = libc::STDIN_FILENO;
        let mut original = ORIGINAL.lock().unwrap();
        if !enabled {
            if let Some(saved) = original.as_ref()
                && unsafe { libc::tcsetattr(fd, libc::TCSADRAIN, saved) } != 0
            {
                return Err(std::io::Error::last_os_error());
            }
            return Ok(());
        }
        let mut termios: libc::termios = unsafe { std::mem::zeroed() };
        if unsafe { libc::tcgetattr(fd, &mut termios) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        if original.is_none() {
            *original = Some(termios);
            ATEXIT.call_once(|| unsafe {
                libc::atexit(restore_at_exit);
            });
        }
        let mut raw = termios;
        raw.c_iflag &= !(libc::IGNBRK
            | libc::BRKINT
            | libc::PARMRK
            | libc::ISTRIP
            | libc::INLCR
            | libc::IGNCR
            | libc::ICRNL
            | libc::IXON);
        raw.c_oflag &= !libc::OPOST;
        raw.c_lflag &= !(libc::ECHO | libc::ECHONL | libc::ICANON | libc::IEXTEN);
        if !cbreak {
            raw.c_lflag &= !libc::ISIG;
        }
        raw.c_cflag &= !(libc::CSIZE | libc::PARENB);
        raw.c_cflag |= libc::CS8;
        raw.c_cc[libc::VMIN] = 1;
        raw.c_cc[libc::VTIME] = 0;
        if unsafe { libc::tcsetattr(fd, libc::TCSADRAIN, &raw) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }

    pub fn console_size() -> std::io::Result<(u16, u16)> {
        let mut size: libc::winsize = unsafe { std::mem::zeroed() };
        for fd in [libc::STDOUT_FILENO, libc::STDIN_FILENO, libc::STDERR_FILENO] {
            if unsafe { libc::ioctl(fd, libc::TIOCGWINSZ, &mut size) } == 0
                && size.ws_col > 0
                && size.ws_row > 0
            {
                return Ok((size.ws_col, size.ws_row));
            }
        }
        Err(std::io::Error::last_os_error())
    }
}

fn write_to_fd(agent: &Agent, fd: i32, msg: Value<'static>) -> Result<u32, JsError> {
    let data = match msg {
        Value::Uint8Array(array) => uint8_array_copy_to_vec(agent, array),
        Value::String(text) => nova_vm::ecmascript::String::from(text)
            .to_string_lossy(agent)
            .into_owned()
            .into_bytes(),
        Value::SmallString(text) => text.to_string_lossy().into_owned().into_bytes(),
        _ => return Err(JsError::type_error("write expects a string or Uint8Array")),
    };
    let result = if fd == 2 {
        let mut err = std::io::stderr().lock();
        err.write_all(&data).and_then(|_| err.flush())
    } else {
        let mut out = std::io::stdout().lock();
        out.write_all(&data).and_then(|_| out.flush())
    };
    result
        .map(|()| data.len() as u32)
        .map_err(|e| JsError::error(andromeda_ext_io::io_error_message(&e, "write")))
}

#[native_fn]
fn stdin_read_line() -> Result<String, JsError> {
    let mut input = String::new();
    std::io::stdin()
        .read_line(&mut input)
        .map_err(|e| JsError::error(andromeda_ext_io::io_error_message(&e, "read line")))?;
    Ok(input.trim_end_matches(['\r', '\n']).to_owned())
}

#[native_fn]
fn stdin_read(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
    buf: Value<'static>,
) -> Result<Value<'static>, JsError> {
    let Ok(ta) = TypedArray::try_from(buf) else {
        return Err(JsError::type_error("stdin.read expects a Uint8Array"));
    };
    let ab = ta.get_viewed_array_buffer(agent);
    let offset = ta.byte_offset(agent);
    let max_len = ab.as_slice(agent).len().saturating_sub(offset);

    let capability = PromiseCapability::new(agent, gc.nogc()).unbind();
    let promise = capability.promise();
    if max_len == 0 {
        let zero = Value::from(Number::from_i64(agent, 0, gc.nogc())).unbind();
        capability.resolve(agent, zero, gc.reborrow());
        return Ok(Value::Promise(promise));
    }

    let promise_root = Global::new(agent, Value::from(promise));
    let buf_root = Global::new(agent, buf);
    let host_data = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap();
    let proxy = host_data.event_loop_proxy();
    let generation = CANCEL_GENERATION.load(Ordering::SeqCst);
    let read_size = max_len.clamp(1, 1 << 20);

    host_data.spawn_macro_task(async move {
        let (done_tx, done_rx) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || {
            let _ = done_tx.send(read_stdin(read_size, generation));
        });
        let result = done_rx
            .await
            .map_err(|e| format!("stdin read failed {e}"))
            .and_then(|r| r.map_err(|e| andromeda_ext_io::io_error_message(&e, "read stdin")));
        let _ = proxy.post(move |ctx| {
            ctx.agent.run_in_realm(ctx.realm_root, |agent, gc| {
                let buf_val = buf_root.take(agent);
                let Value::Promise(promise) = promise_root.take(agent) else {
                    return;
                };
                let cap = PromiseCapability::from_promise(promise, false);
                match result {
                    Ok(bytes) if bytes.is_empty() => {
                        cap.resolve(agent, Value::Null, gc);
                    }
                    Ok(bytes) => {
                        let count = bytes.len();
                        if let Ok(ta) = TypedArray::try_from(buf_val) {
                            let ab = ta.get_viewed_array_buffer(agent).unbind();
                            let off = ta.byte_offset(agent);
                            let dest = &mut ab.as_mut_slice(agent)[off..];
                            let n = count.min(dest.len());
                            dest[..n].copy_from_slice(&bytes[..n]);
                        }
                        let val =
                            Value::from(Number::from_i64(agent, count as i64, gc.nogc())).unbind();
                        cap.resolve(agent, val, gc);
                    }
                    Err(msg) => {
                        let err = Value::from_string(agent, msg, gc.nogc());
                        cap.reject(agent, err, gc.nogc());
                    }
                }
            });
        });
    });

    Ok(Value::Promise(promise))
}

#[native_fn]
fn stdin_set_raw(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
    mode: bool,
    options: Option<Object<'static>>,
) -> Result<(), JsError> {
    let mut cbreak = false;
    if let Some(opts) = options {
        let key = PropertyKey::from_static_str(agent, "cbreak", gc.nogc()).unbind();
        if let Ok(v) = opts.internal_get(agent, key, Value::from(opts), gc.reborrow()) {
            cbreak = matches!(v.unbind(), Value::Boolean(true));
        }
    }
    if !std::io::stdin().is_terminal() {
        return Err(JsError::error("NotSupported stdin is not a terminal"));
    }
    #[cfg(unix)]
    let result = raw::set_raw(mode, cbreak);
    #[cfg(not(unix))]
    let result: std::io::Result<()> = {
        let _ = (mode, cbreak);
        Err(std::io::Error::other(
            "raw mode is only supported on Unix for now",
        ))
    };
    result.map_err(|e| JsError::error(andromeda_ext_io::io_error_message(&e, "setRaw")))
}

#[native_fn]
fn stdin_is_terminal() -> bool {
    std::io::stdin().is_terminal()
}

#[native_fn]
fn stdout_write(agent: &Agent, message: Value<'static>) -> Result<(), JsError> {
    let _ = write_to_fd(agent, 1, message)?;
    Ok(())
}

#[native_fn]
fn stdout_write_line(message: String) -> Result<(), JsError> {
    let mut out = std::io::stdout().lock();
    out.write_all(message.as_bytes())
        .and_then(|_| out.write_all(b"\n"))
        .and_then(|_| out.flush())
        .map_err(|e| JsError::error(andromeda_ext_io::io_error_message(&e, "writeLine")))
}

#[native_fn]
fn stdout_write_sync(agent: &Agent, p: Value<'static>) -> Result<u32, JsError> {
    write_to_fd(agent, 1, p)
}

#[native_fn]
fn stdout_is_terminal() -> bool {
    std::io::stdout().is_terminal()
}

#[native_fn]
fn stderr_write_sync(agent: &Agent, p: Value<'static>) -> Result<u32, JsError> {
    write_to_fd(agent, 2, p)
}

#[native_fn]
fn stderr_is_terminal() -> bool {
    std::io::stderr().is_terminal()
}

#[native_module("andromeda:tty")]
#[js(
    ts_decl = "export interface ConsoleSize {\n  columns: number;\n  rows: number;\n}\nexport const stdin: {\n  readLine(): string;\n  read(p: Uint8Array): Promise<number | null>;\n  setRaw(mode: boolean, options?: { cbreak?: boolean }): void;\n  isTerminal(): boolean;\n};\nexport const stdout: {\n  write(message: string | Uint8Array): void;\n  writeLine(message: string): void;\n  writeSync(p: Uint8Array): number;\n  isTerminal(): boolean;\n};\nexport const stderr: {\n  writeSync(p: Uint8Array): number;\n  isTerminal(): boolean;\n};"
)]
pub mod tty_module {
    use super::*;

    /// Returns the terminal dimensions in columns and rows.
    #[native_fn(name = "consoleSize")]
    #[js(ts_return = "ConsoleSize")]
    pub fn console_size(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
    ) -> Result<Value<'static>, JsError> {
        #[cfg(unix)]
        let size = raw::console_size();
        #[cfg(not(unix))]
        let size: std::io::Result<(u16, u16)> = Err(std::io::Error::other("not a terminal"));
        let (columns, rows) =
            size.map_err(|_| JsError::error("NotSupported consoleSize needs a terminal"))?;
        let obj: Object<'static> = OrdinaryObject::create_empty_object(agent, gc.nogc())
            .unbind()
            .into();
        let scoped = obj.scope(agent, gc.nogc());
        let cols_v = Value::from(Number::from_i64(agent, columns as i64, gc.nogc())).unbind();
        let rows_v = Value::from(Number::from_i64(agent, rows as i64, gc.nogc())).unbind();
        let _ = define_value_property(
            agent,
            scoped.get(agent).unbind(),
            "columns",
            cols_v,
            true,
            gc,
        );
        let _ = define_value_property(agent, scoped.get(agent).unbind(), "rows", rows_v, true, gc);
        Ok(Value::from(scoped.get(agent)).unbind())
    }
}

fn init_tty_module(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<Vec<(&'static str, Value<'static>)>> {
    let mut exports = tty_module::init_native_module(agent, gc)?;

    let stdin_obj: Object<'static> = OrdinaryObject::create_empty_object(agent, gc.nogc())
        .unbind()
        .into();
    let scoped_stdin = stdin_obj.scope(agent, gc.nogc());
    define_method(
        agent,
        scoped_stdin.get(agent).unbind(),
        "readLine",
        __nova_stdin_read_line,
        0,
        gc,
    )?;
    define_method(
        agent,
        scoped_stdin.get(agent).unbind(),
        "read",
        __nova_stdin_read,
        1,
        gc,
    )?;
    define_method(
        agent,
        scoped_stdin.get(agent).unbind(),
        "setRaw",
        __nova_stdin_set_raw,
        2,
        gc,
    )?;
    define_method(
        agent,
        scoped_stdin.get(agent).unbind(),
        "isTerminal",
        __nova_stdin_is_terminal,
        0,
        gc,
    )?;
    exports.push(("stdin", Value::from(scoped_stdin.get(agent)).unbind()));

    let stdout_obj: Object<'static> = OrdinaryObject::create_empty_object(agent, gc.nogc())
        .unbind()
        .into();
    let scoped_stdout = stdout_obj.scope(agent, gc.nogc());
    define_method(
        agent,
        scoped_stdout.get(agent).unbind(),
        "write",
        __nova_stdout_write,
        1,
        gc,
    )?;
    define_method(
        agent,
        scoped_stdout.get(agent).unbind(),
        "writeLine",
        __nova_stdout_write_line,
        1,
        gc,
    )?;
    define_method(
        agent,
        scoped_stdout.get(agent).unbind(),
        "writeSync",
        __nova_stdout_write_sync,
        1,
        gc,
    )?;
    define_method(
        agent,
        scoped_stdout.get(agent).unbind(),
        "isTerminal",
        __nova_stdout_is_terminal,
        0,
        gc,
    )?;
    exports.push(("stdout", Value::from(scoped_stdout.get(agent)).unbind()));

    let stderr_obj: Object<'static> = OrdinaryObject::create_empty_object(agent, gc.nogc())
        .unbind()
        .into();
    let scoped_stderr = stderr_obj.scope(agent, gc.nogc());
    define_method(
        agent,
        scoped_stderr.get(agent).unbind(),
        "writeSync",
        __nova_stderr_write_sync,
        1,
        gc,
    )?;
    define_method(
        agent,
        scoped_stderr.get(agent).unbind(),
        "isTerminal",
        __nova_stderr_is_terminal,
        0,
        gc,
    )?;
    exports.push(("stderr", Value::from(scoped_stderr.get(agent)).unbind()));

    Ok(exports)
}

#[derive(Default)]
pub struct TtyExt;

impl TtyExt {
    pub fn new_extension() -> Extension {
        Extension {
            modules: const { &[ExtensionModule::native("andromeda:tty", init_tty_module)] },
            id: "andromeda:tty",
            dependencies: &[],
            ops: vec![],
            storage: None,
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
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/tty.d.ts");
        std::fs::write(&path, tty_module::DTS).unwrap();
        assert!(tty_module::DTS.contains("export function consoleSize("));
        assert!(tty_module::DTS.contains("export const stdin:"));
    }
}
