// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Terminal access behind `andromeda:tty`.
//! Raw mode is restored however the process exits, or the shell is left unusable.

#[cfg(not(unix))]
use std::io::Read;
use std::io::{IsTerminal, Write};
use std::sync::atomic::{AtomicU64, Ordering};

use andromeda_core::{Extension, ExtensionHostData, ExtensionModule, ExtensionOp, ExtensionTask};
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, ExceptionType, JsResult, PromiseCapability, Value,
        uint8_array_copy_to_vec,
    },
    engine::{Bindable, GcScope, Global},
};

/// Bumped by `tty_stdin_cancel`; a read started under an older generation gives up.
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

    /// The terminal settings from before raw mode was first turned on.
    static ORIGINAL: Mutex<Option<libc::termios>> = Mutex::new(None);
    static ATEXIT: std::sync::Once = std::sync::Once::new();

    /// Bytes written to stdout at exit, so a TUI that dies mid-frame can restore the screen.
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

    /// Raw mode. `cbreak` keeps signal keys (Ctrl+C) working.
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

    /// Columns and rows, from whichever standard stream is a terminal.
    pub fn console_size() -> std::io::Result<(u16, u16)> {
        for fd in [libc::STDOUT_FILENO, libc::STDERR_FILENO, libc::STDIN_FILENO] {
            let mut size: libc::winsize = unsafe { std::mem::zeroed() };
            if unsafe { libc::ioctl(fd, libc::TIOCGWINSZ, &mut size) } == 0 && size.ws_col > 0 {
                return Ok((size.ws_col, size.ws_row));
            }
        }
        Err(std::io::Error::other("not a terminal"))
    }
}

#[derive(Default)]
pub struct TtyExt;

impl TtyExt {
    pub fn new_extension() -> Extension {
        Extension {
            modules: const {
                &[
                    ExtensionModule::new("andromeda:tty", include_str!("./tty.ts")),
                    andromeda_extension_io::IO_MODULE,
                ]
            },
            id: "andromeda:tty",
            dependencies: &[],
            ops: vec![
                ExtensionOp::new("tty_set_raw", Self::set_raw, 2, false),
                ExtensionOp::new("tty_console_size", Self::console_size, 0, false),
                ExtensionOp::new("tty_is_terminal", Self::is_terminal, 1, false),
                ExtensionOp::new("tty_stdin_read", Self::stdin_read, 1, false),
                ExtensionOp::new("tty_read_line", Self::read_line, 0, false),
                ExtensionOp::new("tty_stdin_cancel", Self::stdin_cancel, 0, false),
                ExtensionOp::new("tty_set_exit_sequence", Self::set_exit_sequence, 1, false),
                ExtensionOp::new("tty_write_bytes", Self::write_bytes, 2, false),
            ],
            storage: None,
            files: vec![],
        }
    }

    fn set_raw<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let enabled = matches!(args.get(0), Value::Boolean(true));
        let cbreak = matches!(args.get(1), Value::Boolean(true));
        if !std::io::stdin().is_terminal() {
            return Err(agent.throw_exception_with_static_message(
                ExceptionType::Error,
                "NotSupported: stdin is not a terminal",
                gc.into_nogc(),
            ));
        }
        #[cfg(unix)]
        let result = raw::set_raw(enabled, cbreak);
        #[cfg(not(unix))]
        let result: std::io::Result<()> = {
            let _ = (enabled, cbreak);
            Err(std::io::Error::other(
                "raw mode is only supported on Unix for now",
            ))
        };
        match result {
            Ok(()) => Ok(Value::Undefined),
            Err(e) => Err(agent.throw_exception(
                ExceptionType::Error,
                andromeda_extension_io::io_error_message(&e, "setRaw"),
                gc.into_nogc(),
            )),
        }
    }

    fn console_size<'gc>(
        agent: &mut Agent,
        _this: Value,
        _args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        #[cfg(unix)]
        let size = raw::console_size();
        #[cfg(not(unix))]
        let size: std::io::Result<(u16, u16)> = Err(std::io::Error::other("not a terminal"));
        match size {
            Ok((columns, rows)) => {
                Ok(Value::from_string(agent, format!("{columns},{rows}"), gc.nogc()).unbind())
            }
            Err(_) => Err(agent.throw_exception_with_static_message(
                ExceptionType::Error,
                "NotSupported: consoleSize needs a terminal",
                gc.into_nogc(),
            )),
        }
    }

    fn is_terminal<'gc>(
        _agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        _gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let fd = match args.get(0) {
            Value::Integer(i) => i.into_i64(),
            _ => -1,
        };
        let terminal = match fd {
            0 => std::io::stdin().is_terminal(),
            1 => std::io::stdout().is_terminal(),
            2 => std::io::stderr().is_terminal(),
            _ => false,
        };
        Ok(Value::from(terminal))
    }

    /// Read up to `size` bytes from stdin without blocking the event loop.
    /// Resolves empty at EOF or when cancelled. On Unix it polls on its own thread so it can be cancelled.
    fn stdin_read<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let size = match args.get(0) {
            Value::Integer(i) => (i.into_i64().clamp(1, 1 << 20)) as usize,
            _ => 4096,
        };
        let capability = PromiseCapability::new(agent, gc.nogc());
        let root = Global::new(agent, Value::from(capability.promise()).unbind());
        let host_data: &ExtensionHostData = agent.get_host_data().downcast_ref().unwrap();
        let tx = host_data.event_loop_proxy();
        let generation = CANCEL_GENERATION.load(Ordering::SeqCst);
        host_data.spawn_macro_task(async move {
            let (done_tx, done_rx) = tokio::sync::oneshot::channel();
            std::thread::spawn(move || {
                let _ = done_tx.send(read_stdin(size, generation));
            });
            let task = match done_rx.await {
                Ok(Ok(bytes)) => ExtensionTask::ResolvePromiseWithUint8Array(root, bytes),
                Ok(Err(e)) => ExtensionTask::RejectPromise(
                    root,
                    andromeda_extension_io::io_error_message(&e, "read stdin"),
                ),
                Err(e) => {
                    ExtensionTask::RejectPromise(root, format!("Error: stdin read failed: {e}"))
                }
            };
            let _ = tx.send(task);
        });
        Ok(Value::Promise(capability.promise()).unbind())
    }

    /// Cancel pending stdin reads, which resolve with no bytes.
    fn stdin_cancel<'gc>(
        _agent: &mut Agent,
        _this: Value,
        _args: ArgumentsList,
        _gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        CANCEL_GENERATION.fetch_add(1, Ordering::SeqCst);
        Ok(Value::Undefined)
    }

    /// Set the bytes written to stdout on exit while raw mode is on (empty to clear).
    fn set_exit_sequence<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let binding = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
        let sequence = binding.as_str(agent).unwrap_or("").to_string();
        #[cfg(unix)]
        if let Ok(mut slot) = raw::EXIT_SEQUENCE.lock() {
            *slot = sequence.into_bytes();
        }
        #[cfg(not(unix))]
        let _ = sequence;
        Ok(Value::Undefined)
    }

    /// Write bytes to stdout (fd 1) or stderr (fd 2) and flush.
    fn read_line<'gc>(
        agent: &mut Agent,
        _this: Value,
        _args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let mut input = String::new();
        std::io::stdin().read_line(&mut input).map_err(|error| {
            agent
                .throw_exception(
                    ExceptionType::Error,
                    andromeda_extension_io::io_error_message(&error, "read line"),
                    gc.nogc(),
                )
                .unbind()
        })?;
        Ok(Value::from_string(
            agent,
            input.trim_end_matches(['\r', '\n']).to_owned(),
            gc.nogc(),
        )
        .unbind())
    }

    fn write_bytes<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let fd = match args.get(0) {
            Value::Integer(i) => i.into_i64(),
            _ => 1,
        };
        let data = match args.get(1) {
            Value::Uint8Array(array) => uint8_array_copy_to_vec(agent, array),
            Value::String(text) => text.to_string_lossy(agent).into_owned().into_bytes(),
            _ => {
                return Err(agent.throw_exception_with_static_message(
                    ExceptionType::TypeError,
                    "write expects a string or Uint8Array",
                    gc.into_nogc(),
                ));
            }
        };
        let result = if fd == 2 {
            let mut err = std::io::stderr().lock();
            err.write_all(&data).and_then(|_| err.flush())
        } else {
            let mut out = std::io::stdout().lock();
            out.write_all(&data).and_then(|_| out.flush())
        };
        match result {
            Ok(()) => Ok(Value::from_f64(agent, data.len() as f64, gc.nogc()).unbind()),
            Err(e) => Err(agent.throw_exception(
                ExceptionType::Error,
                andromeda_extension_io::io_error_message(&e, "write"),
                gc.into_nogc(),
            )),
        }
    }
}
