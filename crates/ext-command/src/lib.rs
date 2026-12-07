// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::HashMap;
use std::process::{ExitStatus, Stdio};
use std::sync::{Arc, Mutex};

use andromeda_core::{Extension, ExtensionHostData, RuntimeError};
use andromeda_native::define_value_property;
use andromeda_native::prelude::*;
use nova_vm::{
    ecmascript::{
        Agent, InternalMethods, Number, Object, OrdinaryObject, PromiseCapability, PropertyKey,
        Value,
    },
    engine::{Bindable, GcScope, Global, Scopable},
};
use tokio::process::Command as TokioCommand;

#[derive(Clone)]
struct CommandOpts {
    args: Vec<String>,
    cwd: String,
    env: HashMap<String, String>,
    clear_env: bool,
    stdin: String,
    stdout: String,
    stderr: String,
    #[cfg(unix)]
    uid: Option<u32>,
    #[cfg(unix)]
    gid: Option<u32>,
    #[cfg(windows)]
    windows_raw_arguments: bool,
}

impl Default for CommandOpts {
    fn default() -> Self {
        Self {
            args: Vec::new(),
            cwd: String::new(),
            env: HashMap::new(),
            clear_env: false,
            stdin: "null".to_string(),
            stdout: "piped".to_string(),
            stderr: "piped".to_string(),
            #[cfg(unix)]
            uid: None,
            #[cfg(unix)]
            gid: None,
            #[cfg(windows)]
            windows_raw_arguments: false,
        }
    }
}

fn read_prop<'gc>(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &'static str,
    gc: &mut GcScope<'gc, '_>,
) -> Option<Value<'static>> {
    let key = PropertyKey::from_static_str(agent, name, gc.nogc()).unbind();
    let val = obj
        .internal_get(agent, key, Value::from(obj), gc.reborrow())
        .ok()?
        .unbind();
    if val.is_undefined() || val.is_null() {
        None
    } else {
        Some(val)
    }
}

impl CommandOpts {
    fn from_js_object(
        agent: &mut Agent,
        obj: Object<'static>,
        gc: &mut GcScope<'_, '_>,
    ) -> Result<Self, JsError> {
        let mut opts = Self::default();
        let scoped = obj.scope(agent, gc.nogc());

        if let Some(args_val) = read_prop(agent, scoped.get(agent).unbind(), "args", gc)
            && let Ok(args_obj) = Object::try_from(args_val)
        {
            let scoped_args = args_obj.scope(agent, gc.nogc());
            let len = read_prop(agent, scoped_args.get(agent).unbind(), "length", gc)
                .and_then(|v| u32::from_js(agent, v, gc.reborrow()).ok())
                .unwrap_or(0);
            for i in 0..len {
                let key = PropertyKey::Integer(i.into());
                if let Ok(elem) = scoped_args.get(agent).internal_get(
                    agent,
                    key,
                    Value::from(scoped_args.get(agent)),
                    gc.reborrow(),
                ) && let Ok(s) = String::from_js(agent, elem.unbind(), gc.reborrow())
                {
                    opts.args.push(s);
                }
            }
        }

        if let Some(val) = read_prop(agent, scoped.get(agent).unbind(), "cwd", gc) {
            opts.cwd = String::from_js(agent, val, gc.reborrow())
                .map_err(|_| JsError::type_error("cwd must be a string"))?;
        }

        if let Some(env_val) = read_prop(agent, scoped.get(agent).unbind(), "env", gc)
            && let Ok(env_obj) = Object::try_from(env_val)
        {
            let scoped_env = env_obj.scope(agent, gc.nogc());
            if let Ok(keys) = scoped_env
                .get(agent)
                .internal_own_property_keys(agent, gc.reborrow())
            {
                let keys: Vec<PropertyKey<'static>> =
                    keys.into_iter().map(|k| k.unbind()).collect();
                for key in keys {
                    let k_str = match key {
                        PropertyKey::SmallString(s) => s.to_string_lossy().into_owned(),
                        PropertyKey::String(s) => nova_vm::ecmascript::String::from(s)
                            .to_string_lossy(agent)
                            .into_owned(),
                        _ => continue,
                    };
                    if let Ok(v) = scoped_env.get(agent).internal_get(
                        agent,
                        key,
                        Value::from(scoped_env.get(agent)),
                        gc.reborrow(),
                    ) && let Ok(v_str) = String::from_js(agent, v.unbind(), gc.reborrow())
                    {
                        opts.env.insert(k_str, v_str);
                    }
                }
            }
        }

        if let Some(val) = read_prop(agent, scoped.get(agent).unbind(), "clearEnv", gc) {
            opts.clear_env = bool::from_js(agent, val, gc.reborrow()).unwrap_or(false);
        }
        if let Some(val) = read_prop(agent, scoped.get(agent).unbind(), "stdin", gc)
            && let Ok(s) = String::from_js(agent, val, gc.reborrow())
        {
            opts.stdin = s;
        }
        if let Some(val) = read_prop(agent, scoped.get(agent).unbind(), "stdout", gc)
            && let Ok(s) = String::from_js(agent, val, gc.reborrow())
        {
            opts.stdout = s;
        }
        if let Some(val) = read_prop(agent, scoped.get(agent).unbind(), "stderr", gc)
            && let Ok(s) = String::from_js(agent, val, gc.reborrow())
        {
            opts.stderr = s;
        }
        #[cfg(unix)]
        {
            if let Some(val) = read_prop(agent, scoped.get(agent).unbind(), "uid", gc) {
                opts.uid = u32::from_js(agent, val, gc.reborrow()).ok();
            }
            if let Some(val) = read_prop(agent, scoped.get(agent).unbind(), "gid", gc) {
                opts.gid = u32::from_js(agent, val, gc.reborrow()).ok();
            }
        }
        #[cfg(windows)]
        {
            if let Some(val) =
                read_prop(agent, scoped.get(agent).unbind(), "windowsRawArguments", gc)
            {
                opts.windows_raw_arguments =
                    bool::from_js(agent, val, gc.reborrow()).unwrap_or(false);
            }
        }

        Ok(opts)
    }
}

fn parse_stdio(s: &str) -> Stdio {
    match s {
        "inherit" => Stdio::inherit(),
        "null" => Stdio::null(),
        _ => Stdio::piped(),
    }
}

#[cfg(unix)]
fn get_signal_name(status: &ExitStatus) -> Option<&'static str> {
    use std::os::unix::process::ExitStatusExt;
    status.signal().map(|sig| match sig {
        1 => "SIGHUP",
        2 => "SIGINT",
        3 => "SIGQUIT",
        6 => "SIGABRT",
        9 => "SIGKILL",
        11 => "SIGSEGV",
        13 => "SIGPIPE",
        14 => "SIGALRM",
        15 => "SIGTERM",
        _ => "UNKNOWN",
    })
}

#[cfg(windows)]
fn get_signal_name(_status: &ExitStatus) -> Option<&'static str> {
    None
}

fn apply_opts_to_std_command(cmd: &mut std::process::Command, opts: &CommandOpts) {
    if !opts.args.is_empty() {
        cmd.args(&opts.args);
    }
    if !opts.cwd.is_empty() {
        cmd.current_dir(&opts.cwd);
    }
    if opts.clear_env {
        cmd.env_clear();
    }
    for (k, v) in &opts.env {
        cmd.env(k, v);
    }
    cmd.stdin(parse_stdio(&opts.stdin));
    cmd.stdout(parse_stdio(&opts.stdout));
    cmd.stderr(parse_stdio(&opts.stderr));
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt as _;
        if let Some(uid) = opts.uid {
            cmd.uid(uid);
        }
        if let Some(gid) = opts.gid {
            cmd.gid(gid);
        }
    }
    #[cfg(windows)]
    {
        if opts.windows_raw_arguments {
            use std::os::windows::process::CommandExt as WinCommandExt;
            cmd.raw_arg(opts.args.join(" "));
        }
    }
}

fn apply_opts_to_tokio_command(cmd: &mut TokioCommand, opts: &CommandOpts) {
    if !opts.args.is_empty() {
        cmd.args(&opts.args);
    }
    if !opts.cwd.is_empty() {
        cmd.current_dir(&opts.cwd);
    }
    if opts.clear_env {
        cmd.env_clear();
    }
    for (k, v) in &opts.env {
        cmd.env(k, v);
    }
    cmd.stdin(parse_stdio(&opts.stdin));
    cmd.stdout(parse_stdio(&opts.stdout));
    cmd.stderr(parse_stdio(&opts.stderr));
    #[cfg(unix)]
    {
        if let Some(uid) = opts.uid {
            cmd.uid(uid);
        }
        if let Some(gid) = opts.gid {
            cmd.gid(gid);
        }
    }
}

struct OutputData {
    success: bool,
    code: i32,
    signal: Option<&'static str>,
    stdout: String,
    stderr: String,
}

struct StatusData {
    success: bool,
    code: i32,
    signal: Option<&'static str>,
}

fn build_status_object(
    agent: &mut Agent,
    data: &StatusData,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let obj: Object<'static> = OrdinaryObject::create_empty_object(agent, gc.nogc())
        .unbind()
        .into();
    let scoped = obj.scope(agent, gc.nogc());
    let _ = define_value_property(
        agent,
        scoped.get(agent).unbind(),
        "success",
        Value::Boolean(data.success),
        true,
        gc,
    );
    let code_val = Value::from(Number::from_i64(agent, data.code as i64, gc.nogc())).unbind();
    let _ = define_value_property(
        agent,
        scoped.get(agent).unbind(),
        "code",
        code_val,
        true,
        gc,
    );
    let sig_val = match data.signal {
        Some(s) => Value::from_static_str(agent, s, gc.nogc()).unbind(),
        None => Value::Null,
    };
    let _ = define_value_property(
        agent,
        scoped.get(agent).unbind(),
        "signal",
        sig_val,
        true,
        gc,
    );
    Value::from(scoped.get(agent)).unbind()
}

fn build_output_object(
    agent: &mut Agent,
    data: OutputData,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let status = StatusData {
        success: data.success,
        code: data.code,
        signal: data.signal,
    };
    let obj_val = build_status_object(agent, &status, gc);
    if let Ok(obj) = Object::try_from(obj_val) {
        let scoped = obj.scope(agent, gc.nogc());
        let stdout_val = Value::from_string(agent, data.stdout, gc.nogc()).unbind();
        let _ = define_value_property(
            agent,
            scoped.get(agent).unbind(),
            "stdout",
            stdout_val,
            true,
            gc,
        );
        let stderr_val = Value::from_string(agent, data.stderr, gc.nogc()).unbind();
        let _ = define_value_property(
            agent,
            scoped.get(agent).unbind(),
            "stderr",
            stderr_val,
            true,
            gc,
        );
        return Value::from(scoped.get(agent)).unbind();
    }
    obj_val
}

#[native_module("andromeda:command")]
pub mod command_module {
    use super::*;

    /// Options for creating a new Command.
    #[native_interface]
    pub struct CommandOptions {
        /// Arguments to pass to the command.
        pub args: Option<Vec<String>>,
        /// Working directory for the command.
        pub cwd: Option<String>,
        /// Environment variables to pass to the subprocess.
        #[js(ts_type = "Record<string, string>")]
        pub env: Option<Object<'static>>,
        /// Clear environment variables from the parent process.
        #[js(name = "clearEnv")]
        pub clear_env: Option<bool>,
        /// How stdin of the spawned process should be handled.
        #[js(ts_type = "\"piped\" | \"inherit\" | \"null\"")]
        pub stdin: Option<String>,
        /// How stdout of the spawned process should be handled.
        #[js(ts_type = "\"piped\" | \"inherit\" | \"null\"")]
        pub stdout: Option<String>,
        /// How stderr of the spawned process should be handled.
        #[js(ts_type = "\"piped\" | \"inherit\" | \"null\"")]
        pub stderr: Option<String>,
        /// Sets the child process user ID on Unix.
        pub uid: Option<u32>,
        /// Sets the child process group ID on Unix.
        pub gid: Option<u32>,
        /// Skips quoting and escaping of arguments on Windows.
        #[js(name = "windowsRawArguments")]
        pub windows_raw_arguments: Option<bool>,
    }

    /// The exit status of a completed command.
    #[native_interface]
    pub struct CommandStatus {
        /// Whether the command exited with code 0.
        pub success: bool,
        /// The exit code of the command.
        pub code: i32,
        /// The signal that terminated the child process, or null.
        #[js(ts_type = "string | null")]
        pub signal: Option<String>,
    }

    /// The output of a completed command.
    #[native_interface]
    pub struct CommandOutput {
        /// Whether the command exited with code 0.
        pub success: bool,
        /// The exit code of the command.
        pub code: i32,
        /// The signal that terminated the child process, or null.
        #[js(ts_type = "string | null")]
        pub signal: Option<String>,
        /// The captured standard output of the command.
        pub stdout: String,
        /// The captured standard error of the command.
        pub stderr: String,
    }

    /// Represents a spawned child process.
    #[derive(Clone)]
    pub struct ChildProcess {
        pid: u32,
        child: Arc<Mutex<Option<tokio::process::Child>>>,
    }

    #[native_class]
    impl ChildProcess {
        /// The operating system process ID of the child process.
        #[getter]
        pub fn pid(&self) -> u32 {
            self.pid
        }

        /// A promise that resolves with the exit status when the process completes.
        #[getter]
        #[js(ts_return = "Promise<CommandStatus>")]
        pub fn status(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Value<'static> {
            let capability = PromiseCapability::new(agent, gc.nogc());
            let promise = capability.promise().unbind();
            let root = Global::new(agent, Value::from(promise));
            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap();
            let proxy = host_data.event_loop_proxy();
            let child_opt = self.child.lock().ok().and_then(|mut g| g.take());

            host_data.spawn_macro_task(async move {
                let result = match child_opt {
                    Some(mut child) => child
                        .wait()
                        .await
                        .map(|s| StatusData {
                            success: s.success(),
                            code: s.code().unwrap_or(-1),
                            signal: get_signal_name(&s),
                        })
                        .map_err(|e| format!("Failed to wait for process {e}")),
                    None => Err("Child process has already been awaited".to_string()),
                };
                let _ = proxy.post(move |ctx| {
                    ctx.agent.run_in_realm(ctx.realm_root, |agent, mut gc| {
                        let Value::Promise(promise) = root.take(agent) else {
                            return;
                        };
                        let cap = PromiseCapability::from_promise(promise, false);
                        match result {
                            Ok(status) => {
                                let obj = build_status_object(agent, &status, &mut gc);
                                cap.resolve(agent, obj, gc);
                            }
                            Err(msg) => {
                                let err = Value::from_string(agent, msg, gc.nogc());
                                cap.reject(agent, err, gc.nogc());
                            }
                        }
                    });
                });
            });

            Value::Promise(promise)
        }

        /// Kills the child process.
        pub fn kill(&mut self, _signo: Option<String>) -> Result<(), JsError> {
            let mut guard = self
                .child
                .lock()
                .map_err(|_| JsError::error("Failed to lock child process"))?;
            match guard.as_mut() {
                Some(child) => child
                    .start_kill()
                    .map_err(|e| JsError::error(RuntimeError::process_error("kill", e.to_string()).to_string())),
                None => Err(JsError::error("Child process has already exited")),
            }
        }

        /// Waits for the child to exit completely, returning all its output and status.
        #[js(ts_return = "Promise<CommandOutput>")]
        pub fn output(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Value<'static> {
            let capability = PromiseCapability::new(agent, gc.nogc());
            let promise = capability.promise().unbind();
            let root = Global::new(agent, Value::from(promise));
            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap();
            let proxy = host_data.event_loop_proxy();
            let child_opt = self.child.lock().ok().and_then(|mut g| g.take());

            host_data.spawn_macro_task(async move {
                let result = match child_opt {
                    Some(child) => child
                        .wait_with_output()
                        .await
                        .map(|o| OutputData {
                            success: o.status.success(),
                            code: o.status.code().unwrap_or(-1),
                            signal: get_signal_name(&o.status),
                            stdout: String::from_utf8_lossy(&o.stdout).into_owned(),
                            stderr: String::from_utf8_lossy(&o.stderr).into_owned(),
                        })
                        .map_err(|e| format!("Failed to get process output {e}")),
                    None => Err("Child process has already been awaited".to_string()),
                };
                let _ = proxy.post(move |ctx| {
                    ctx.agent.run_in_realm(ctx.realm_root, |agent, mut gc| {
                        let Value::Promise(promise) = root.take(agent) else {
                            return;
                        };
                        let cap = PromiseCapability::from_promise(promise, false);
                        match result {
                            Ok(out) => {
                                let obj = build_output_object(agent, out, &mut gc);
                                cap.resolve(agent, obj, gc);
                            }
                            Err(msg) => {
                                let err = Value::from_string(agent, msg, gc.nogc());
                                cap.reject(agent, err, gc.nogc());
                            }
                        }
                    });
                });
            });

            Value::Promise(promise)
        }
    }

    /// A Command is used to configure and spawn subprocesses.
    #[derive(Clone)]
    pub struct Command {
        program: String,
        opts: CommandOpts,
    }

    #[native_class]
    impl Command {
        /// Create a new Command for the given program and options.
        #[constructor]
        pub fn new(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            program: String,
            #[js(ts_type = "CommandOptions")] options: Option<Object<'static>>,
        ) -> Result<Self, JsError> {
            let opts = match options {
                Some(obj) => CommandOpts::from_js_object(agent, obj, gc)?,
                None => CommandOpts::default(),
            };
            Ok(Self { program, opts })
        }

        /// Runs the command and waits for it to complete, returning its output.
        #[js(ts_return = "Promise<CommandOutput>")]
        pub fn output(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Value<'static> {
            let capability = PromiseCapability::new(agent, gc.nogc());
            let promise = capability.promise().unbind();
            let root = Global::new(agent, Value::from(promise));
            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap();
            let proxy = host_data.event_loop_proxy();
            let program = self.program;
            let opts = self.opts;

            host_data.spawn_macro_task(async move {
                let mut cmd = TokioCommand::new(&program);
                apply_opts_to_tokio_command(&mut cmd, &opts);
                let result = cmd
                    .output()
                    .await
                    .map(|o| OutputData {
                        success: o.status.success(),
                        code: o.status.code().unwrap_or(-1),
                        signal: get_signal_name(&o.status),
                        stdout: if opts.stdout == "piped" {
                            String::from_utf8_lossy(&o.stdout).into_owned()
                        } else {
                            String::new()
                        },
                        stderr: if opts.stderr == "piped" {
                            String::from_utf8_lossy(&o.stderr).into_owned()
                        } else {
                            String::new()
                        },
                    })
                    .map_err(|e| {
                        RuntimeError::command_error(program, "output", e.to_string()).to_string()
                    });

                let _ = proxy.post(move |ctx| {
                    ctx.agent.run_in_realm(ctx.realm_root, |agent, mut gc| {
                        let Value::Promise(promise) = root.take(agent) else {
                            return;
                        };
                        let cap = PromiseCapability::from_promise(promise, false);
                        match result {
                            Ok(out) => {
                                let obj = build_output_object(agent, out, &mut gc);
                                cap.resolve(agent, obj, gc);
                            }
                            Err(msg) => {
                                let err = Value::from_string(agent, msg, gc.nogc());
                                cap.reject(agent, err, gc.nogc());
                            }
                        }
                    });
                });
            });

            Value::Promise(promise)
        }

        /// Synchronously runs the command and returns its output.
        #[js(name = "outputSync", ts_return = "CommandOutput")]
        pub fn output_sync(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<Value<'static>, JsError> {
            let mut cmd = std::process::Command::new(&self.program);
            apply_opts_to_std_command(&mut cmd, &self.opts);
            let output = cmd.output().map_err(|e| {
                JsError::error(
                    RuntimeError::command_error(&self.program, "output", e.to_string()).to_string(),
                )
            })?;
            let data = OutputData {
                success: output.status.success(),
                code: output.status.code().unwrap_or(-1),
                signal: get_signal_name(&output.status),
                stdout: if self.opts.stdout == "piped" {
                    String::from_utf8_lossy(&output.stdout).into_owned()
                } else {
                    String::new()
                },
                stderr: if self.opts.stderr == "piped" {
                    String::from_utf8_lossy(&output.stderr).into_owned()
                } else {
                    String::new()
                },
            };
            Ok(build_output_object(agent, data, gc))
        }

        /// Spawns the command as a child process without waiting for completion.
        pub fn spawn(self) -> Result<JsClassInstance<ChildProcess>, JsError> {
            let mut cmd = TokioCommand::new(&self.program);
            apply_opts_to_tokio_command(&mut cmd, &self.opts);
            let child = cmd.spawn().map_err(|e| {
                JsError::error(
                    RuntimeError::command_error(&self.program, "spawn", e.to_string()).to_string(),
                )
            })?;
            let pid = child.id().unwrap_or(0);
            Ok(JsClassInstance(ChildProcess {
                pid,
                child: Arc::new(Mutex::new(Some(child))),
            }))
        }
    }
}

/// Command extension providing subprocess execution via a pure-Rust synthetic module.
#[derive(Default)]
pub struct CommandExt;

impl CommandExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        command_module::new_extension()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn syncs_generated_dts() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/command.d.ts");
        std::fs::write(&path, command_module::DTS).unwrap();
        assert!(command_module::DTS.contains("export class Command"));
        assert!(command_module::DTS.contains("export class ChildProcess"));
        assert!(command_module::DTS.contains("export interface CommandOptions"));
    }
}
