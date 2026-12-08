use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
    mpsc,
};

use andromeda_core::{Extension, HostData, Runtime, RuntimeConfig, RuntimeFile};

struct Resource(Arc<AtomicUsize>);
impl Drop for Resource {
    fn drop(&mut self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

#[test]
fn native_resources_live_until_agent_destruction() {
    let dropped = Arc::new(AtomicUsize::new(0));
    let probe = dropped.clone();
    let extension = Extension {
        id: "test:lifecycle",
        dependencies: &[],
        ops: vec![],
        files: vec![],
        modules: &[],
        storage: Some(Box::new(move |storage| {
            storage.insert(Resource(probe));
        })),
    };
    let (sender, receiver) = mpsc::channel();
    let runtime = Runtime::try_new(
        RuntimeConfig {
            files: vec![RuntimeFile::Source {
                path: "lifecycle.js".into(),
                content: "0;".into(),
            }],
            extensions: vec![extension],
            builtins: vec![],
            no_strict: false,
            verbose: false,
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
    let hooks = runtime.host_hooks;
    let output = runtime.run();
    assert!(output.result.is_ok());
    assert_eq!(dropped.load(Ordering::SeqCst), 0);
    assert!(hooks.host_data.storage.borrow().get::<Resource>().is_some());
    drop(output);
    assert_eq!(dropped.load(Ordering::SeqCst), 1);
    assert!(hooks.host_data.storage.borrow().is_empty());
}
