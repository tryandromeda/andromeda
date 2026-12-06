use std::{
    collections::HashMap,
    sync::{Arc, mpsc},
};

use andromeda_core::{
    HostData, ModuleLoader, ModuleResult, Runtime, RuntimeConfig, RuntimeError, RuntimeFile,
};

struct MemoryLoader(HashMap<String, String>);

impl ModuleLoader for MemoryLoader {
    fn load_module(&self, specifier: &str) -> ModuleResult<String> {
        self.0
            .get(specifier)
            .cloned()
            .ok_or_else(|| RuntimeError::module_not_found(specifier).boxed())
    }

    fn resolve_specifier(&self, specifier: &str, base: Option<&str>) -> ModuleResult<String> {
        url::Url::options()
            .base_url(base.and_then(|base| url::Url::parse(base).ok()).as_ref())
            .parse(specifier)
            .map(String::from)
            .map_err(|error| RuntimeError::module_resolution_error(error.to_string()).boxed())
    }

    fn module_exists(&self, specifier: &str) -> bool {
        self.0.contains_key(specifier)
    }

    fn supported_extensions(&self) -> Vec<&'static str> {
        vec!["js"]
    }
}

#[test]
fn runtimes_use_their_own_module_sources() {
    for value in [7, 42] {
        let loader = Arc::new(MemoryLoader(HashMap::from([
            (
                "memory:///app/lib/value.js".into(),
                format!("export const value = {value};"),
            ),
            (
                "memory:///app/lib/index.js".into(),
                "export { value } from './value.js';".into(),
            ),
        ])));
        let (sender, receiver) = mpsc::channel();
        let runtime = Runtime::try_new(
            RuntimeConfig {
                no_strict: false,
                files: vec![RuntimeFile::Source {
                    path: "memory:///app/main.js".into(),
                    content: format!(
                        r#"
                    import {{ value }} from './lib/index.js';
                    await Promise.resolve();
                    if (value !== {value}) throw new Error('module source was not isolated');
                    if (typeof fetch !== 'undefined') throw new Error('Fetch was not selected');
                    if (typeof Andromeda !== 'undefined') throw new Error('Namespace was not selected');
                "#
                    ),
                }],
                verbose: false,
                extensions: vec![],
                builtins: vec![],
                eventloop_handler: |(), _, _, _| {},
                macro_task_rx: receiver,
                import_map: None,
                module_loader: Some(loader),
                pre_tick_hook: None,
                jsx_import_source: None,
            },
            HostData::new(sender),
        )
        .unwrap();
        assert!(runtime.run().result.is_ok());
    }
}
