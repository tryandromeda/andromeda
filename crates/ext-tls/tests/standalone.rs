// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::sync::mpsc;

use andromeda_core::{HostData, Runtime, RuntimeConfig, RuntimeFile};
use andromeda_ext_tls::TlsExt;

#[test]
fn rejects_invalid_dns_names_in_a_core_host() {
    let (sender, receiver) = mpsc::channel();
    let runtime = Runtime::try_new(
        RuntimeConfig {
            no_strict: false,
            files: vec![RuntimeFile::Source {
                path: "test.js".into(),
                content: r#"
                    await __andromeda__.internal_tls_connect("bad host", 443).then(
                        () => { throw new Error("Unexpected success"); },
                        reason => {
                            if (reason !== "Invalid DNS name") throw new Error(String(reason));
                        },
                    );
                "#
                .into(),
            }],
            verbose: false,
            extensions: vec![TlsExt::new_extension()],
            builtins: vec![],
            eventloop_handler: |(), _, _, _| panic!("TLS sent a host event"),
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
