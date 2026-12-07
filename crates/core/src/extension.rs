// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::HashMap;

use nova_vm::{
    ecmascript::{
        Agent, Behaviour, BuiltinFunctionArgs, HostDefined, InternalMethods, Object,
        OrdinaryObject, PropertyDescriptor, PropertyKey, RegularFn, String as NovaString,
        SyntheticModule, Value, create_builtin_function, create_synthetic_module, parse_module,
    },
    engine::{Bindable, GcScope, Global, Scopable},
};

use crate::{
    ExtensionHostData, ModuleLoader, ModuleResult, OpsStorage, RuntimeError, RuntimeResult,
};

mod resolve;

pub type NativeModuleInit =
    fn(&mut Agent, &mut GcScope<'_, '_>) -> RuntimeResult<Vec<(&'static str, Value<'static>)>>;

#[derive(Clone, Copy)]
pub enum ExtensionModuleKind {
    Source(&'static str),
    Native(NativeModuleInit),
}

#[derive(Clone, Copy)]
pub struct ExtensionModule {
    pub specifier: &'static str,
    pub kind: ExtensionModuleKind,
}

impl ExtensionModule {
    pub const fn new(specifier: &'static str, source: &'static str) -> Self {
        Self {
            specifier,
            kind: ExtensionModuleKind::Source(source),
        }
    }

    pub const fn native(specifier: &'static str, init: NativeModuleInit) -> Self {
        Self {
            specifier,
            kind: ExtensionModuleKind::Native(init),
        }
    }
}

#[derive(Clone, Default)]
pub(crate) struct ExtensionModuleLoader(HashMap<&'static str, &'static str>);

impl ModuleLoader for ExtensionModuleLoader {
    fn load_module(&self, specifier: &str) -> ModuleResult<String> {
        self.0
            .get(specifier)
            .map(|source| (*source).to_owned())
            .ok_or_else(|| RuntimeError::module_not_found(specifier).boxed())
    }

    fn resolve_specifier(&self, specifier: &str, _base: Option<&str>) -> ModuleResult<String> {
        if self.module_exists(specifier) {
            Ok(specifier.to_owned())
        } else {
            Err(RuntimeError::module_not_found(specifier).boxed())
        }
    }

    fn module_exists(&self, specifier: &str) -> bool {
        self.0.contains_key(specifier)
    }

    fn supported_extensions(&self) -> Vec<&'static str> {
        Vec::new()
    }
}

pub type ExtensionStorageInit = Box<dyn FnOnce(&mut OpsStorage)>;

/// Global function part of a larger [Extension].
pub struct ExtensionOp {
    pub name: &'static str,
    pub function: RegularFn,
    pub args: u32,
    pub global: bool,
}

impl ExtensionOp {
    pub fn new(name: &'static str, function: RegularFn, args: u32, global: bool) -> Self {
        Self {
            name,
            args,
            function,
            global,
        }
    }
}

pub struct Extension {
    /// Stable identifier independent of the crate name.
    pub id: &'static str,
    /// IDs of extensions the host must supply.
    pub dependencies: &'static [&'static str],
    /// List of [ExtensionOp] pertaining to this [Extension].
    pub ops: Vec<ExtensionOp>,
    /// Storage initializer for this extension.
    /// Used to share values between the different [ExtensionOp] and multiple calls.
    pub storage: Option<ExtensionStorageInit>,

    // JavaScript or Typescript files that are loaded by this extension.
    pub files: Vec<&'static str>,
    /// Importable modules made available when this extension is selected.
    pub modules: &'static [ExtensionModule],
}

/// A validated set of extensions in dependency order.
pub struct ExtensionSet {
    extensions: Vec<Extension>,
    pub(crate) module_loader: ExtensionModuleLoader,
}

impl ExtensionSet {
    pub fn resolve(extensions: Vec<Extension>) -> crate::RuntimeResult<Self> {
        resolve::resolve(extensions)
    }

    pub(crate) fn from_resolved(
        extensions: Vec<Extension>,
        sources: HashMap<&'static str, &'static str>,
    ) -> Self {
        Self {
            extensions,
            module_loader: ExtensionModuleLoader(sources),
        }
    }

    pub fn into_extensions(self) -> Vec<Extension> {
        self.extensions
    }
}

#[hotpath::measure_all]
impl ExtensionSet {
    pub fn install(
        &mut self,
        agent: &mut Agent,
        global_object: Object,
        gc: GcScope<'_, '_>,
    ) -> RuntimeResult<Vec<(&'static str, SyntheticModule<'static>)>> {
        self.install_with(agent, global_object, gc, |_, _, _, _| {})
    }

    pub fn install_with(
        &mut self,
        agent: &mut Agent,
        global_object: Object,
        mut gc: GcScope<'_, '_>,
        mut on_native_module: impl FnMut(
            &mut Agent,
            &'static str,
            SyntheticModule<'static>,
            nova_vm::engine::NoGcScope<'_, '_>,
        ),
    ) -> RuntimeResult<Vec<(&'static str, SyntheticModule<'static>)>> {
        let operations =
            OrdinaryObject::create_empty_object(agent, gc.nogc()).scope(agent, gc.nogc());
        let property_key = PropertyKey::from_static_str(agent, "__andromeda__", gc.nogc());
        global_object
            .internal_define_own_property(
                agent,
                property_key.unbind(),
                PropertyDescriptor {
                    value: Some(operations.get(agent).into()),
                    writable: Some(true),
                    enumerable: Some(false),
                    configurable: Some(true),
                    ..Default::default()
                },
                gc.reborrow(),
            )
            .unbind()
            .ok()
            .filter(|defined| *defined)
            .ok_or_else(|| {
                RuntimeError::extension_error(
                    "__andromeda__",
                    "Could not install the native operations object",
                )
                .boxed()
            })?;

        for extension in &mut self.extensions {
            extension.install_native(
                agent,
                global_object,
                operations.get(agent).into(),
                &mut gc,
            )?;
        }
        let mut synthetic_modules = Vec::new();
        for extension in &self.extensions {
            for module in extension.modules {
                if let ExtensionModuleKind::Native(init) = module.kind {
                    let raw_exports = init(agent, &mut gc)?;
                    let exports: Vec<(NovaString<'static>, Value<'static>)> = raw_exports
                        .into_iter()
                        .map(|(name, value)| {
                            (
                                NovaString::from_static_str(agent, name, gc.nogc()).unbind(),
                                value,
                            )
                        })
                        .collect();
                    let realm = agent.current_realm(gc.nogc());
                    let host_defined =
                        Some(std::rc::Rc::new(module.specifier.to_owned()) as HostDefined);
                    let synthetic = create_synthetic_module(
                        agent,
                        realm,
                        &exports,
                        host_defined,
                        gc.nogc(),
                    )
                    .unbind();
                    on_native_module(agent, module.specifier, synthetic, gc.nogc());
                    synthetic_modules.push((module.specifier, synthetic));
                }
            }
        }
        for extension in &self.extensions {
            extension.run_bootstrap(agent, &mut gc)?;
        }
        Ok(synthetic_modules)
    }
}

#[hotpath::measure_all]
impl Extension {
    fn run_bootstrap(&self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> RuntimeResult<()> {
        for (idx, file_source) in self.files.iter().enumerate() {
            let specifier = format!("<ext:{}:{}>", self.id, idx);
            let source_text = nova_vm::ecmascript::String::from_str(agent, file_source, gc.nogc());

            let module = match parse_module(
                agent,
                source_text,
                agent.current_realm(gc.nogc()),
                Some(std::rc::Rc::new(specifier.clone()) as HostDefined),
                // Extension files are never JSX
                None,
                gc.nogc(),
            ) {
                Ok(module) => module,
                Err(diagnostics) => {
                    return RuntimeError::parse_error(diagnostics, specifier, *file_source)
                        .into_result();
                }
            };

            let root = Global::new(agent, module.unbind());
            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .ok_or_else(|| {
                    RuntimeError::extension_error(self.id, "Extension host data is unavailable")
                        .boxed()
                })?;
            // Preserve module indices until Nova updates cycle roots during compaction.
            host_data.extension_module_roots.borrow_mut().push(root);

            let eval_result = agent
                .run_module(module.unbind(), None, gc.reborrow())
                .unbind();
            if let Err(e) = eval_result {
                let error_value = e.value();
                let message = error_value
                    .string_repr(agent, gc.reborrow())
                    .as_str(agent)
                    .unwrap_or("<non-string error>")
                    .to_string();
                return RuntimeError::extension_error(self.id, message).into_result();
            }
        }
        Ok(())
    }

    fn install_native(
        &mut self,
        agent: &mut Agent,
        global_object: Object,
        andromeda_object: Object,
        gc: &mut GcScope<'_, '_>,
    ) -> RuntimeResult<()> {
        for op in &self.ops {
            let function = create_builtin_function(
                agent,
                Behaviour::Regular(op.function),
                BuiltinFunctionArgs::new(op.args, op.name),
                gc.nogc(),
            );
            function.unbind();
            let property_key = PropertyKey::from_static_str(agent, op.name, gc.nogc());
            let target = if op.global {
                global_object
            } else {
                andromeda_object
            };
            let defined = target
                .internal_define_own_property(
                    agent,
                    property_key.unbind(),
                    PropertyDescriptor {
                        value: Some(Value::from(function).unbind()),
                        ..Default::default()
                    },
                    gc.reborrow(),
                )
                .unbind();
            if !matches!(defined, Ok(true)) {
                return RuntimeError::extension_error(
                    self.id,
                    format!("Could not install native operation '{}'", op.name),
                )
                .into_result();
            }
        }

        if let Some(storage_hook) = self.storage.take() {
            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .ok_or_else(|| {
                    RuntimeError::extension_error(self.id, "Extension host data is unavailable")
                        .boxed()
                })?;
            storage_hook(&mut host_data.storage.borrow_mut());
        }
        Ok(())
    }
}
