#![cfg(all(feature = "serve", not(feature = "crypto")))]

use std::{path::Path, process::Command};

#[test]
fn websocket_round_trips_without_the_crypto_extension_or_host_global() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let output = Command::new(env!("CARGO_BIN_EXE_andromeda"))
        .current_dir(root)
        .args(["run", "tests/js/http/websocket.test.ts"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr),
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("all checks passed"));
}
