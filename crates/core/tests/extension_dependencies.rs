// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::sync::mpsc;

use andromeda_core::{
    Extension, ExtensionHostData, ExtensionModule, ExtensionOp, ExtensionSet, HostData, Runtime,
    RuntimeConfig, RuntimeFile,
};
use nova_vm::{
    ecmascript::{Agent, ArgumentsList, JsResult, Value},
    engine::GcScope,
};

fn extension(id: &'static str) -> Extension {
    Extension {
        id,
        dependencies: &[],
        ops: vec![],
        storage: None,
        files: vec![],
        modules: &[],
    }
}

fn provider() -> Extension {
    let mut provider = extension("test:provider");
    provider.modules = const { &[ExtensionModule::new("test:api", "export const value = 42;")] };
    provider.dependencies = &["test:base"];
    provider.files = vec!["globalThis.providerReady = globalThis.baseReady;"];
    provider
}

fn get_config<'gc>(
    agent: &mut Agent,
    _this: Value,
    _args: ArgumentsList,
    _gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let host = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap();
    Ok(Value::Boolean(
        host.storage.borrow().get::<bool>().copied().unwrap(),
    ))
}

#[test]
fn resolves_transitive_dependencies_before_bootstrap() {
    let mut base = extension("test:base");
    base.files = vec!["globalThis.baseReady = true;"];
    let mut consumer = extension("test:consumer");
    consumer.dependencies = &["test:provider"];
    consumer.ops = vec![ExtensionOp::new("getConfig", get_config, 0, false)];
    consumer.storage = Some(Box::new(|storage| {
        storage.insert(true);
    }));
    consumer.files = vec![
        r#"
        import { value } from 'test:api';
        globalThis.consumerReady = value === 42 && globalThis.providerReady && __andromeda__.getConfig();
    "#,
    ];

    let (sender, receiver) = mpsc::channel();
    let runtime = Runtime::try_new(
        RuntimeConfig {
            no_strict: false,
            files: vec![RuntimeFile::Source {
                path: "test.js".into(),
                content: "if (!globalThis.consumerReady) throw new Error('Bad extension initialization order');".into(),
            }],
            verbose: false,
            extensions: vec![consumer, provider(), base],
            builtins: vec![],
            eventloop_handler: |(), _, _, _| {},
            macro_task_rx: receiver,
            import_map: None,
            module_loader: None,
            pre_tick_hook: None,
            jsx_import_source: None,
        },
        HostData::new(sender),
    ).unwrap();
    assert!(runtime.run().result.is_ok());
}

#[test]
fn keeps_the_host_supplied_configuration() {
    let mut consumer = extension("test:consumer");
    consumer.dependencies = &["test:provider"];
    let mut configured = extension("test:provider");
    configured.files = vec!["configured"];
    let extensions = ExtensionSet::resolve(vec![consumer, configured])
        .unwrap()
        .into_extensions();
    assert_eq!(extensions[0].id, "test:provider");
    assert_eq!(extensions[0].files, ["configured"]);
    assert_eq!(extensions[1].id, "test:consumer");
}

#[test]
fn rejects_missing_dependencies_even_when_a_module_has_the_same_name() {
    let mut consumer = extension("test:consumer");
    consumer.dependencies = &["test:api"];
    let mut provider = provider();
    provider.dependencies = &[];
    let error = ExtensionSet::resolve(vec![consumer, provider])
        .err()
        .unwrap()
        .to_string();
    assert!(error.contains("test:consumer"), "{error}");
    assert!(error.contains("Required extension 'test:api'"), "{error}");
}

#[test]
fn rejects_cycles_and_duplicate_extensions() {
    let error = ExtensionSet::resolve(vec![extension("test:repeated"), extension("test:repeated")])
        .err()
        .unwrap()
        .to_string();
    assert!(error.contains("supplied more than once"), "{error}");

    let mut consumer = extension("test:consumer");
    consumer.dependencies = &["test:provider"];
    let mut provider = provider();
    provider.dependencies = &["test:consumer"];
    let error = ExtensionSet::resolve(vec![consumer, provider])
        .err()
        .unwrap()
        .to_string();
    assert!(
        error.contains("test:consumer -> test:provider -> test:consumer"),
        "{error}"
    );
}

#[test]
fn accepts_shared_module_sources_but_rejects_conflicting_sources() {
    let mut first = provider();
    first.dependencies = &[];
    let mut second = extension("test:second");
    second.modules = first.modules;
    assert!(ExtensionSet::resolve(vec![first, second]).is_ok());

    let mut first = provider();
    first.dependencies = &[];
    let mut second = extension("test:second");
    second.modules = const { &[ExtensionModule::new("test:api", "export const value = 0;")] };
    let error = ExtensionSet::resolve(vec![first, second])
        .err()
        .unwrap()
        .to_string();
    assert!(
        error.contains("Module 'test:api' conflicts with the provider 'test:provider'"),
        "{error}"
    );
}
