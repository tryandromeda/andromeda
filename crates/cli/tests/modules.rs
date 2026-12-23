use std::{fs, path::Path, process::Command};

#[test]
fn resolves_scoped_and_path_import_maps_and_preserves_module_identity() {
    let directory = tempfile::tempdir().unwrap();
    assert_import_maps(directory.path());
}

#[cfg(unix)]
#[test]
fn resolves_relative_import_map_keys_through_a_symlinked_directory() {
    let directory = tempfile::tempdir().unwrap();
    let real_root = directory.path().join("real");
    let alias = directory.path().join("alias");
    fs::create_dir(&real_root).unwrap();
    std::os::unix::fs::symlink(&real_root, &alias).unwrap();
    assert_import_maps(&alias);
}

#[test]
fn parses_jsx_in_an_imported_file_whose_path_contains_url_delimiters() {
    let directory = tempfile::tempdir().unwrap();
    // Canonical Windows paths start with `\\?\`, and `#` is valid in paths on every platform.
    let root = directory.path().join("c#");
    fs::create_dir(&root).unwrap();
    fs::write(
        root.join("andromeda.json"),
        r#"{
        "runtime": {"jsx_import_source": "local"},
        "imports": {"local/jsx-runtime": "./runtime.js"}
    }"#,
    )
    .unwrap();
    fs::write(
        root.join("runtime.js"),
        "export const jsx = (type, props) => `${type} ${props.children}`; export const jsxs = jsx;",
    )
    .unwrap();
    fs::write(
        root.join("element.tsx"),
        "export const element = <p>parsed</p>;",
    )
    .unwrap();
    fs::write(
        root.join("main.ts"),
        "import { element } from './element.tsx'; console.log(element);",
    )
    .unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_andromeda"))
        .args(["run", root.join("main.ts").to_str().unwrap()])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("p parsed"));
}

fn assert_import_maps(root: &Path) {
    fs::create_dir(root.join("scoped")).unwrap();
    fs::write(
        root.join("andromeda.json"),
        r#"{
        "imports": {"name": "./default.js", "./old.js": "./a file.js"},
        "scopes": {"./scoped/": {"name": "./scoped-value.js"}}
    }"#,
    )
    .unwrap();
    fs::write(root.join("default.js"), "export default 'default';").unwrap();
    fs::write(root.join("scoped-value.js"), "export default 'scoped';").unwrap();
    fs::write(
        root.join("scoped/check.js"),
        "export { default } from 'name';",
    )
    .unwrap();
    let source = root.join("a file.js");
    fs::write(&source, "export const identity = {};").unwrap();
    let url = url::Url::from_file_path(source).unwrap();
    fs::write(
        root.join("main.js"),
        format!(
            r#"
        import defaultValue from 'name';
        import scopedValue from './scoped/check.js';
        import {{ identity as mapped }} from './old.js';
        import {{ identity as fileUrl }} from '{url}';
        await Promise.resolve();
        if (defaultValue !== 'default' || scopedValue !== 'scoped' || mapped !== fileUrl) {{
            throw new Error('module resolution or identity changed');
        }}
        console.log('module checks passed');
    "#
        ),
    )
    .unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_andromeda"))
        .args(["run", root.join("main.js").to_str().unwrap()])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("module checks passed"));
}
