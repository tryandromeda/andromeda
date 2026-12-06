use std::path::Path;
use std::process::Command;

fn run_stream_test(name: &str, completion: &str) {
    let script = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/js/streams")
        .join(name);
    let output = Command::new(env!("CARGO_BIN_EXE_andromeda"))
        .arg("run")
        .arg(script)
        .output()
        .expect("Could not run stream regression tests");
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{name}\n{stdout}\n{stderr}");
    assert!(
        stdout.contains(completion),
        "{name} did not finish\n{stdout}\n{stderr}"
    );
}

#[test]
fn streams_follow_lifecycle_and_byte_stream_contracts() {
    run_stream_test("conformance.test.ts", "Streams conformance checks passed");
}

#[test]
fn tee_preserves_streams_and_fetch_bodies() {
    run_stream_test("tee.test.ts", "tee.test: all checks passed");
}

#[test]
fn streams_preserve_branding_cancellation_and_buffer_ownership() {
    run_stream_test("edge_cases.test.ts", "Stream edge cases passed");
}

#[test]
fn streams_transfer_between_workers_and_structured_clones() {
    run_stream_test("transfer.test.ts", "Stream transfers passed");
}

#[test]
fn codec_streams_handle_chunk_boundaries_errors_and_workers() {
    run_stream_test("codecs.test.ts", "Codec streams passed");
}
