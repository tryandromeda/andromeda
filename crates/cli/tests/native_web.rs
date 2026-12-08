use std::{path::Path, process::Command};

#[test]
fn native_web_apis_preserve_storage_workers_files_and_http_bodies() {
    let fixtures = [
        ("file/multipart.test.ts", "Multipart FormData checks passed"),
        ("native_web/locks.test.ts", "Native Web Locks checks passed"),
        (
            "native_web/locks_workers.test.ts",
            "Native cross-worker Web Locks checks passed",
        ),
        (
            "native_web/storage.test.ts",
            "Native Web Storage checks passed",
        ),
        (
            "file/native_file.test.ts",
            "Native Blob, File and FormData checks passed",
        ),
        (
            "file/file_constructor_order.test.ts",
            "Blob and File constructor ordering checks passed",
        ),
        (
            "file/blob_clone.test.ts",
            "Blob and File structured clone checks passed",
        ),
        (
            "cache_storage/native_cache.test.ts",
            "Native Cache and CacheStorage checks passed",
        ),
        (
            "cache_storage/cache_concurrent.test.ts",
            "Concurrent cache workers passed",
        ),
        (
            "cache_storage/cache_getter.test.ts",
            "Cache fetch ignores public Request getters",
        ),
        (
            "cache_storage/cache_abort.test.ts",
            "Cache.addAll cancels remaining fetches",
        ),
    ];
    for (name, completion) in fixtures {
        let storage = tempfile::tempdir().expect("Could not create isolated storage");
        let script = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/js")
            .join(name);
        let output = Command::new(env!("CARGO_BIN_EXE_andromeda"))
            .arg("run")
            .arg(script)
            .env("ANDROMEDA_STORAGE_DIR", storage.path())
            .output()
            .expect("Could not run native Web API regression");
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "{name}\n{stdout}\n{stderr}");
        assert!(
            stdout.contains(completion),
            "{name} did not finish\n{stdout}\n{stderr}"
        );
    }
}
