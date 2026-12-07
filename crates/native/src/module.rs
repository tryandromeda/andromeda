// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use andromeda_core::RuntimeResult;
use nova_vm::{
    ecmascript::{
        Agent, Behaviour, BuiltinFunctionArgs, RegularFn, Value, create_builtin_function,
    },
    engine::{Bindable, GcScope},
};

use crate::class::NativeClass;

/// Builder for native SyntheticModule exports constructed directly as Nova objects.
pub struct NativeModuleBuilder<'a, 'gc, 'scope> {
    agent: &'a mut Agent,
    gc: &'a mut GcScope<'gc, 'scope>,
    exports: Vec<(&'static str, Value<'static>)>,
}

impl<'a, 'gc, 'scope> NativeModuleBuilder<'a, 'gc, 'scope> {
    pub fn new(agent: &'a mut Agent, gc: &'a mut GcScope<'gc, 'scope>) -> Self {
        Self {
            agent,
            gc,
            exports: Vec::new(),
        }
    }

    /// Export a native Rust function as a Nova BuiltinFunction.
    pub fn function(&mut self, name: &'static str, arity: u32, function: RegularFn) -> &mut Self {
        let func = create_builtin_function(
            self.agent,
            Behaviour::Regular(function),
            BuiltinFunctionArgs::new(arity, name),
            self.gc.nogc(),
        )
        .unbind();
        self.exports.push((name, Value::from(func)));
        self
    }

    /// Build and export a native Rust class constructor and register its prototype.
    pub fn class<T: NativeClass>(&mut self) -> RuntimeResult<&mut Self> {
        let (ctor, proto) = T::build_class(self.agent, self.gc)?;
        T::register_prototype(self.agent, proto);
        self.exports.push((T::NAME, Value::from(ctor)));
        Ok(self)
    }

    /// Export an arbitrary Nova Value.
    pub fn value(&mut self, name: &'static str, value: Value<'static>) -> &mut Self {
        self.exports.push((name, value));
        self
    }

    /// Finish building and return the export list for SyntheticModule creation.
    pub fn build(self) -> Vec<(&'static str, Value<'static>)> {
        self.exports
    }
}
