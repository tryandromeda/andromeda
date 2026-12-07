// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::any::Any;

use andromeda_core::{RuntimeError, RuntimeResult};
use nova_vm::{
    ecmascript::{
        Agent, Behaviour, BuiltinFunctionArgs, ConstructorFn, EmbedderObject, Function,
        InternalMethods, Object, OrdinaryObject, PropertyDescriptor, PropertyKey, RegularFn, Value,
        bound_function_create, create_builtin_function,
    },
    engine::{Bindable, GcScope},
    heap::WellKnownSymbols,
};

/// Define a configurable, writable data property directly on a Nova object.
pub fn define_value_property(
    agent: &mut Agent,
    target: Object,
    name: &'static str,
    value: Value,
    enumerable: bool,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<()> {
    let key = PropertyKey::from_static_str(agent, name, gc.nogc());
    let ok = target
        .internal_define_own_property(
            agent,
            key.unbind(),
            PropertyDescriptor {
                value: Some(value.unbind()),
                writable: Some(true),
                enumerable: Some(enumerable),
                configurable: Some(true),
                ..Default::default()
            },
            gc.reborrow(),
        )
        .unbind()
        .unwrap_or(false);
    if ok {
        Ok(())
    } else {
        RuntimeError::extension_error(name, "Failed to define native property").into_result()
    }
}

pub fn finish_webidl_class(
    agent: &mut Agent,
    target: Object,
    name: &'static str,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<()> {
    let keys = target
        .internal_own_property_keys(agent, gc.reborrow())
        .unbind()
        .map_err(|_| {
            RuntimeError::extension_error(name, "Failed to inspect interface properties").boxed()
        })?;
    let constructor = PropertyKey::from_static_str(agent, "constructor", gc.nogc()).unbind();
    for key in keys {
        if key == constructor || matches!(key, PropertyKey::Symbol(_)) {
            continue;
        }
        let Some(mut descriptor) = target
            .internal_get_own_property(agent, key, gc.reborrow())
            .unbind()
            .map_err(|_| {
                RuntimeError::extension_error(name, "Failed to inspect interface member").boxed()
            })?
        else {
            continue;
        };
        descriptor.enumerable = Some(true);
        target
            .internal_define_own_property(agent, key, descriptor, gc.reborrow())
            .unbind()
            .map_err(|_| {
                RuntimeError::extension_error(name, "Failed to define interface member").boxed()
            })?;
    }
    let tag = Value::from_static_str(agent, name, gc.nogc()).unbind();
    target
        .internal_define_own_property(
            agent,
            PropertyKey::Symbol(WellKnownSymbols::ToStringTag.into()),
            PropertyDescriptor {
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
            RuntimeError::extension_error(name, "Failed to define interface tag").boxed()
        })?;
    Ok(())
}

/// Create a Nova BuiltinFunction and define it on a target object.
pub fn define_method(
    agent: &mut Agent,
    target: Object,
    name: &'static str,
    function: RegularFn,
    arity: u32,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<()> {
    let func = create_builtin_function(
        agent,
        Behaviour::Regular(function),
        BuiltinFunctionArgs::new(arity, name),
        gc.nogc(),
    )
    .unbind();
    define_value_property(agent, target, name, Value::from(func), false, gc)
}

/// Define a method keyed by a well-known Symbol on a target object.
pub fn define_symbol_method(
    agent: &mut Agent,
    target: Object,
    symbol: WellKnownSymbols,
    name: &'static str,
    function: RegularFn,
    arity: u32,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<()> {
    let func = create_builtin_function(
        agent,
        Behaviour::Regular(function),
        BuiltinFunctionArgs::new(arity, name),
        gc.nogc(),
    )
    .unbind();
    let key = PropertyKey::Symbol(symbol.into());
    let ok = target
        .internal_define_own_property(
            agent,
            key,
            PropertyDescriptor {
                value: Some(Value::from(func)),
                writable: Some(true),
                enumerable: Some(false),
                configurable: Some(true),
                ..Default::default()
            },
            gc.reborrow(),
        )
        .unbind()
        .unwrap_or(false);
    if ok {
        Ok(())
    } else {
        RuntimeError::extension_error(name, "Failed to define native symbol method").into_result()
    }
}

/// Define an accessor (getter and optional setter) directly on a Nova object.
pub fn define_accessor(
    agent: &mut Agent,
    target: Object,
    name: &'static str,
    getter: Option<RegularFn>,
    setter: Option<RegularFn>,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<()> {
    let get = getter.map(|func| {
        let mut args = BuiltinFunctionArgs::new(0, name);
        args.prefix = Some("get");
        let f: nova_vm::ecmascript::Function<'static> =
            create_builtin_function(agent, Behaviour::Regular(func), args, gc.nogc())
                .unbind()
                .into();
        Some(f)
    });
    let set = setter.map(|func| {
        let mut args = BuiltinFunctionArgs::new(1, name);
        args.prefix = Some("set");
        let f: nova_vm::ecmascript::Function<'static> =
            create_builtin_function(agent, Behaviour::Regular(func), args, gc.nogc())
                .unbind()
                .into();
        Some(f)
    });
    let key = PropertyKey::from_static_str(agent, name, gc.nogc());
    let ok = target
        .internal_define_own_property(
            agent,
            key.unbind(),
            PropertyDescriptor {
                get,
                set,
                enumerable: Some(false),
                configurable: Some(true),
                ..Default::default()
            },
            gc.reborrow(),
        )
        .unbind()
        .unwrap_or(false);
    if ok {
        Ok(())
    } else {
        RuntimeError::extension_error(name, "Failed to define native accessor").into_result()
    }
}

/// Create a Nova constructor function and paired prototype object.
pub fn create_class_objects(
    agent: &mut Agent,
    name: &'static str,
    arity: u32,
    constructor: ConstructorFn,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<(Object<'static>, Object<'static>)> {
    let prototype: Object<'static> = OrdinaryObject::create_empty_object(agent, gc.nogc())
        .unbind()
        .into();
    let ctor: Object<'static> = create_builtin_function(
        agent,
        Behaviour::Constructor(constructor),
        BuiltinFunctionArgs::new(arity, name),
        gc.nogc(),
    )
    .unbind()
    .into();

    let proto_key = PropertyKey::from_static_str(agent, "prototype", gc.nogc());
    ctor.internal_define_own_property(
        agent,
        proto_key.unbind(),
        PropertyDescriptor {
            value: Some(Value::from(prototype)),
            writable: Some(false),
            enumerable: Some(false),
            configurable: Some(false),
            ..Default::default()
        },
        gc.reborrow(),
    )
    .unbind()
    .ok();

    define_value_property(
        agent,
        prototype,
        "constructor",
        Value::from(ctor),
        false,
        gc,
    )?;
    Ok((ctor, prototype))
}

/// Create a stateful native JS function by binding a RegularFn to an EmbedderObject holding `state`.
pub fn create_closure<T: Any + Send + 'static>(
    agent: &mut Agent,
    name: &'static str,
    arity: u32,
    function: RegularFn,
    state: T,
    gc: &mut GcScope<'_, '_>,
) -> RuntimeResult<Value<'static>> {
    let target: Function<'static> = create_builtin_function(
        agent,
        Behaviour::Regular(function),
        BuiltinFunctionArgs::new(arity, name),
        gc.nogc(),
    )
    .unbind()
    .into();
    let env = EmbedderObject::new(agent, state, None, gc.nogc()).unbind();
    let bound = bound_function_create(agent, target, Value::from(env), &[], gc.reborrow())
        .unbind()
        .map_err(|_| {
            RuntimeError::extension_error(name, "Failed to create native closure").boxed()
        })?;
    Ok(Value::from(bound))
}
