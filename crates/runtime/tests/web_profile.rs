#![cfg(feature = "extensions")]

use std::sync::mpsc;

use andromeda_core::{Extension, HostData, Runtime, RuntimeConfig, RuntimeFile};
use andromeda_runtime::{
    FetchExt, FileExt, NetExt, SocketsExt, StreamsExt, TimeExt, TlsExt, URLExt, WebExt, WebIDLExt,
    dispatch_runtime_task,
};

fn run_script(source: &str, extensions: Vec<Extension>) {
    let (sender, receiver) = mpsc::channel();
    let runtime = Runtime::new(
        RuntimeConfig {
            files: vec![RuntimeFile::Source {
                path: "memory:///main.js".into(),
                content: source.into(),
            }],
            extensions,
            builtins: vec![],
            eventloop_handler: dispatch_runtime_task,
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

#[test]
fn selected_web_extensions_do_not_expose_host_capabilities() {
    run_script(
        r#"
        import { connect } from 'andromeda:sockets';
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
        if (typeof connect !== 'function') throw new Error('socket module was not registered');
        if (typeof Andromeda !== 'undefined') throw new Error('unexpected global namespace');
        for (const name of ['fs', 'command', 'process', 'http', 'tty', 'window']) {
            const absent = await import('andromeda:' + name).then(() => false, () => true);
            if (!absent) throw new Error(`unexpected capability ${name}`);
        }
        if (typeof Worker !== 'undefined') throw new Error('Worker was not selected');
        "#,
        vec![
            WebIDLExt::new_extension(),
            URLExt::new_extension(),
            WebExt::new_extension(),
            TimeExt::new_extension(),
            FileExt::new_extension(),
            StreamsExt::new_extension(),
            FetchExt::new_extension(),
            NetExt::new_extension(),
            TlsExt::new_extension(),
            SocketsExt::new_extension(),
        ],
    );
}

#[test]
fn process_arguments_are_owned_by_each_host() {
    for argument in ["first", "second"] {
        run_script(
            &format!(
                r#"
            import {{ args, cwd, exit }} from 'andromeda:process';
            await Promise.resolve();
            if (args.join(',') !== '{argument}' || !cwd() || typeof exit !== 'function') {{
                throw new Error('process extension used another host’s settings');
            }}
            if (typeof Andromeda !== 'undefined') throw new Error('unexpected global namespace');
            "#
            ),
            vec![andromeda_runtime::ProcessExt::with_args(vec![
                argument.into(),
            ])],
        );
    }
}
