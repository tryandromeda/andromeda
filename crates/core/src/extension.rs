// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::HashMap;

use nova_vm::{
    ecmascript::{
        Agent, Behaviour, BuiltinFunctionArgs, HostDefined, InternalMethods, Object,
        OrdinaryObject, PropertyDescriptor, PropertyKey, RegularFn, Value, create_builtin_function,
        parse_module,
    },
    engine::{Bindable, GcScope, Global, Scopable},
};

use crate::{
    HostData, ModuleLoader, ModuleResult, OpsStorage, RuntimeError, exit_with_parse_errors,
    print_enhanced_error,
};

#[derive(Clone, Copy)]
pub struct ExtensionModule {
    pub specifier: &'static str,
    pub source: &'static str,
}

impl ExtensionModule {
    pub const fn new(specifier: &'static str, source: &'static str) -> Self {
        Self { specifier, source }
    }
}

#[derive(Default)]
pub(crate) struct ExtensionModuleLoader(HashMap<&'static str, Option<&'static str>>);

impl ExtensionModuleLoader {
    pub(crate) fn new(extensions: &[Extension]) -> Self {
        let mut sources = HashMap::new();
        for module in extensions.iter().flat_map(|extension| extension.modules) {
            sources
                .entry(module.specifier)
                .and_modify(|source| {
                    if *source != Some(module.source) {
                        *source = None;
                    }
                })
                .or_insert(Some(module.source));
        }
        Self(sources)
    }
}

impl ModuleLoader for ExtensionModuleLoader {
    fn load_module(&self, specifier: &str) -> ModuleResult<String> {
        match self.0.get(specifier) {
            Some(Some(source)) => Ok((*source).to_owned()),
            Some(None) => Err(RuntimeError::module_resolution_error(format!(
                "Conflicting extension modules for {specifier}"
            ))
            .boxed()),
            None => Err(RuntimeError::module_not_found(specifier).boxed()),
        }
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

/// Groups global functions by extension.
pub struct Extension {
    /// Name of the extension.
    pub name: &'static str,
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

#[hotpath::measure_all]
impl Extension {
    pub fn install_all<UserMacroTask: 'static>(
        extensions: &mut [Self],
        agent: &mut Agent,
        global_object: Object,
        mut gc: GcScope<'_, '_>,
    ) {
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
            .expect("extension operations must be installed before user code");

        for extension in extensions {
            extension.load::<UserMacroTask>(
                agent,
                global_object,
                operations.get(agent).into(),
                &mut gc,
            );
        }
    }

    fn load<UserMacroTask: 'static>(
        &mut self,
        agent: &mut Agent,
        global_object: Object,
        andromeda_object: Object,
        gc: &mut GcScope<'_, '_>,
    ) {
        for (idx, file_source) in self.files.iter().enumerate() {
            let specifier = format!("<ext:{}:{}>", self.name, idx);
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
                Err(diagnostics) => exit_with_parse_errors(diagnostics, &specifier, file_source),
            };

            let root = Global::new(agent, module.unbind());
            let host_data = agent
                .get_host_data()
                .downcast_ref::<HostData<UserMacroTask>>()
                .expect("extension host data must match the runtime");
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
                let err = RuntimeError::runtime_error(message);
                print_enhanced_error(&err);
            }
        }
        for op in &self.ops {
            let function = create_builtin_function(
                agent,
                Behaviour::Regular(op.function),
                BuiltinFunctionArgs::new(op.args, op.name),
                gc.nogc(),
            );
            function.unbind();
            let property_key = PropertyKey::from_static_str(agent, op.name, gc.nogc());
            if op.global {
                global_object
                    .internal_define_own_property(
                        agent,
                        property_key.unbind(),
                        PropertyDescriptor {
                            value: Some(Value::from(function).unbind()),
                            ..Default::default()
                        },
                        gc.reborrow(),
                    )
                    .unwrap();
            } else {
                andromeda_object
                    .internal_define_own_property(
                        agent,
                        property_key.unbind(),
                        PropertyDescriptor {
                            value: Some(Value::from(function).unbind()),
                            ..Default::default()
                        },
                        gc.reborrow(),
                    )
                    .unwrap();
            }
        }

        if let Some(storage_hook) = self.storage.take() {
            let host_data = agent.get_host_data();
            let host_data: &HostData<UserMacroTask> = host_data.downcast_ref().unwrap();
            let mut storage = host_data.storage.borrow_mut();
            (storage_hook)(&mut storage)
        }
    }
}
