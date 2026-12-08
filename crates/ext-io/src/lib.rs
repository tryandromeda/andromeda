// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Error kinds shared by the filesystem and socket modules.

use std::{
    collections::HashMap,
    io::{Error, ErrorKind},
};

use andromeda_core::{ExtensionHostData, ExtensionModule, RuntimeResult};
use andromeda_native::{JsError, define_value_property};
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, Behaviour, BuiltinFunctionArgs, ExceptionType, InternalMethods,
        JsResult, Object, OrdinaryObject, PropertyKey, Value, create_builtin_function,
    },
    engine::{Bindable, GcScope, Global, Scopable},
};

pub const FILESYSTEM_SOURCE: &str = include_str!("fs.ts");

pub const IO_MODULE: ExtensionModule =
    ExtensionModule::new("andromeda-internal:io", include_str!("./io.ts"));

pub const ERROR_NAMES: &[&str] = &[
    "AddrInUse",
    "AddrNotAvailable",
    "AlreadyExists",
    "BadResource",
    "BrokenPipe",
    "Busy",
    "ConnectionAborted",
    "ConnectionRefused",
    "ConnectionReset",
    "FilesystemLoop",
    "Http",
    "Interrupted",
    "InvalidData",
    "IsADirectory",
    "NetworkUnreachable",
    "NotADirectory",
    "NotCapable",
    "NotConnected",
    "NotFound",
    "NotSupported",
    "PermissionDenied",
    "TimedOut",
    "UnexpectedEof",
    "WouldBlock",
    "WriteZero",
];

struct SharedIoErrors {
    namespace: Global<Object<'static>>,
    prototypes: HashMap<&'static str, Global<Object<'static>>>,
}

fn get_error_prototype(agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Option<Object<'static>> {
    let global = agent.current_global_object(gc.nogc()).unbind();
    let err_key = PropertyKey::from_static_str(agent, "Error", gc.nogc()).unbind();
    let err_val = global
        .internal_get(agent, err_key, Value::from(global), gc.reborrow())
        .unbind()
        .ok()?;
    let err_obj = Object::try_from(err_val).ok()?;
    let proto_key = PropertyKey::from_static_str(agent, "prototype", gc.nogc()).unbind();
    let proto_val = err_obj
        .internal_get(agent, proto_key, Value::from(err_obj), gc.reborrow())
        .unbind()
        .ok()?;
    Object::try_from(proto_val).ok()
}

fn io_error_ctor<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    new_target: Option<Object>,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Some(target) = new_target else {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "I/O error constructor requires 'new'",
            gc.into_nogc(),
        ));
    };
    let target_scoped = target.scope(agent, gc.nogc());
    let message_arg = args.get(0).unbind();
    let msg = if message_arg.is_undefined() {
        String::new()
    } else {
        let s = message_arg.to_string(agent, gc.reborrow()).unbind()?;
        s.as_str(agent).unwrap_or("").to_string()
    };

    let proto_key = PropertyKey::from_static_str(agent, "prototype", gc.nogc()).unbind();
    let proto_val = target_scoped
        .get(agent)
        .internal_get(
            agent,
            proto_key,
            Value::from(target_scoped.get(agent)).unbind(),
            gc.reborrow(),
        )
        .unbind()?;
    let proto = Object::try_from(proto_val)
        .ok()
        .or_else(|| get_error_prototype(agent, &mut gc));

    let name_key = PropertyKey::from_static_str(agent, "name", gc.nogc()).unbind();
    let name_val = target_scoped
        .get(agent)
        .internal_get(
            agent,
            name_key,
            Value::from(target_scoped.get(agent)).unbind(),
            gc.reborrow(),
        )
        .unbind()?;

    let obj = OrdinaryObject::create_object(agent, proto, &[])
        .expect("allocate error object")
        .unbind();
    let obj_obj = Object::from(obj);
    let obj_scoped = obj_obj.scope(agent, gc.nogc());
    let _ = define_value_property(
        agent,
        obj_scoped.get(agent),
        "name",
        name_val,
        false,
        &mut gc,
    );
    let msg_val = Value::from_string(agent, msg, gc.nogc()).unbind();
    let _ = define_value_property(
        agent,
        obj_scoped.get(agent),
        "message",
        msg_val,
        false,
        &mut gc,
    );
    Ok(Value::from(obj_scoped.get(agent)).bind(gc.into_nogc()))
}

/// Return the shared `errors` namespace object for the current realm, initializing it on first use.
pub fn get_or_init_io_errors(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<Object<'static>> {
    {
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let storage = host_data.storage.borrow();
        if let Some(shared) = storage.get::<SharedIoErrors>() {
            return Ok(shared.namespace.get(agent, gc.nogc()).unbind());
        }
    }

    let err_proto = get_error_prototype(agent, gc);
    let namespace = Object::from(OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind());
    let ns_scoped = namespace.scope(agent, gc.nogc());
    let mut prototypes = HashMap::with_capacity(ERROR_NAMES.len());

    for &name in ERROR_NAMES {
        let ctor_fn = create_builtin_function(
            agent,
            Behaviour::Constructor(io_error_ctor),
            BuiltinFunctionArgs::new(1, name),
            gc.nogc(),
        )
        .unbind();
        let ctor_obj = Object::from(ctor_fn);
        let ctor_scoped = ctor_obj.scope(agent, gc.nogc());

        let proto_obj = Object::from(
            OrdinaryObject::create_object(agent, err_proto, &[])
                .expect("allocate error prototype")
                .unbind(),
        );
        let proto_scoped = proto_obj.scope(agent, gc.nogc());

        let name_val = Value::from_static_str(agent, name, gc.nogc()).unbind();
        define_value_property(agent, proto_scoped.get(agent), "name", name_val, false, gc)?;
        define_value_property(
            agent,
            proto_scoped.get(agent),
            "constructor",
            Value::from(ctor_scoped.get(agent)),
            false,
            gc,
        )?;
        define_value_property(
            agent,
            ctor_scoped.get(agent),
            "prototype",
            Value::from(proto_scoped.get(agent)),
            false,
            gc,
        )?;
        define_value_property(
            agent,
            ns_scoped.get(agent),
            name,
            Value::from(ctor_scoped.get(agent)),
            true,
            gc,
        )?;

        prototypes.insert(name, Global::new(agent, proto_scoped.get(agent).unbind()));
    }

    let ns_obj = ns_scoped.get(agent).unbind();
    let ns_global = Global::new(agent, ns_obj);
    let host_data = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap();
    host_data.storage.borrow_mut().insert(SharedIoErrors {
        namespace: ns_global,
        prototypes,
    });
    Ok(ns_obj)
}

/// Convert a formatted error string into the matching JavaScript Error instance.
pub fn io_error_value(agent: &mut Agent, text: &str, gc: &mut GcScope<'_, '_>) -> Value<'static> {
    let _ = get_or_init_io_errors(agent, gc);
    let (kind, message) = match text.split_once(": ") {
        Some((k, m)) => (k, m),
        None => ("", text),
    };

    let proto_opt = {
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let storage = host_data.storage.borrow();
        storage
            .get::<SharedIoErrors>()
            .and_then(|shared| shared.prototypes.get(kind))
            .map(|g| g.get(agent, gc.nogc()).unbind())
    };

    if let Some(proto) = proto_opt {
        let obj = Object::from(
            OrdinaryObject::create_object(agent, Some(proto), &[])
                .expect("allocate error instance")
                .unbind(),
        );
        let obj_scoped = obj.scope(agent, gc.nogc());
        let name_val = Value::from_string(agent, kind.to_string(), gc.nogc()).unbind();
        let msg_val = Value::from_string(agent, message.to_string(), gc.nogc()).unbind();
        let _ = define_value_property(agent, obj_scoped.get(agent), "name", name_val, false, gc);
        let _ = define_value_property(agent, obj_scoped.get(agent), "message", msg_val, false, gc);
        return Value::from(obj_scoped.get(agent)).unbind();
    }

    let exc_type = if kind == "TypeError" {
        ExceptionType::TypeError
    } else {
        ExceptionType::Error
    };
    let msg = if kind == "Error" || kind == "TypeError" {
        message
    } else {
        text
    };
    agent
        .throw_exception(exc_type, msg.to_string(), gc.nogc())
        .value()
        .unbind()
}

/// Convert a formatted error string into a throwable `JsError`.
pub fn io_error_js(agent: &mut Agent, text: &str, gc: &mut GcScope<'_, '_>) -> JsError {
    JsError::value(io_error_value(agent, text, gc))
}

/// The JavaScript error class name for an I/O error.
pub fn error_kind_name(error: &Error) -> &'static str {
    #[cfg(unix)]
    if let Some(code) = error.raw_os_error() {
        // ErrorKind::FilesystemLoop isn't stable yet.
        if code == libc_codes::ELOOP {
            return "FilesystemLoop";
        }
    }
    match error.kind() {
        ErrorKind::NotFound => "NotFound",
        ErrorKind::PermissionDenied => "PermissionDenied",
        ErrorKind::ConnectionRefused => "ConnectionRefused",
        ErrorKind::ConnectionReset => "ConnectionReset",
        ErrorKind::ConnectionAborted => "ConnectionAborted",
        ErrorKind::NotConnected => "NotConnected",
        ErrorKind::AddrInUse => "AddrInUse",
        ErrorKind::AddrNotAvailable => "AddrNotAvailable",
        ErrorKind::BrokenPipe => "BrokenPipe",
        ErrorKind::AlreadyExists => "AlreadyExists",
        ErrorKind::WouldBlock => "WouldBlock",
        ErrorKind::InvalidData => "InvalidData",
        ErrorKind::TimedOut => "TimedOut",
        ErrorKind::Interrupted => "Interrupted",
        ErrorKind::WriteZero => "WriteZero",
        ErrorKind::UnexpectedEof => "UnexpectedEof",
        ErrorKind::IsADirectory => "IsADirectory",
        ErrorKind::NotADirectory => "NotADirectory",
        ErrorKind::NetworkUnreachable => "NetworkUnreachable",
        ErrorKind::ResourceBusy => "Busy",
        ErrorKind::Unsupported => "NotSupported",
        _ => "Error",
    }
}

/// Format an I/O error with its kind name and context for `io_error_value`.
pub fn io_error_message(error: &Error, context: &str) -> String {
    format!("{}: {error}, {context}", error_kind_name(error))
}

#[cfg(unix)]
mod libc_codes {
    // Stable POSIX value on Linux and macOS, to avoid a libc dependency
    #[cfg(target_os = "linux")]
    pub const ELOOP: i32 = 40;
    #[cfg(not(target_os = "linux"))]
    pub const ELOOP: i32 = 62;
}
