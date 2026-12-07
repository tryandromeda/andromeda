// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::{HashMap, hash_map::Entry};

use crate::{Extension, ExtensionModuleKind, ExtensionSet, RuntimeError, RuntimeResult};

pub(crate) fn resolve(mut extensions: Vec<Extension>) -> RuntimeResult<ExtensionSet> {
    let mut ids = HashMap::new();
    for (index, extension) in extensions.iter().enumerate() {
        if ids.insert(extension.id, index).is_some() {
            return RuntimeError::extension_error(
                extension.id,
                "Extension was supplied more than once",
            )
            .into_result();
        }
    }

    let mut modules = HashMap::new();
    let mut native_providers = HashMap::new();
    for extension in &extensions {
        for module in extension.modules {
            match module.kind {
                ExtensionModuleKind::Source(source) => {
                    if let Some(&provider) = native_providers.get(module.specifier) {
                        return RuntimeError::extension_error(
                            extension.id,
                            format!(
                                "Module '{}' conflicts with the provider '{}'",
                                module.specifier, provider,
                            ),
                        )
                        .into_result();
                    }
                    match modules.entry(module.specifier) {
                        Entry::Vacant(entry) => {
                            entry.insert((extension.id, source));
                        }
                        Entry::Occupied(entry) => {
                            let &(provider, existing_source) = entry.get();
                            if existing_source != source {
                                return RuntimeError::extension_error(
                                    extension.id,
                                    format!(
                                        "Module '{}' conflicts with the provider '{}'",
                                        module.specifier, provider,
                                    ),
                                )
                                .into_result();
                            }
                        }
                    }
                }
                ExtensionModuleKind::Native(_) => {
                    if let Some(&(provider, _)) = modules.get(module.specifier) {
                        return RuntimeError::extension_error(
                            extension.id,
                            format!(
                                "Module '{}' conflicts with the provider '{}'",
                                module.specifier, provider,
                            ),
                        )
                        .into_result();
                    }
                    if let Some(&provider) = native_providers.get(module.specifier) {
                        return RuntimeError::extension_error(
                            extension.id,
                            format!(
                                "Module '{}' conflicts with the provider '{}'",
                                module.specifier, provider,
                            ),
                        )
                        .into_result();
                    }
                    native_providers.insert(module.specifier, extension.id);
                }
            }
        }
    }

    let mut order = InstallOrder {
        ids: &ids,
        extensions: &extensions,
        stack: Vec::new(),
        positions: vec![None; extensions.len()],
        completed: 0,
    };
    for index in 0..extensions.len() {
        order.visit(index)?;
    }

    let positions = order.positions;
    extensions.sort_by_key(|extension| positions[ids[extension.id]]);
    let sources = modules
        .into_iter()
        .map(|(specifier, (_, source))| (specifier, source))
        .collect();
    Ok(ExtensionSet::from_resolved(extensions, sources))
}

struct InstallOrder<'extensions> {
    ids: &'extensions HashMap<&'static str, usize>,
    extensions: &'extensions [Extension],
    stack: Vec<usize>,
    positions: Vec<Option<usize>>,
    completed: usize,
}

impl InstallOrder<'_> {
    fn visit(&mut self, index: usize) -> RuntimeResult<()> {
        if self.positions[index].is_some() {
            return Ok(());
        }
        if let Some(start) = self.stack.iter().position(|&entry| entry == index) {
            let cycle = self.stack[start..]
                .iter()
                .copied()
                .chain([index])
                .map(|entry| self.extensions[entry].id)
                .collect::<Vec<_>>()
                .join(" -> ");
            return RuntimeError::extension_error(
                self.extensions[index].id,
                format!("Dependency cycle: {cycle}"),
            )
            .into_result();
        }

        self.stack.push(index);
        let extension = &self.extensions[index];
        for &id in extension.dependencies {
            let provider = self.ids.get(id).copied().ok_or_else(|| {
                RuntimeError::extension_error(
                    extension.id,
                    format!("Required extension '{id}' is not installed"),
                )
                .boxed()
            })?;
            self.visit(provider)?;
        }
        self.stack.pop();
        self.positions[index] = Some(self.completed);
        self.completed += 1;
        Ok(())
    }
}
