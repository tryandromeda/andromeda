// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::sync::mpsc;

use andromeda_core::{HostData, MacroTask, Runtime, RuntimeConfig, RuntimeFile};
use andromeda_ext_fs::FsExt;

#[test]
fn async_reads_do_not_use_the_hosts_typed_events() {
    let executor = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .build()
        .unwrap();
    let _guard = executor.enter();
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml");
    let path = serde_json::to_string(path).unwrap();
    let (sender, receiver) = mpsc::channel::<MacroTask<u32>>();
    sender.send(MacroTask::User(42)).unwrap();

    let runtime = Runtime::try_new(
        RuntimeConfig {
            no_strict: false,
            files: vec![RuntimeFile::Source {
                path: "test.js".into(),
                content: format!(
                    r#"
                        import {{ readFile }} from 'andromeda:fs';
                        const bytes = await readFile({path});
                        if (!(bytes instanceof Uint8Array) || bytes[0] !== 91) {{
                            throw new Error('Expected the manifest bytes');
                        }}
                    "#,
                ),
            }],
            verbose: false,
            extensions: vec![FsExt::new_extension()],
            builtins: vec![],
            eventloop_handler: |event, _, _, _| assert_eq!(event, 42),
            macro_task_rx: receiver,
            import_map: None,
            module_loader: None,
            pre_tick_hook: None,
            jsx_import_source: None,
        },
        HostData::new(sender),
    )
    .unwrap();
    assert!(runtime.run().result.is_ok());
}
