#![cfg(feature = "extensions")]

use std::sync::mpsc;

use andromeda_core::{HostData, Runtime, RuntimeConfig, RuntimeFile};
use andromeda_runtime::{recommended_builtins, recommended_eventloop_handler, web_extensions};

#[test]
fn web_profile_does_not_expose_unselected_host_capabilities() {
    let (sender, receiver) = mpsc::channel();
    let runtime = Runtime::new(
        RuntimeConfig {
            files: vec![RuntimeFile::Source {
                path: "memory:///main.js".into(),
                content: r#"
                await Promise.resolve();
                const response = new Response(new ReadableStream({
                    start(controller) {
                        controller.enqueue(new TextEncoder().encode('ok'));
                        controller.close();
                    }
                }));
                if (await response.text() !== 'ok' || typeof fetch !== 'function') {
                    throw new Error('web profile is missing dependencies');
                }
                for (const name of ['readFile', 'Command', 'env', 'args', 'serve', 'Window']) {
                    if (name in Andromeda) throw new Error(`unexpected capability ${name}`);
                }
                if (typeof Worker !== 'undefined') throw new Error('Worker was not selected');
            "#
                .into(),
            }],
            extensions: web_extensions(),
            builtins: recommended_builtins(),
            eventloop_handler: recommended_eventloop_handler,
            macro_task_rx: receiver,
            no_strict: false,
            verbose: false,
            import_map: None,
            module_loader: None,
            pre_tick_hook: None,
            jsx_import_source: None,
        },
        HostData::new(sender),
    );
    assert!(runtime.run().result.is_ok());
}
