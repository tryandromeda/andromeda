use std::{
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

#[test]
fn ffi_callbacks_preserve_native_abi_reentry_and_thread_ownership() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let temporary = tempfile::tempdir().expect("Could not create native fixture directory");
    let filename = if cfg!(target_os = "windows") {
        "callbacks.dll"
    } else if cfg!(target_os = "macos") {
        "libcallbacks.dylib"
    } else {
        "libcallbacks.so"
    };
    let library = temporary.path().join(filename);
    let compiler = std::env::var_os("RUSTC").unwrap_or_else(|| "rustc".into());
    let compiled = Command::new(compiler)
        .current_dir(&root)
        .args([
            "--edition=2021",
            "--crate-type=cdylib",
            "--crate-name=ffi_callbacks",
        ])
        .arg("tests/js/ffi/callbacks.rs")
        .arg("-o")
        .arg(&library)
        .output()
        .expect("Could not compile native callback fixture");
    assert!(
        compiled.status.success(),
        "Native callback fixture failed\n{}",
        String::from_utf8_lossy(&compiled.stderr)
    );
    let mut child = Command::new(env!("CARGO_BIN_EXE_andromeda"))
        .current_dir(&root)
        .args(["run", "tests/js/ffi/callbacks.test.ts"])
        .env("ANDROMEDA_FFI_FIXTURE", &library)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("Could not run FFI callback checks");
    let deadline = Instant::now() + Duration::from_secs(40);
    loop {
        if child
            .try_wait()
            .expect("Could not poll FFI checks")
            .is_some()
        {
            break;
        }
        if Instant::now() >= deadline {
            child.kill().expect("Could not stop stalled FFI checks");
            let output = child.wait_with_output().unwrap();
            panic!(
                "FFI checks deadlocked\n{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let output = child
        .wait_with_output()
        .expect("Could not collect FFI checks");
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{stdout}\n{stderr}");
    assert!(
        stdout.contains("FFI callback checks passed"),
        "{stdout}\n{stderr}"
    );
}
