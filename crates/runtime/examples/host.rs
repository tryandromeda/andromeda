use std::sync::mpsc;

use andromeda_core::{HostData, Runtime, RuntimeConfig, RuntimeFile};
use andromeda_runtime::{ConsoleExt, recommended_builtins, recommended_eventloop_handler};

fn main() -> std::process::ExitCode {
    let (sender, receiver) = mpsc::channel();
    let runtime = Runtime::new(
        RuntimeConfig {
            files: vec![RuntimeFile::Source {
                path: "memory:///main.js".into(),
                content: "console.log('Hello from a custom Andromeda host');".into(),
            }],
            extensions: vec![ConsoleExt::new_extension()],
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
    if runtime.run().result.is_ok() {
        std::process::ExitCode::SUCCESS
    } else {
        std::process::ExitCode::FAILURE
    }
}
