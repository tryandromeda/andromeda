// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::any::Any;
use std::marker::PhantomData;

use andromeda_core::{ExtensionHostData, RuntimeResult};
use nova_vm::{
    ecmascript::{Agent, EmbedderObject, ExceptionType, JsResult, Object, Value},
    engine::{Bindable, GcScope, Global},
};

use crate::convert::ToJsValue;

/// Stored in OpsStorage per native class so Rust functions can instantiate instances.
pub struct PrototypeSlot<T: Any + Send + 'static> {
    prototype: Global<Object<'static>>,
    _marker: PhantomData<T>,
}

/// Trait implemented by Rust structs exposed as native Nova classes via EmbedderObject.
pub trait NativeClass: Any + Send + Sized + 'static {
    const NAME: &'static str;

    /// Construct the Nova constructor and prototype objects for this class.
    fn build_class(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
    ) -> RuntimeResult<(Object<'static>, Object<'static>)>;

    /// Store the class prototype in OpsStorage so instances can be created from Rust.
    fn register_prototype(agent: &mut Agent, prototype: Object<'static>) {
        let global = Global::new(agent, prototype);
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .expect("ExtensionHostData must be initialized");
        host_data
            .storage
            .borrow_mut()
            .insert(PrototypeSlot::<Self> {
                prototype: global,
                _marker: PhantomData,
            });
    }

    /// Retrieve the registered prototype object for this class.
    fn prototype(agent: &Agent, gc: &GcScope<'_, '_>) -> Option<Object<'static>> {
        let host_data = agent.get_host_data().downcast_ref::<ExtensionHostData>()?;
        let storage = host_data.storage.borrow();
        let slot = storage.get::<PrototypeSlot<Self>>()?;
        Some(slot.prototype.get(agent, gc.nogc()).unbind())
    }

    /// Wrap this Rust value in a Nova EmbedderObject with its class prototype.
    fn into_embedder_object(
        self,
        agent: &mut Agent,
        gc: &GcScope<'_, '_>,
    ) -> EmbedderObject<'static> {
        let proto = Self::prototype(agent, gc);
        EmbedderObject::new(agent, self, proto, gc.nogc()).unbind()
    }

    /// Borrow `self` from a JS `this` value, throwing a TypeError on mismatch.
    fn borrow_from_this<'agent, 'gc>(
        agent: &'agent mut Agent,
        this: Value,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, &'agent Self> {
        if let Value::EmbedderObject(obj) = this
            && obj.has_data::<Self>(agent)
        {
            return Ok(obj.data::<Self>(agent).unwrap());
        }
        Err(agent.throw_exception(
            ExceptionType::TypeError,
            format!("Illegal invocation expected {}", Self::NAME),
            gc.into_nogc(),
        ))
    }

    /// Mutably borrow `self` from a JS `this` value, throwing a TypeError on mismatch.
    fn borrow_mut_from_this<'agent, 'gc>(
        agent: &'agent mut Agent,
        this: Value,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, &'agent mut Self> {
        if let Value::EmbedderObject(obj) = this
            && obj.has_data::<Self>(agent)
        {
            return Ok(obj.data_mut::<Self>(agent).unwrap());
        }
        Err(agent.throw_exception(
            ExceptionType::TypeError,
            format!("Illegal invocation expected {}", Self::NAME),
            gc.into_nogc(),
        ))
    }

    /// Take ownership of `self` from a JS `this` value, leaving the slot empty.
    fn take_from_this<'gc>(
        agent: &mut Agent,
        this: Value,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Self> {
        if let Value::EmbedderObject(obj) = this
            && let Some(data) = obj.take_data::<Self>(agent)
        {
            return Ok(data);
        }
        Err(agent.throw_exception(
            ExceptionType::TypeError,
            format!("Illegal invocation expected {}", Self::NAME),
            gc.into_nogc(),
        ))
    }
}

/// Wrapper for returning a NativeClass instance from any `#[native_fn]` or method.
pub struct JsClassInstance<T: NativeClass>(pub T);

impl<T: NativeClass> ToJsValue for JsClassInstance<T> {
    fn to_js<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        let obj = self.0.into_embedder_object(agent, &gc);
        Ok(Value::from(obj).bind(gc.into_nogc()))
    }
}
