// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::{fs, process::Command};

#[test]
fn worker_and_timer_callbacks_run_on_their_own_runtimes() {
    let directory = tempfile::tempdir().unwrap();
    fs::write(
        directory.path().join("worker.js"),
        r#"
            self.addEventListener('message', event => {
                setTimeout(() => {
                    self.postMessage(event.data + 1);
                    self.close();
                }, 0);
            });
        "#,
    )
    .unwrap();
    let main = directory.path().join("main.js");
    fs::write(
        &main,
        r#"
            import { exit } from 'andromeda:process';
            const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
            const watchdog = setTimeout(() => exit(1), 5000);
            worker.addEventListener('message', event => {
                clearTimeout(watchdog);
                if (event.data !== 42) exit(1);
                console.log('Worker callback delivered');
            });
            worker.addEventListener('error', () => exit(1));
            worker.postMessage(41);
        "#,
    )
    .unwrap();

    let output = Command::new(env!("CARGO_BIN_EXE_andromeda"))
        .arg("run")
        .arg(main)
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{stderr}");
    assert!(String::from_utf8_lossy(&output.stdout).contains("Worker callback delivered"));
}
