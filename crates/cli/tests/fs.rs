#![cfg(not(feature = "virtualfs"))]

use std::{path::Path, process::Command};

#[test]
fn binary_file_reads() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    for name in ["read_file_sync_bytes", "read_file_bytes"] {
        let output = Command::new(env!("CARGO_BIN_EXE_andromeda"))
            .current_dir(&root)
            .args(["run", &format!("tests/js/fs/{name}.test.ts")])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{name}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(
            String::from_utf8_lossy(&output.stdout).contains("all checks passed"),
            "{name}: {}",
            String::from_utf8_lossy(&output.stdout)
        );
    }
}
