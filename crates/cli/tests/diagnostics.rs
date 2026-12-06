// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::{fs, process::Command};

#[test]
fn cli_renders_the_core_parse_diagnostic_and_exits_with_an_error() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("broken.js");
    fs::write(&path, "const = ;").unwrap();

    let output = Command::new(env!("CARGO_BIN_EXE_andromeda"))
        .arg("run")
        .arg(path)
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(1), "{stderr}");
    assert!(stderr.contains("syntax_error"), "{stderr}");
    assert!(stderr.contains("broken.js"), "{stderr}");
    assert!(stderr.contains("const = ;"), "{stderr}");
}

#[test]
fn timer_diagnostics_are_reported_without_stopping_the_runtime() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("timer.js");
    fs::write(
        &path,
        r#"
        setTimeout(() => { throw new Error('timer diagnostic'); }, 0);
        setTimeout(() => console.log('runtime continued'), 2);
    "#,
    )
    .unwrap();

    let output = Command::new(env!("CARGO_BIN_EXE_andromeda"))
        .arg("run")
        .arg(path)
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{stderr}");
    assert!(stderr.contains("timer diagnostic"), "{stderr}");
    assert!(String::from_utf8_lossy(&output.stdout).contains("runtime continued"));
}
