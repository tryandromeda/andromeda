// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::sync::mpsc;

use andromeda_core::{HostData, Runtime, RuntimeConfig, RuntimeFile};
use andromeda_ext_process::ProcessExt;

#[test]
fn exposes_configured_arguments_to_a_core_host() {
    let (sender, receiver) = mpsc::channel();
    let runtime = Runtime::try_new(
        RuntimeConfig {
            no_strict: false,
            files: vec![RuntimeFile::Source {
                path: "test.js".into(),
                content: r#"
                    import { args } from "andromeda:process";
                    if (args.length !== 1 || args[0] !== "embedded") {
                        throw new Error("Expected the host argument");
                    }
                "#
                .into(),
            }],
            verbose: false,
            extensions: vec![ProcessExt::with_args(vec!["embedded".into()])],
            builtins: vec![],
            eventloop_handler: |(), _, _, _| {},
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
