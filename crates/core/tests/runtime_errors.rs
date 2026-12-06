// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::sync::mpsc;

use andromeda_core::{
    Extension, HostData, Runtime, RuntimeConfig, RuntimeError, RuntimeFailure, RuntimeFile,
    RuntimeResult,
};

fn runtime(
    files: Vec<RuntimeFile>,
    builtins: Vec<&'static str>,
    extensions: Vec<Extension>,
) -> RuntimeResult<Runtime<()>> {
    let (sender, receiver) = mpsc::channel();
    Runtime::try_new(
        RuntimeConfig {
            no_strict: false,
            files,
            verbose: false,
            extensions,
            builtins,
            eventloop_handler: |(), _, _, _| {},
            macro_task_rx: receiver,
            import_map: None,
            module_loader: None,
            pre_tick_hook: None,
            jsx_import_source: None,
        },
        HostData::new(sender),
    )
}

fn script(content: &str) -> RuntimeFile {
    RuntimeFile::Source {
        path: "test.js".into(),
        content: content.into(),
    }
}

#[test]
fn invalid_entry_source_returns_its_parse_diagnostic() {
    let output = runtime(vec![script("const = ;")], vec![], vec![])
        .unwrap()
        .run();
    let Err(RuntimeFailure::Diagnostic(error)) = output.result else {
        panic!("expected a structured parse diagnostic");
    };
    assert!(matches!(
        *error,
        RuntimeError::ParseError { source_path, source_code, primary_error_span: Some(_), .. }
            if source_path == "test.js" && source_code.inner() == "const = ;"
    ));
}

#[test]
fn malformed_builtin_and_invalid_input_path_return_diagnostics() {
    let output = runtime(vec![], vec!["const = ;"], vec![]).unwrap().run();
    assert!(
        matches!(output.result, Err(RuntimeFailure::Diagnostic(error))
        if matches!(&*error, RuntimeError::ParseError { source_path, .. } if source_path == "<runtime>"))
    );

    let output = runtime(
        vec![RuntimeFile::Local { path: ".".into() }],
        vec![],
        vec![],
    )
    .unwrap()
    .run();
    assert!(
        matches!(output.result, Err(RuntimeFailure::Diagnostic(error))
        if matches!(*error, RuntimeError::FsError { .. }))
    );
}

#[test]
fn extension_bootstrap_errors_are_returned_at_startup() {
    for (source, parse_error) in [
        ("const = ;", true),
        ("throw new Error('bootstrap failed')", false),
    ] {
        let extension = Extension {
            id: "test:broken",
            dependencies: &[],
            files: vec![source],
            ops: vec![],
            storage: None,
            modules: &[],
        };
        let error = runtime(vec![], vec![], vec![extension]).err().unwrap();
        if parse_error {
            assert!(
                matches!(*error, RuntimeError::ParseError { source_path, .. }
                if source_path.contains("test:broken"))
            );
        } else {
            assert!(
                matches!(*error, RuntimeError::ExtensionError { extension_name, message, .. }
                if extension_name == "test:broken" && message.contains("bootstrap failed"))
            );
        }
    }
}

#[test]
fn hosts_can_inspect_the_original_javascript_exception() {
    let mut output = runtime(
        vec![script(
            "await Promise.resolve(); throw new Error('async failure');",
        )],
        vec![],
        vec![],
    )
    .unwrap()
    .run();
    let Err(RuntimeFailure::JavaScript(error)) = output.result else {
        panic!("expected the JavaScript exception");
    };
    let message = output.agent.run_in_realm(&output.realm_root, |agent, gc| {
        error
            .value()
            .string_repr(agent, gc)
            .to_string_lossy(agent)
            .into_owned()
    });
    assert!(message.contains("async failure"), "{message}");
}

#[test]
fn unhandled_rejection_does_not_exit_the_host() {
    let output = runtime(vec![script("Promise.reject('unhandled');")], vec![], vec![])
        .unwrap()
        .run();
    assert!(
        matches!(output.result, Err(RuntimeFailure::Diagnostic(error))
        if error.to_string().contains("Unhandled promise rejection"))
    );
}
