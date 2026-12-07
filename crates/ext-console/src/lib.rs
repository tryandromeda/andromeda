// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native WHATWG Console API and terminal dialog helpers (`prompt`, `confirm`, `alert`).

use std::collections::{HashMap, HashSet};
use std::io::{Write, stderr, stdin, stdout};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use andromeda_core::{
    Extension, ExtensionHostData, ExtensionModule, OpsStorage, RuntimeError, RuntimeResult,
};
use andromeda_native::{JsError as NativeConversionError, define_value_property};
use nova_vm::{
    ecmascript::{
        Agent, AnyTypedArray, ArgumentsList, Array, Behaviour, BuiltinFunctionArgs, Date,
        Error as JsErrorObj, Function, InternalMethods, JsResult, Map as JsMap, Number, Object,
        OrdinaryObject, PropertyDescriptor, PropertyKey, Set as JsSet, Value, call_function,
        create_builtin_function,
    },
    engine::{Bindable, GcScope, Global, Scopable},
    heap::WellKnownSymbols,
};

const ANSI_RESET: &str = "\x1b[0m";
const ANSI_RED: &str = "\x1b[31m";
const ANSI_YELLOW: &str = "\x1b[33m";
const ANSI_BLUE: &str = "\x1b[34m";
const ANSI_CYAN: &str = "\x1b[36m";

#[derive(Default)]
pub struct ConsoleStorage {
    pub timers: HashMap<Vec<u16>, Instant>,
    pub counters: HashMap<Vec<u16>, f64>,
    pub group_indent_level: usize,
    formatters: Option<[Global<Function<'static>>; 3]>,
}

fn report_console_error(agent: &Agent, error: RuntimeError) {
    if let Some(host) = agent.get_host_data().downcast_ref::<ExtensionHostData>() {
        host.report_diagnostic(error);
    }
}

fn with_storage_mut<R>(agent: &Agent, f: impl FnOnce(&mut ConsoleStorage) -> R) -> R {
    let host = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .expect("ExtensionHostData missing");
    let mut storage = host.storage.borrow_mut();
    if storage.get::<ConsoleStorage>().is_none() {
        storage.insert(ConsoleStorage::default());
    }
    f(storage.get_mut::<ConsoleStorage>().unwrap())
}

fn get_indent(agent: &Agent) -> String {
    let level = with_storage_mut(agent, |s| s.group_indent_level);
    "  ".repeat(level)
}

fn write_stdout(agent: &Agent, text: &str) {
    if let Err(e) = stdout().write_all(text.as_bytes()) {
        report_console_error(
            agent,
            RuntimeError::runtime_error(format!("Failed to write to stdout: {e}")),
        );
    }
    if let Err(e) = stdout().flush() {
        report_console_error(
            agent,
            RuntimeError::runtime_error(format!("Failed to flush stdout: {e}")),
        );
    }
}

fn write_stderr(agent: &Agent, text: &str) {
    if let Err(e) = stderr().write_all(text.as_bytes()) {
        report_console_error(
            agent,
            RuntimeError::runtime_error(format!("Failed to write to stderr: {e}")),
        );
    }
    if let Err(e) = stderr().flush() {
        report_console_error(
            agent,
            RuntimeError::runtime_error(format!("Failed to flush stderr: {e}")),
        );
    }
}

fn is_truthy(agent: &Agent, v: Value<'static>) -> bool {
    match v {
        Value::Undefined | Value::Null => false,
        Value::Boolean(b) => b,
        Value::Integer(i) => i.into_i64() != 0,
        Value::SmallF64(f) => {
            let n = f.into_f64();
            n != 0.0 && !n.is_nan()
        }
        Value::Number(n) => {
            let f = Number::Number(n).into_f64(agent);
            f != 0.0 && !f.is_nan()
        }
        Value::SmallString(s) => !s.is_empty(),
        Value::String(s) => !s.to_string_lossy(agent).is_empty(),
        Value::SmallBigInt(bi) => bi.into_i64() != 0,
        Value::BigInt(_) => true,
        _ => true,
    }
}

fn to_dom_string(
    agent: &mut Agent,
    value: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<String, nova_vm::ecmascript::JsError<'static>> {
    let s = value.to_string(agent, gc.reborrow()).unbind()?;
    Ok(s.to_string_lossy(agent).into_owned())
}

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

fn collect_enumerable_entries(
    agent: &mut Agent,
    obj: Object<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Vec<(String, Global<Value<'static>>)> {
    let obj_scoped = obj.scope(agent, gc.nogc());
    let Ok(keys) = obj
        .internal_own_property_keys(agent, gc.reborrow())
        .unbind()
    else {
        return Vec::new();
    };
    let key_globals: Vec<Global<PropertyKey<'static>>> =
        keys.into_iter().map(|k| Global::new(agent, k)).collect();
    let mut entries = Vec::new();
    for kg in key_globals {
        let pk = kg.take(agent);
        if matches!(pk, PropertyKey::Symbol(_)) {
            continue;
        }
        let pk_scoped = pk.scope(agent, gc.nogc());
        let o = obj_scoped.get(agent);
        let desc = o
            .internal_get_own_property(agent, pk, gc.reborrow())
            .unbind()
            .ok()
            .flatten();
        if !desc.and_then(|d| d.enumerable).unwrap_or(false) {
            continue;
        }
        let key_val: Value<'static> = pk_scoped
            .get(agent)
            .convert_to_value(agent, gc.nogc())
            .unbind()
            .into();
        let key_str = to_dom_string(agent, key_val, gc).unwrap_or_default();
        let o = obj_scoped.get(agent);
        let pk_now = pk_scoped.get(agent);
        let val = o
            .internal_get(agent, pk_now, Value::from(o), gc.reborrow())
            .unbind()
            .unwrap_or(Value::Undefined);
        entries.push((key_str, Global::new(agent, val)));
    }
    entries
}

fn format_number(f: f64) -> String {
    if f.is_nan() {
        "NaN".to_string()
    } else if f.is_infinite() {
        if f.is_sign_positive() {
            "Infinity".to_string()
        } else {
            "-Infinity".to_string()
        }
    } else if f == 0.0 {
        if f.is_sign_negative() {
            "-0".to_string()
        } else {
            "0".to_string()
        }
    } else {
        format!("{f}")
    }
}

fn format_nested(
    agent: &mut Agent,
    value: Value<'static>,
    seen: &mut HashSet<Object<'static>>,
    depth: usize,
    gc: &mut GcScope<'_, '_>,
) -> String {
    if depth > 16 {
        return "[Object]".to_string();
    }
    match value {
        Value::Undefined => "undefined".to_string(),
        Value::Null => "null".to_string(),
        Value::Boolean(b) => if b { "true" } else { "false" }.to_string(),
        Value::Integer(i) => i.into_i64().to_string(),
        Value::SmallF64(f) => format_number(f.into_f64()),
        Value::Number(n) => format_number(Number::Number(n).into_f64(agent)),
        Value::SmallString(s) => format!("\"{}\"", s.to_string_lossy()),
        Value::String(s) => format!("\"{}\"", s.to_string_lossy(agent)),
        Value::SmallBigInt(bi) => format!("{}n", bi.into_i64()),
        Value::BigInt(_) => {
            let s = to_dom_string(agent, value, gc).unwrap_or_else(|_| "0".to_string());
            format!("{s}n")
        }
        Value::Symbol(_) => {
            to_dom_string(agent, value, gc).unwrap_or_else(|_| "Symbol()".to_string())
        }
        _ => {
            if let Ok(func) = Function::try_from(value) {
                let func_obj: Object<'static> = func.into();
                let name_val = read_prop(agent, func_obj, "name", gc);
                let name = if name_val.is_string() {
                    let s = to_dom_string(agent, name_val, gc).unwrap_or_default();
                    if s.is_empty() {
                        "anonymous".to_string()
                    } else {
                        s
                    }
                } else {
                    "anonymous".to_string()
                };
                return format!("[Function: {name}]");
            }
            let Ok(obj) = Object::try_from(value) else {
                return to_dom_string(agent, value, gc).unwrap_or_default();
            };
            if !seen.insert(obj) {
                return "[Circular]".to_string();
            }
            let obj_scoped = obj.scope(agent, gc.nogc());
            let result = if JsErrorObj::try_from(value).is_ok() {
                let o = obj_scoped.get(agent);
                let name_val = read_prop(agent, o, "name", gc);
                let name = if name_val.is_undefined() {
                    "Error".to_string()
                } else {
                    to_dom_string(agent, name_val, gc).unwrap_or_else(|_| "Error".to_string())
                };
                let o = obj_scoped.get(agent);
                let stack_val = read_prop(agent, o, "stack", gc);
                let head = if stack_val.is_string() {
                    let s = to_dom_string(agent, stack_val, gc).unwrap_or_default();
                    if s.is_empty() {
                        let o = obj_scoped.get(agent);
                        let msg_val = read_prop(agent, o, "message", gc);
                        let msg = to_dom_string(agent, msg_val, gc).unwrap_or_default();
                        if msg.is_empty() {
                            name.clone()
                        } else {
                            format!("{name}: {msg}")
                        }
                    } else if s.starts_with(&name) {
                        s
                    } else {
                        format!("{name}: {s}")
                    }
                } else {
                    let o = obj_scoped.get(agent);
                    let msg_val = read_prop(agent, o, "message", gc);
                    let msg = to_dom_string(agent, msg_val, gc).unwrap_or_default();
                    if msg.is_empty() {
                        name.clone()
                    } else {
                        format!("{name}: {msg}")
                    }
                };
                let entries = collect_enumerable_entries(agent, obj_scoped.get(agent), gc);
                let mut parts = Vec::new();
                for (k, vg) in entries {
                    let v = vg.take(agent);
                    if k != "name" && k != "message" && k != "stack" {
                        parts.push(format!(
                            "{k}: {}",
                            format_nested(agent, v, seen, depth + 1, gc)
                        ));
                    }
                }
                let cause = read_prop(agent, obj_scoped.get(agent), "cause", gc);
                if !cause.is_undefined() {
                    parts.push(format!(
                        "[cause]: {}",
                        format_nested(agent, cause, seen, depth + 1, gc)
                    ));
                }
                if parts.is_empty() {
                    head
                } else {
                    format!("{head} {{ {} }}", parts.join(", "))
                }
            } else if Date::try_from(value).is_ok() {
                let o = obj_scoped.get(agent);
                let to_iso = read_prop(agent, o, "toISOString", gc);
                if let Ok(f) = Function::try_from(to_iso) {
                    match call_function(
                        agent,
                        f,
                        Value::from(obj_scoped.get(agent)),
                        None,
                        gc.reborrow(),
                    )
                    .unbind()
                    {
                        Ok(iso_val) => to_dom_string(agent, iso_val, gc)
                            .unwrap_or_else(|_| "Invalid Date".to_string()),
                        Err(_) => "Invalid Date".to_string(),
                    }
                } else {
                    "Invalid Date".to_string()
                }
            } else if Array::try_from(value).is_ok() || AnyTypedArray::try_from(value).is_ok() {
                let o = obj_scoped.get(agent);
                let len = read_prop(agent, o, "length", gc)
                    .to_number(agent, gc.reborrow())
                    .unbind()
                    .ok()
                    .map(|n| n.into_f64(agent).max(0.0) as usize)
                    .unwrap_or(0);
                let mut items = Vec::with_capacity(len.min(100));
                for i in 0..len.min(100) {
                    let elem = obj_scoped
                        .get(agent)
                        .internal_get(
                            agent,
                            PropertyKey::from(i as u32),
                            Value::from(obj_scoped.get(agent)),
                            gc.reborrow(),
                        )
                        .unbind()
                        .unwrap_or(Value::Undefined);
                    items.push(format_nested(agent, elem, seen, depth + 1, gc));
                }
                if len > 100 {
                    items.push(format!("... {} more items", len - 100));
                }
                format!("[{}]", items.join(", "))
            } else if JsMap::try_from(value).is_ok() {
                let o = obj_scoped.get(agent);
                let size = read_prop(agent, o, "size", gc)
                    .to_number(agent, gc.reborrow())
                    .unbind()
                    .ok()
                    .map(|n| n.into_f64(agent) as usize)
                    .unwrap_or(0);
                format!("Map({size}) {{ ... }}")
            } else if JsSet::try_from(value).is_ok() {
                let o = obj_scoped.get(agent);
                let size = read_prop(agent, o, "size", gc)
                    .to_number(agent, gc.reborrow())
                    .unbind()
                    .ok()
                    .map(|n| n.into_f64(agent) as usize)
                    .unwrap_or(0);
                format!("Set({size}) {{ ... }}")
            } else {
                let entries = collect_enumerable_entries(agent, obj_scoped.get(agent), gc);
                let mut formatted = Vec::with_capacity(entries.len());
                for (k, vg) in entries {
                    let v = vg.take(agent);
                    formatted.push(format!(
                        "{k}: {}",
                        format_nested(agent, v, seen, depth + 1, gc)
                    ));
                }
                let ctor = read_prop(agent, obj_scoped.get(agent), "constructor", gc);
                let prefix = if let Ok(ctor_obj) = Object::try_from(ctor) {
                    let cname = read_prop(agent, ctor_obj, "name", gc);
                    if cname.is_string() {
                        let s = to_dom_string(agent, cname, gc).unwrap_or_default();
                        if !s.is_empty() && s != "Object" {
                            format!("{s} ")
                        } else {
                            String::new()
                        }
                    } else {
                        String::new()
                    }
                } else {
                    String::new()
                };
                if formatted.is_empty() {
                    format!("{prefix}{{}}")
                } else {
                    format!("{prefix}{{ {} }}", formatted.join(", "))
                }
            };
            seen.remove(&obj_scoped.get(agent));
            result
        }
    }
}

fn format_value(agent: &mut Agent, value: Value<'static>, gc: &mut GcScope<'_, '_>) -> String {
    if value.is_string() {
        return to_dom_string(agent, value, gc).unwrap_or_default();
    }
    let mut seen = HashSet::new();
    format_nested(agent, value, &mut seen, 0, gc)
}

fn convert_format_argument(
    agent: &mut Agent,
    value: Value<'static>,
    formatter: usize,
    gc: &mut GcScope<'_, '_>,
) -> Result<String, nova_vm::ecmascript::JsError<'static>> {
    if formatter != 0 && value.is_symbol() {
        return Ok("NaN".to_owned());
    }
    let function = with_storage_mut(agent, |storage| {
        storage.formatters.as_ref().unwrap()[formatter]
            .get(agent, gc.nogc())
            .unbind()
    });
    let mut arguments = [value, Value::from(10)];
    let length = if formatter == 1 { 2 } else { 1 };
    let converted = call_function(
        agent,
        function,
        Value::Undefined,
        Some(ArgumentsList::from_mut_slice(&mut arguments[..length])),
        gc.reborrow(),
    )
    .unbind()?;
    to_dom_string(agent, converted, gc)
}

fn format_args_slice(
    agent: &mut Agent,
    args: &[Global<Value<'static>>],
    gc: &mut GcScope<'_, '_>,
) -> Result<String, nova_vm::ecmascript::JsError<'static>> {
    if args.is_empty() {
        return Ok(String::new());
    }
    let first = args[0].get(agent, gc.nogc()).unbind();
    if first.is_string() && args.len() > 1 {
        let fmt = to_dom_string(agent, first, gc).unwrap_or_default();
        let chars: Vec<char> = fmt.chars().collect();
        let mut arg_index = 1usize;
        let mut result = String::with_capacity(fmt.len());
        let mut i = 0usize;
        let mut has_styles = false;

        while i < chars.len() {
            if chars[i] == '%' && i + 1 < chars.len() {
                let spec = chars[i + 1];
                if spec == '%' {
                    result.push('%');
                    i += 2;
                    continue;
                }
                if arg_index < args.len() {
                    let arg = args[arg_index].get(agent, gc.nogc()).unbind();
                    let handled = match spec {
                        's' | 'd' | 'i' | 'f' => {
                            let formatter = match spec {
                                's' => 0,
                                'd' | 'i' => 1,
                                _ => 2,
                            };
                            result.push_str(&convert_format_argument(agent, arg, formatter, gc)?);
                            true
                        }
                        'o' | 'O' => {
                            let mut seen = HashSet::new();
                            result.push_str(&format_nested(agent, arg, &mut seen, 0, gc));
                            true
                        }
                        'c' => {
                            if arg.is_string() {
                                let css = to_dom_string(agent, arg, gc).unwrap_or_default();
                                let ansi = css_to_ansi(&css);
                                if !ansi.is_empty() {
                                    result.push_str(&ansi);
                                    has_styles = true;
                                }
                            }
                            true
                        }
                        _ => false,
                    };
                    if handled {
                        arg_index += 1;
                        i += 2;
                        continue;
                    }
                }
            }
            result.push(chars[i]);
            i += 1;
        }
        if has_styles {
            result.push_str(ANSI_RESET);
        }
        for remaining in &args[arg_index..] {
            let v = remaining.get(agent, gc.nogc()).unbind();
            result.push(' ');
            result.push_str(&format_value(agent, v, gc));
        }
        return Ok(result);
    }

    let mut parts = Vec::with_capacity(args.len());
    for g in args {
        let v = g.get(agent, gc.nogc()).unbind();
        parts.push(format_value(agent, v, gc));
    }
    Ok(parts.join(" "))
}

fn root_args(agent: &mut Agent, args: ArgumentsList) -> Vec<Global<Value<'static>>> {
    (0..args.len())
        .map(|i| Global::new(agent, args.get(i).unbind()))
        .collect()
}

fn free_globals(agent: &mut Agent, globals: Vec<Global<Value<'static>>>) {
    for g in globals {
        let _ = g.take(agent);
    }
}

fn css_to_ansi(css: &str) -> String {
    let mut ansi = String::new();
    for prop in css.split(';') {
        let prop = prop.trim();
        if prop.is_empty() {
            continue;
        }
        if let Some((key, value)) = prop.split_once(':') {
            let key = key.trim().to_lowercase();
            let value = value.trim().to_lowercase();
            match key.as_str() {
                "color" => {
                    if let Some(code) = color_to_ansi(&value, false) {
                        ansi.push_str(&code);
                    }
                }
                "background-color" => {
                    if let Some(code) = color_to_ansi(&value, true) {
                        ansi.push_str(&code);
                    }
                }
                "font-weight" => {
                    if value == "bold" || value.parse::<i32>().unwrap_or(400) >= 700 {
                        ansi.push_str("\x1b[1m");
                    }
                }
                "font-style" => {
                    if value == "italic" {
                        ansi.push_str("\x1b[3m");
                    }
                }
                "text-decoration" if value.contains("underline") => {
                    ansi.push_str("\x1b[4m");
                }
                _ => {}
            }
        }
    }
    ansi
}

fn color_to_ansi(color: &str, is_background: bool) -> Option<String> {
    let base = if is_background { 40 } else { 30 };
    let bright_base = if is_background { 100 } else { 90 };
    match color {
        "black" => Some(format!("\x1b[{base}m")),
        "red" => Some(format!("\x1b[{}m", base + 1)),
        "green" => Some(format!("\x1b[{}m", base + 2)),
        "yellow" => Some(format!("\x1b[{}m", base + 3)),
        "blue" => Some(format!("\x1b[{}m", base + 4)),
        "magenta" => Some(format!("\x1b[{}m", base + 5)),
        "cyan" => Some(format!("\x1b[{}m", base + 6)),
        "white" => Some(format!("\x1b[{}m", base + 7)),
        "gray" | "grey" => Some(format!("\x1b[{bright_base}m")),
        _ => {
            if color.starts_with('#')
                && color.len() == 7
                && let Ok(r) = u8::from_str_radix(&color[1..3], 16)
                && let Ok(g) = u8::from_str_radix(&color[3..5], 16)
                && let Ok(b) = u8::from_str_radix(&color[5..7], 16)
            {
                let code = if is_background { 48 } else { 38 };
                return Some(format!("\x1b[{code};2;{r};{g};{b}m"));
            }
            if color.starts_with("rgb(") && color.ends_with(')') {
                let parts: Vec<&str> = color[4..color.len() - 1]
                    .split(',')
                    .map(|s| s.trim())
                    .collect();
                if parts.len() == 3
                    && let (Ok(r), Ok(g), Ok(b)) = (
                        parts[0].parse::<u8>(),
                        parts[1].parse::<u8>(),
                        parts[2].parse::<u8>(),
                    )
                {
                    let code = if is_background { 48 } else { 38 };
                    return Some(format!("\x1b[{code};2;{r};{g};{b}m"));
                }
            }
            None
        }
    }
}

fn fn_log<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    if args.is_empty() {
        return Ok(Value::Undefined);
    }
    let rooted = root_args(agent, args);
    let msg = format_args_slice(agent, &rooted, &mut gc);
    free_globals(agent, rooted);
    let msg = match msg {
        Ok(value) => value,
        Err(error) => return Err(error.bind(gc.into_nogc())),
    };
    let indent = get_indent(agent);
    write_stdout(agent, &format!("{indent}{msg}\n"));
    Ok(Value::Undefined)
}

fn fn_debug<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    if args.is_empty() {
        return Ok(Value::Undefined);
    }
    let rooted = root_args(agent, args);
    let msg = format_args_slice(agent, &rooted, &mut gc);
    free_globals(agent, rooted);
    let msg = match msg {
        Ok(value) => value,
        Err(error) => return Err(error.bind(gc.into_nogc())),
    };
    let indent = get_indent(agent);
    write_stdout(agent, &format!("{indent}{ANSI_CYAN}{msg}{ANSI_RESET}\n"));
    Ok(Value::Undefined)
}

fn fn_info<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    if args.is_empty() {
        return Ok(Value::Undefined);
    }
    let rooted = root_args(agent, args);
    let msg = format_args_slice(agent, &rooted, &mut gc);
    free_globals(agent, rooted);
    let msg = match msg {
        Ok(value) => value,
        Err(error) => return Err(error.bind(gc.into_nogc())),
    };
    let indent = get_indent(agent);
    write_stdout(agent, &format!("{indent}{ANSI_BLUE}{msg}{ANSI_RESET}\n"));
    Ok(Value::Undefined)
}

fn fn_warn<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    if args.is_empty() {
        return Ok(Value::Undefined);
    }
    let rooted = root_args(agent, args);
    let msg = format_args_slice(agent, &rooted, &mut gc);
    free_globals(agent, rooted);
    let msg = match msg {
        Ok(value) => value,
        Err(error) => return Err(error.bind(gc.into_nogc())),
    };
    let indent = get_indent(agent);
    write_stderr(agent, &format!("{indent}{ANSI_YELLOW}{msg}{ANSI_RESET}\n"));
    Ok(Value::Undefined)
}

fn fn_error<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    if args.is_empty() {
        return Ok(Value::Undefined);
    }
    let rooted = root_args(agent, args);
    let msg = format_args_slice(agent, &rooted, &mut gc);
    free_globals(agent, rooted);
    let msg = match msg {
        Ok(value) => value,
        Err(error) => return Err(error.bind(gc.into_nogc())),
    };
    let indent = get_indent(agent);
    write_stderr(agent, &format!("{indent}{ANSI_RED}{msg}{ANSI_RESET}\n"));
    Ok(Value::Undefined)
}

fn fn_assert<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let cond = args.get(0).unbind();
    if is_truthy(agent, cond) {
        return Ok(Value::Undefined);
    }
    let message = if args.len() <= 1 {
        "Assertion failed".to_string()
    } else {
        let mut rest: Vec<Global<Value<'static>>> = (1..args.len())
            .map(|i| Global::new(agent, args.get(i).unbind()))
            .collect();
        let first = rest[0].get(agent, gc.nogc()).unbind();
        if first.is_string() {
            let s = to_dom_string(agent, first, &mut gc).unwrap_or_default();
            let prefixed =
                Value::from_string(agent, format!("Assertion failed: {s}"), gc.nogc()).unbind();
            let old = std::mem::replace(&mut rest[0], Global::new(agent, prefixed));
            let _ = old.take(agent);
        } else {
            let prefix = Value::from_static_str(agent, "Assertion failed", gc.nogc()).unbind();
            rest.insert(0, Global::new(agent, prefix));
        }
        let formatted = format_args_slice(agent, &rest, &mut gc);
        free_globals(agent, rest);

        match formatted {
            Ok(value) => value,
            Err(error) => return Err(error.bind(gc.into_nogc())),
        }
    };
    let indent = get_indent(agent);
    write_stderr(agent, &format!("{indent}{ANSI_RED}{message}{ANSI_RESET}\n"));
    Ok(Value::Undefined)
}

fn fn_clear<'gc>(
    agent: &mut Agent,
    _this: Value,
    _args: ArgumentsList,
    _gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    with_storage_mut(agent, |s| s.group_indent_level = 0);
    write_stdout(agent, "\x1B[2J\x1B[H");
    Ok(Value::Undefined)
}

fn extract_label(
    agent: &mut Agent,
    arg: Value<'static>,
    default_label: &str,
    gc: &mut GcScope<'_, '_>,
) -> Result<String, nova_vm::ecmascript::JsError<'static>> {
    if arg.is_undefined() {
        Ok(default_label.to_string())
    } else {
        to_dom_string(agent, arg, gc)
    }
}

fn extract_storage_label(
    agent: &mut Agent,
    value: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<(Vec<u16>, String), nova_vm::ecmascript::JsError<'static>> {
    if value.is_undefined() {
        return Ok(("default".encode_utf16().collect(), "default".to_owned()));
    }
    let text = value.to_string(agent, gc.reborrow()).unbind()?;
    Ok((
        text.as_wtf8(agent).to_ill_formed_utf16().collect(),
        text.to_string_lossy(agent).into_owned(),
    ))
}

fn fn_count<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let (label_key, label) = match extract_storage_label(agent, args.get(0).unbind(), &mut gc) {
        Ok(l) => l,
        Err(e) => return Err(e.bind(gc.into_nogc())),
    };
    let count = with_storage_mut(agent, |s| {
        let c = s.counters.entry(label_key.clone()).or_insert(0.0);
        *c += 1.0;
        *c
    });
    let indent = get_indent(agent);
    write_stdout(
        agent,
        &format!("{indent}{ANSI_BLUE}{label}: {count}{ANSI_RESET}\n"),
    );
    Ok(Value::Undefined)
}

fn fn_count_reset<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let (label_key, label) = match extract_storage_label(agent, args.get(0).unbind(), &mut gc) {
        Ok(l) => l,
        Err(e) => return Err(e.bind(gc.into_nogc())),
    };
    let existed = with_storage_mut(agent, |s| {
        if s.counters.contains_key(&label_key) {
            s.counters.insert(label_key.clone(), 0.0);
            true
        } else {
            false
        }
    });
    let indent = get_indent(agent);
    if !existed {
        write_stderr(
            agent,
            &format!("{indent}{ANSI_YELLOW}Count for '{label}' does not exist{ANSI_RESET}\n"),
        );
    }
    Ok(Value::Undefined)
}

fn fn_group<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let indent = get_indent(agent);
    if !args.is_empty() {
        let rooted = root_args(agent, args);
        let msg = format_args_slice(agent, &rooted, &mut gc);
        free_globals(agent, rooted);
        let msg = match msg {
            Ok(value) => value,
            Err(error) => return Err(error.bind(gc.into_nogc())),
        };
        if !msg.is_empty() {
            write_stdout(agent, &format!("{indent}{msg}\n"));
        }
    }
    with_storage_mut(agent, |s| s.group_indent_level += 1);
    Ok(Value::Undefined)
}

fn fn_group_end<'gc>(
    agent: &mut Agent,
    _this: Value,
    _args: ArgumentsList,
    _gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    with_storage_mut(agent, |s| {
        s.group_indent_level = s.group_indent_level.saturating_sub(1);
    });
    Ok(Value::Undefined)
}

fn fn_time<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let (label_key, label) = match extract_storage_label(agent, args.get(0).unbind(), &mut gc) {
        Ok(l) => l,
        Err(e) => return Err(e.bind(gc.into_nogc())),
    };
    let already_exists = with_storage_mut(agent, |s| {
        if s.timers.contains_key(&label_key) {
            true
        } else {
            s.timers.insert(label_key.clone(), Instant::now());
            false
        }
    });
    if already_exists {
        let indent = get_indent(agent);
        write_stderr(
            agent,
            &format!("{indent}{ANSI_YELLOW}Timer '{label}' already exists{ANSI_RESET}\n"),
        );
    }
    Ok(Value::Undefined)
}

fn fn_time_log<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let label_arg = args.get(0).unbind();
    let extra: Vec<Global<Value<'static>>> = if args.len() > 1 {
        (1..args.len())
            .map(|i| Global::new(agent, args.get(i).unbind()))
            .collect()
    } else {
        Vec::new()
    };
    let (label_key, label) = match extract_storage_label(agent, label_arg, &mut gc) {
        Ok(l) => l,
        Err(e) => {
            free_globals(agent, extra);
            return Err(e.bind(gc.into_nogc()));
        }
    };
    let extra_str = if extra.is_empty() {
        String::new()
    } else {
        let values = extra
            .iter()
            .map(|value| {
                let value = value.get(agent, gc.nogc()).unbind();
                format_value(agent, value, &mut gc)
            })
            .collect::<Vec<_>>()
            .join(" ");
        free_globals(agent, extra);
        values
    };
    let elapsed_opt = with_storage_mut(agent, |s| s.timers.get(&label_key).map(|t| t.elapsed()));
    let indent = get_indent(agent);
    match elapsed_opt {
        Some(elapsed) => {
            let ms = elapsed.as_millis();
            if extra_str.is_empty() {
                write_stdout(
                    agent,
                    &format!("{indent}{ANSI_BLUE}{label}: {ms}ms{ANSI_RESET}\n"),
                );
            } else {
                write_stdout(
                    agent,
                    &format!("{indent}{ANSI_BLUE}{label}: {ms}ms {extra_str}{ANSI_RESET}\n"),
                );
            }
        }
        None => {
            write_stderr(
                agent,
                &format!("{indent}{ANSI_YELLOW}Timer '{label}' does not exist{ANSI_RESET}\n"),
            );
        }
    }
    Ok(Value::Undefined)
}

fn fn_time_end<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let (label_key, label) = match extract_storage_label(agent, args.get(0).unbind(), &mut gc) {
        Ok(l) => l,
        Err(e) => return Err(e.bind(gc.into_nogc())),
    };
    let elapsed_opt = with_storage_mut(agent, |s| s.timers.remove(&label_key).map(|t| t.elapsed()));
    let indent = get_indent(agent);
    match elapsed_opt {
        Some(elapsed) => {
            let ms = elapsed.as_millis();
            write_stdout(
                agent,
                &format!("{indent}{ANSI_BLUE}{label}: {ms}ms{ANSI_RESET}\n"),
            );
        }
        None => {
            write_stderr(
                agent,
                &format!("{indent}{ANSI_YELLOW}Timer '{label}' does not exist{ANSI_RESET}\n"),
            );
        }
    }
    Ok(Value::Undefined)
}

fn fn_dir<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let options = args.get(1).unbind();
    if !options.is_undefined() && !options.is_null() && Object::try_from(options).is_err() {
        return Err(agent.throw_exception_with_static_message(
            nova_vm::ecmascript::ExceptionType::TypeError,
            "Console dir options must be an object",
            gc.into_nogc(),
        ));
    }
    let val = args.get(0).unbind();
    let mut seen = HashSet::new();
    let formatted = format_nested(agent, val, &mut seen, 0, &mut gc);
    let indent = get_indent(agent);
    write_stdout(agent, &format!("{indent}{formatted}\n"));
    Ok(Value::Undefined)
}

fn close_failed_iterator(
    agent: &mut Agent,
    iterator: Object<'static>,
    mut error: NativeConversionError,
    gc: &mut GcScope<'_, '_>,
) -> NativeConversionError {
    let reason = error.value.map(|value| value.scope(agent, gc.nogc()));
    let iterator = iterator.scope(agent, gc.nogc());
    let key = PropertyKey::from_static_str(agent, "return", gc.nogc()).unbind();
    let object = iterator.get(agent);
    if let Ok(value) = object
        .internal_get(agent, key, Value::from(object), gc.reborrow())
        .unbind()
        && let Ok(function) = Function::try_from(value)
    {
        let object = iterator.get(agent);
        let _ = call_function(agent, function, Value::from(object), None, gc.reborrow());
    }
    if let Some(reason) = reason {
        error.value = Some(reason.get(agent));
    }
    error
}

fn for_each_js_iterable(
    agent: &mut Agent,
    iterable: Object<'static>,
    iterator_fn: Function<'static>,
    gc: &mut GcScope<'_, '_>,
    action: &mut impl FnMut(
        &mut Agent,
        Value<'static>,
        &mut GcScope<'_, '_>,
    ) -> Result<(), NativeConversionError>,
) -> Result<(), NativeConversionError> {
    let iter_val = call_function(
        agent,
        iterator_fn,
        Value::from(iterable),
        None,
        gc.reborrow(),
    )
    .unbind()
    .map_err(|error| NativeConversionError::value(error.value().unbind()))?;
    let iterator = Object::try_from(iter_val)
        .map_err(|_| NativeConversionError::type_error("Iterator result is not an object"))?;
    let iterator = iterator.scope(agent, gc.nogc());
    let next_key = PropertyKey::from_static_str(agent, "next", gc.nogc()).unbind();
    let object = iterator.get(agent);
    let next = object
        .internal_get(agent, next_key, Value::from(object), gc.reborrow())
        .unbind()
        .map_err(|error| NativeConversionError::value(error.value().unbind()))?;
    let next = Function::try_from(next)
        .map_err(|_| NativeConversionError::type_error("Iterator next is not callable"))?;
    let next = next.scope(agent, gc.nogc());
    loop {
        let object = iterator.get(agent);
        let step = call_function(
            agent,
            next.get(agent),
            Value::from(object),
            None,
            gc.reborrow(),
        )
        .unbind()
        .map_err(|error| NativeConversionError::value(error.value().unbind()))?;
        let step = Object::try_from(step)
            .map_err(|_| NativeConversionError::type_error("Iterator result is not an object"))?;
        let step = step.scope(agent, gc.nogc());
        let key = PropertyKey::from_static_str(agent, "done", gc.nogc()).unbind();
        let object = step.get(agent);
        let done = object
            .internal_get(agent, key, Value::from(object), gc.reborrow())
            .unbind()
            .map_err(|error| NativeConversionError::value(error.value().unbind()))?;
        if is_truthy(agent, done) {
            return Ok(());
        }
        let key = PropertyKey::from_static_str(agent, "value", gc.nogc()).unbind();
        let object = step.get(agent);
        let value = object
            .internal_get(agent, key, Value::from(object), gc.reborrow())
            .unbind()
            .map_err(|error| NativeConversionError::value(error.value().unbind()))?;
        if let Err(error) = action(agent, value, gc) {
            return Err(close_failed_iterator(agent, iterator.get(agent), error, gc));
        }
    }
}

fn fn_table<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let data = args.get(0).unbind();
    let props_arg = args.get(1).unbind();
    let data_scoped = data.scope(agent, gc.nogc());
    let props_scoped = props_arg.scope(agent, gc.nogc());

    let filter_cols = if props_scoped.get(agent).is_undefined() {
        None
    } else {
        let value = props_scoped.get(agent);
        let Ok(object) = Object::try_from(value) else {
            return Err(agent.throw_exception_with_static_message(
                nova_vm::ecmascript::ExceptionType::TypeError,
                "Table properties must be an iterable object",
                gc.into_nogc(),
            ));
        };
        let object = object.scope(agent, gc.nogc());
        let value = object.get(agent);
        let key = PropertyKey::Symbol(WellKnownSymbols::Iterator.into());
        let method = match value
            .internal_get(agent, key, Value::from(value), gc.reborrow())
            .unbind()
        {
            Ok(value) => value,
            Err(error) => return Err(error.bind(gc.into_nogc())),
        };
        let Ok(method) = Function::try_from(method) else {
            return Err(agent.throw_exception_with_static_message(
                nova_vm::ecmascript::ExceptionType::TypeError,
                "Table properties must be iterable",
                gc.into_nogc(),
            ));
        };
        let mut columns = Vec::new();
        if let Err(error) = for_each_js_iterable(
            agent,
            object.get(agent),
            method,
            &mut gc,
            &mut |agent, value, gc| {
                columns.push(
                    to_dom_string(agent, value, gc)
                        .map_err(|error| NativeConversionError::value(error.value()))?,
                );
                Ok(())
            },
        ) {
            return Err(error.throw(agent, gc));
        }
        Some(columns)
    };

    let dv = data_scoped.get(agent);
    let indent = get_indent(agent);
    if dv.is_undefined() || dv.is_null() || Object::try_from(dv).is_err() {
        let s = format_value(agent, dv, &mut gc);
        write_stdout(agent, &format!("{indent}{s}\n"));
        return Ok(Value::Undefined);
    }

    let mut rows: Vec<(String, Vec<(String, String)>)> = Vec::new();
    let mut col_names: Vec<String> = Vec::new();
    let mut col_set: HashSet<String> = HashSet::new();

    if Array::try_from(dv).is_ok() {
        let arr_obj = Object::try_from(dv).unwrap();
        let arr_scoped = arr_obj.scope(agent, gc.nogc());
        let len = read_prop(agent, arr_obj, "length", &mut gc)
            .to_number(agent, gc.reborrow())
            .unbind()
            .ok()
            .map(|n| n.into_f64(agent).max(0.0) as usize)
            .unwrap_or(0);
        if len == 0 {
            write_stdout(agent, &format!("{indent}[]\n"));
            return Ok(Value::Undefined);
        }
        for i in 0..len {
            let item = arr_scoped
                .get(agent)
                .internal_get(
                    agent,
                    PropertyKey::from(i as u32),
                    Value::from(arr_scoped.get(agent)),
                    gc.reborrow(),
                )
                .unbind()
                .unwrap_or(Value::Undefined);
            if let Ok(row_obj) = Object::try_from(item) {
                let entries = collect_enumerable_entries(agent, row_obj, &mut gc);
                let mut row_cells = Vec::new();
                for (k, vg) in entries {
                    let v = vg.take(agent);
                    if let Some(ref f) = filter_cols
                        && !f.contains(&k)
                    {
                        continue;
                    }
                    if col_set.insert(k.clone()) {
                        col_names.push(k.clone());
                    }
                    row_cells.push((k, format_value(agent, v, &mut gc)));
                }
                rows.push((i.to_string(), row_cells));
            } else {
                let key = "Values".to_string();
                if col_set.insert(key.clone()) {
                    col_names.push(key.clone());
                }
                rows.push((
                    i.to_string(),
                    vec![(key, format_value(agent, item, &mut gc))],
                ));
            }
        }
    } else if let Ok(obj) = Object::try_from(dv) {
        let entries = collect_enumerable_entries(agent, obj, &mut gc);
        if entries.is_empty() {
            write_stdout(agent, &format!("{indent}{{}}\n"));
            return Ok(Value::Undefined);
        }
        let key_col = "Values".to_string();
        col_names.push(key_col.clone());
        for (k, vg) in entries {
            let v = vg.take(agent);
            rows.push((k, vec![(key_col.clone(), format_value(agent, v, &mut gc))]));
        }
    }

    if let Some(ref f) = filter_cols {
        col_names = f.clone();
    }

    let mut table: Vec<Vec<String>> = Vec::with_capacity(rows.len() + 1);
    let mut header = Vec::with_capacity(col_names.len() + 1);
    header.push("(index)".to_string());
    header.extend(col_names.iter().cloned());
    table.push(header);

    for (idx, cells) in rows {
        let mut row = Vec::with_capacity(col_names.len() + 1);
        row.push(idx);
        for col in &col_names {
            let val = cells
                .iter()
                .find(|(k, _)| k == col)
                .map(|(_, v)| v.clone())
                .unwrap_or_default();
            row.push(val);
        }
        table.push(row);
    }

    let num_cols = table[0].len();
    let mut widths = vec![0usize; num_cols];
    for row in &table {
        for (c, cell) in row.iter().enumerate() {
            widths[c] = widths[c].max(cell.chars().count());
        }
    }

    let mut out = String::new();
    for (r_idx, row) in table.iter().enumerate() {
        if r_idx > 0 {
            out.push('\n');
        }
        out.push_str(&indent);
        for (c, cell) in row.iter().enumerate() {
            if c > 0 {
                out.push_str(" | ");
            }
            out.push_str(cell);
            let pad = widths[c].saturating_sub(cell.chars().count());
            for _ in 0..pad {
                out.push(' ');
            }
        }
    }
    out.push('\n');
    write_stdout(agent, &out);
    Ok(Value::Undefined)
}

fn capture_trace(agent: &Agent, gc: &GcScope<'_, '_>) -> String {
    agent
        .stack_function_names(gc.nogc())
        .into_iter()
        .map(|name| {
            format!(
                "    at {}",
                if name.is_empty() {
                    "<anonymous>"
                } else {
                    &name
                }
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn fn_trace<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let msg = if args.is_empty() {
        "Trace".to_string()
    } else {
        let rooted = root_args(agent, args);
        let s = format_args_slice(agent, &rooted, &mut gc);
        free_globals(agent, rooted);

        match s {
            Ok(value) => value,
            Err(error) => return Err(error.bind(gc.into_nogc())),
        }
    };
    let indent = get_indent(agent);
    let stack = capture_trace(agent, &gc);
    write_stderr(
        agent,
        &format!("{ANSI_CYAN}{indent}{msg}\n{stack}{ANSI_RESET}\n"),
    );
    Ok(Value::Undefined)
}

fn fn_profile<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let label = match extract_label(agent, args.get(0).unbind(), "Profile", &mut gc) {
        Ok(l) => {
            if l.is_empty() {
                "Profile".to_string()
            } else {
                l
            }
        }
        Err(e) => return Err(e.bind(gc.into_nogc())),
    };
    let indent = get_indent(agent);
    write_stdout(
        agent,
        &format!("{indent}{ANSI_BLUE}Profile '{label}' started{ANSI_RESET}\n"),
    );
    Ok(Value::Undefined)
}

fn fn_profile_end<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let label = match extract_label(agent, args.get(0).unbind(), "Profile", &mut gc) {
        Ok(l) => {
            if l.is_empty() {
                "Profile".to_string()
            } else {
                l
            }
        }
        Err(e) => return Err(e.bind(gc.into_nogc())),
    };
    let indent = get_indent(agent);
    write_stdout(
        agent,
        &format!("{indent}{ANSI_BLUE}Profile '{label}' finished{ANSI_RESET}\n"),
    );
    Ok(Value::Undefined)
}

fn fn_time_stamp<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let label = match extract_label(agent, args.get(0).unbind(), "timestamp", &mut gc) {
        Ok(l) => {
            if l.is_empty() {
                "timestamp".to_string()
            } else {
                l
            }
        }
        Err(e) => return Err(e.bind(gc.into_nogc())),
    };
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let indent = get_indent(agent);
    write_stdout(
        agent,
        &format!("{indent}{ANSI_BLUE}{label}: {now_ms}ms{ANSI_RESET}\n"),
    );
    Ok(Value::Undefined)
}

fn read_line_stdin() -> Option<String> {
    let mut input = String::new();
    match stdin().read_line(&mut input) {
        Ok(0) | Err(_) => None,
        Ok(_) => Some(input.trim_end_matches(&['\r', '\n'][..]).to_string()),
    }
}

fn fn_prompt<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let msg_arg = args.get(0).unbind();
    let default_arg = args.get(1).unbind();
    let default_scoped = default_arg.scope(agent, gc.nogc());
    let msg = match extract_label(agent, msg_arg, "Prompt", &mut gc) {
        Ok(m) => m,
        Err(e) => return Err(e.bind(gc.into_nogc())),
    };
    let def_val = default_scoped.get(agent);
    let default_str = if def_val.is_undefined() {
        None
    } else {
        match to_dom_string(agent, def_val, &mut gc) {
            Ok(s) => Some(s),
            Err(e) => return Err(e.bind(gc.into_nogc())),
        }
    };
    let suffix = match &default_str {
        Some(d) => format!(" [{d}] "),
        None => " ".to_string(),
    };
    write_stdout(agent, &format!("{msg}{suffix}"));
    match read_line_stdin() {
        None => match default_str {
            Some(d) => Ok(Value::from_string(agent, d, gc.into_nogc())),
            None => Ok(Value::Null),
        },
        Some(line) if line.is_empty() => match default_str {
            Some(d) => Ok(Value::from_string(agent, d, gc.into_nogc())),
            None => Ok(Value::from_string(agent, line, gc.into_nogc())),
        },
        Some(line) => Ok(Value::from_string(agent, line, gc.into_nogc())),
    }
}

fn fn_confirm<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let msg = match extract_label(agent, args.get(0).unbind(), "Confirm", &mut gc) {
        Ok(m) => m,
        Err(e) => return Err(e.bind(gc.into_nogc())),
    };
    write_stdout(agent, &format!("{msg} [y/N] "));
    let yes = match read_line_stdin() {
        None => false,
        Some(line) => {
            let norm = line.trim().to_ascii_lowercase();
            norm == "y" || norm == "yes"
        }
    };
    Ok(Value::Boolean(yes))
}

fn fn_alert<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let msg = match extract_label(agent, args.get(0).unbind(), "Alert", &mut gc) {
        Ok(m) => m,
        Err(e) => return Err(e.bind(gc.into_nogc())),
    };
    write_stdout(agent, &format!("{msg} [Enter] "));
    let _ = read_line_stdin();
    Ok(Value::Undefined)
}

fn install_fn(
    agent: &mut Agent,
    target: Object<'static>,
    name: &'static str,
    func: for<'gc> fn(
        &mut Agent,
        Value,
        ArgumentsList,
        GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>>,
    arity: u32,
    enumerable: bool,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<()> {
    let target_scoped = target.scope(agent, gc.nogc());
    let f = create_builtin_function(
        agent,
        Behaviour::Regular(func),
        BuiltinFunctionArgs::new(arity, name),
        gc.nogc(),
    );
    define_value_property(
        agent,
        target_scoped.get(agent),
        name,
        Value::from(f).unbind(),
        enumerable,
        gc,
    )
}

fn init_console_module(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<Vec<(&'static str, Value<'static>)>> {
    let global = agent.current_global_object(gc.nogc()).unbind();
    let global_scoped = global.scope(agent, gc.nogc());
    let mut formatters = Vec::new();
    for name in ["String", "parseInt", "parseFloat"] {
        let key = PropertyKey::from_static_str(agent, name, gc.nogc()).unbind();
        let object = global_scoped.get(agent);
        let value = object
            .internal_get(agent, key, Value::from(object), gc.reborrow())
            .unbind()
            .map_err(|_| {
                RuntimeError::runtime_error("Could not capture console formatting intrinsic")
            })?;
        let function = Function::try_from(value).expect("ECMAScript formatter intrinsic");
        formatters.push(Global::new(agent, function));
    }
    with_storage_mut(agent, |storage| {
        storage.formatters = Some(formatters.try_into().ok().unwrap())
    });
    let namespace_prototype = OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind();
    let namespace_prototype = namespace_prototype.scope(agent, gc.nogc());
    let console_obj = OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind();
    let console_scoped = console_obj.scope(agent, gc.nogc());
    Object::from(console_scoped.get(agent))
        .internal_set_prototype_of(
            agent,
            Some(Object::from(namespace_prototype.get(agent))),
            gc.reborrow(),
        )
        .unbind()
        .map_err(|_| RuntimeError::runtime_error("Could not set console namespace prototype"))?;

    type ConsoleMethod = for<'gc> fn(
        &mut Agent,
        Value,
        ArgumentsList,
        GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>>;
    let methods: [(&str, ConsoleMethod, u32); 19] = [
        ("log", fn_log, 0),
        ("debug", fn_debug, 0),
        ("info", fn_info, 0),
        ("warn", fn_warn, 0),
        ("error", fn_error, 0),
        ("assert", fn_assert, 0),
        ("clear", fn_clear, 0),
        ("count", fn_count, 0),
        ("countReset", fn_count_reset, 0),
        ("group", fn_group, 0),
        ("groupCollapsed", fn_group, 0),
        ("groupEnd", fn_group_end, 0),
        ("table", fn_table, 0),
        ("dir", fn_dir, 0),
        ("dirxml", fn_log, 0),
        ("time", fn_time, 0),
        ("timeLog", fn_time_log, 0),
        ("timeEnd", fn_time_end, 0),
        ("trace", fn_trace, 0),
    ];

    for (name, func, arity) in methods {
        install_fn(
            agent,
            Object::from(console_scoped.get(agent)),
            name,
            func,
            arity,
            true,
            gc,
        )?;
    }

    install_fn(
        agent,
        Object::from(console_scoped.get(agent)),
        "profile",
        fn_profile,
        0,
        true,
        gc,
    )?;
    install_fn(
        agent,
        Object::from(console_scoped.get(agent)),
        "profileEnd",
        fn_profile_end,
        0,
        true,
        gc,
    )?;
    install_fn(
        agent,
        Object::from(console_scoped.get(agent)),
        "timeStamp",
        fn_time_stamp,
        0,
        true,
        gc,
    )?;

    let tag_key = PropertyKey::Symbol(WellKnownSymbols::ToStringTag.into());
    let tag_val = Value::from_static_str(agent, "console", gc.nogc()).unbind();
    let _ = Object::from(console_scoped.get(agent)).internal_define_own_property(
        agent,
        tag_key,
        PropertyDescriptor {
            value: Some(tag_val),
            writable: Some(false),
            enumerable: Some(false),
            configurable: Some(true),
            ..Default::default()
        },
        gc.reborrow(),
    );

    let global = agent.current_global_object(gc.nogc()).unbind();
    let global_scoped = global.scope(agent, gc.nogc());
    let console_val = Value::from(console_scoped.get(agent));
    define_value_property(
        agent,
        global_scoped.get(agent),
        "console",
        console_val,
        false,
        gc,
    )?;
    install_fn(
        agent,
        global_scoped.get(agent),
        "prompt",
        fn_prompt,
        0,
        false,
        gc,
    )?;
    install_fn(
        agent,
        global_scoped.get(agent),
        "confirm",
        fn_confirm,
        0,
        false,
        gc,
    )?;
    install_fn(
        agent,
        global_scoped.get(agent),
        "alert",
        fn_alert,
        0,
        false,
        gc,
    )?;

    Ok(vec![("console", console_val)])
}

#[derive(Default)]
pub struct ConsoleExt;

impl ConsoleExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        Extension {
            id: "andromeda:console",
            dependencies: &[],
            ops: vec![],
            storage: Some(Box::new(|storage: &mut OpsStorage| {
                storage.insert(ConsoleStorage::default());
            })),
            files: vec![],
            modules: const {
                &[ExtensionModule::native(
                    "andromeda:console",
                    init_console_module,
                )]
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use andromeda_core::{HostData, Runtime, RuntimeConfig, RuntimeFile};
    use andromeda_native::NativeModuleBuilder;
    use std::sync::mpsc;

    fn format<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let rooted = root_args(agent, args);
        let result = format_args_slice(agent, &rooted, &mut gc);
        free_globals(agent, rooted);
        match result {
            Ok(value) => Ok(Value::from_string(agent, value, gc.into_nogc())),
            Err(error) => Err(error.bind(gc.into_nogc())),
        }
    }

    fn stack<'gc>(
        agent: &mut Agent,
        _this: Value,
        _args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let trace = capture_trace(agent, &gc);
        Ok(Value::from_string(agent, trace, gc.into_nogc()))
    }

    fn init(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
    ) -> RuntimeResult<Vec<(&'static str, Value<'static>)>> {
        let mut builder = NativeModuleBuilder::new(agent, gc);
        builder.function("format", 0, format);
        builder.function("stack", 0, stack);
        Ok(builder.build())
    }

    #[test]
    fn console_formatter_and_webidl_contracts() {
        let (sender, receiver) = mpsc::channel();
        let runtime = Runtime::try_new(
            RuntimeConfig {
                files: vec![RuntimeFile::Source {
                    path: "memory:///console-conformance.js".into(),
                    content: include_str!("../tests/formatter.js").into(),
                }],
                extensions: vec![ConsoleExt::new_extension(), Extension {
                    id: "andromeda:console-test", dependencies: &[], ops: vec![], storage: None, files: vec![],
                    modules: const { &[ExtensionModule::native("andromeda:console-test", init)] },
                }],
                builtins: vec![], eventloop_handler: |(), _, _, _| {}, macro_task_rx: receiver,
                no_strict: false, verbose: false, import_map: None, module_loader: None,
                pre_tick_hook: None, jsx_import_source: None,
            },
            HostData::new(sender),
        ).unwrap();
        let mut output = runtime.run();
        if let Err(andromeda_core::RuntimeFailure::JavaScript(error)) = output.result {
            let message = output.agent.run_in_realm(&output.realm_root, |agent, gc| {
                error
                    .value()
                    .string_repr(agent, gc)
                    .to_string_lossy(agent)
                    .into_owned()
            });
            panic!("{message}");
        }
        assert!(output.result.is_ok(), "{:?}", output.result);
    }
}
