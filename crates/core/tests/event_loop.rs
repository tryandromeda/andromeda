// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::{sync::mpsc, thread};

use andromeda_core::{EventLoopClosed, HostData, MacroTask, Runtime, RuntimeConfig};

#[test]
fn proxy_runs_work_on_runtime_thread_without_using_host_event_handler() {
    let (sender, receiver) = mpsc::channel::<MacroTask<()>>();
    let host_data = HostData::new(sender);
    host_data.storage.borrow_mut().insert(42_u32);
    let proxy = host_data.event_loop_proxy();
    let worker_proxy = proxy.clone();
    let runtime_thread = thread::current().id();
    let (value_sender, value_receiver) = mpsc::channel();

    thread::spawn(move || {
        worker_proxy.post(move |context| {
            assert_eq!(thread::current().id(), runtime_thread);
            let value = context.storage.borrow().get::<u32>().copied();
            value_sender.send(value).unwrap();
        })
    })
    .join()
    .unwrap()
    .unwrap();

    let runtime = Runtime::try_new(
        RuntimeConfig {
            no_strict: false,
            files: vec![],
            verbose: false,
            extensions: vec![],
            builtins: vec![],
            eventloop_handler: |(), _, _, _| panic!("callback reached the host event handler"),
            macro_task_rx: receiver,
            import_map: None,
            module_loader: None,
            pre_tick_hook: None,
            jsx_import_source: None,
        },
        host_data,
    )
    .unwrap();
    assert!(runtime.run().result.is_ok());
    assert_eq!(value_receiver.try_recv(), Ok(Some(42)));
    assert_eq!(proxy.post(|_| {}), Err(EventLoopClosed));
}
