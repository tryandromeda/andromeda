use std::path::Path;
use std::process::Command;

fn run_url_test(name: &str) {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/js/url")
        .join(name);
    let output = Command::new(env!("CARGO_BIN_EXE_andromeda"))
        .arg("run")
        .arg(path)
        .output()
        .expect("Could not run URL regressions");
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{name}\n{stdout}\n{stderr}");
    assert!(
        stdout.contains("URL checks passed"),
        "{name} did not finish\n{stdout}\n{stderr}"
    );
}

#[test]
fn search_params_follow_form_encoding_and_live_url_mutations() {
    run_url_test("search_params.test.ts");
}

#[test]
fn url_patterns_match_canonical_urls_and_work_in_workers() {
    run_url_test("pattern.test.ts");
}
