use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::path::{Path, PathBuf};

use andromeda_core::ImportMap;
use anyhow::{Context, Result, bail};
use oxc_allocator::Allocator;
use oxc_ast::ast::Expression;
use oxc_parser::Parser;
use oxc_span::SourceType;
use serde::Serialize;
use sha2::{Digest, Sha256};
use ureq::ResponseExt;
use url::Url;

use crate::config::ConfigManager;
use crate::error::{BundleStage, CliError, CliResult};

#[derive(Serialize)]
struct Manifest {
    version: u8,
    entries: BTreeMap<String, String>,
}

struct Import {
    start: usize,
    end: usize,
    target: String,
}

struct Module {
    source: String,
    imports: Vec<Import>,
}

#[derive(Default)]
struct BuildContext {
    import_map: ImportMap,
    jsx_source: Option<String>,
}

impl BuildContext {
    fn discover(directory: &Path) -> Result<Self> {
        let Some((path, _)) = ConfigManager::find_config_file(Some(directory)) else {
            return Ok(Self::default());
        };
        let config = ConfigManager::load_config(&path)?;
        let directory = path
            .parent()
            .context("Configuration has no parent directory")?;
        let import_map = crate::run::build_import_map(&config, directory)?.unwrap_or_default();
        Ok(Self {
            import_map,
            jsx_source: config.runtime.jsx_import_source,
        })
    }

    fn resolve(&self, specifier: &str, importer: &str) -> Result<String> {
        if let Some(target) = self.import_map.resolve_specifier(specifier, Some(importer)) {
            return normalize_target(&target);
        }
        let resolved = if Path::new(specifier).is_absolute()
            && !(importer.starts_with("http://") || importer.starts_with("https://"))
        {
            specifier.to_owned()
        } else if let Ok(url) = Url::parse(specifier) {
            url.to_string()
        } else if specifier.starts_with('.') || specifier.starts_with('/') {
            if importer.starts_with("http://") || importer.starts_with("https://") {
                Url::parse(importer)?.join(specifier)?.to_string()
            } else {
                let parent = Path::new(importer)
                    .parent()
                    .context("Importer has no directory")?;
                andromeda_core::normalize_path(&parent.join(specifier))
                    .to_string_lossy()
                    .into_owned()
            }
        } else {
            bail!(
                "Unmapped module import {specifier} in {importer}. Add it to andromeda.json imports"
            );
        };
        let target = self
            .import_map
            .remap_resolved(&resolved, Some(importer))
            .unwrap_or(resolved);
        normalize_target(&target)
    }
}

pub fn bundle_production(
    input: &Path,
    output: &Path,
    public_path: &str,
    additional_entries: &[String],
) -> CliResult<()> {
    build(input, output, public_path, additional_entries).map_err(|error| {
        eprintln!("{error:#}");
        CliError::bundle_error(
            input.to_path_buf(),
            BundleStage::Transform,
            format!("{error:#}"),
            vec![],
        )
    })
}

fn build(
    input: &Path,
    output: &Path,
    public_path: &str,
    additional_entries: &[String],
) -> Result<()> {
    let prefix = public_path.trim_end_matches('/');
    if (!prefix.is_empty() && !prefix.starts_with('/'))
        || prefix.starts_with("//")
        || prefix
            .chars()
            .any(|c| c.is_whitespace() || "\\?#%".contains(c))
        || prefix.split('/').any(|part| matches!(part, "." | ".."))
    {
        bail!("Public path must be a same-origin absolute URL path");
    }
    let cwd = std::env::current_dir()?;
    let input_text = input.to_string_lossy();
    let input_id = if input.is_absolute() {
        input
            .canonicalize()
            .with_context(|| format!("Cannot open entry {}", input.display()))?
            .to_string_lossy()
            .into_owned()
    } else if let Ok(url) = Url::parse(&input_text) {
        normalize_target(url.as_str())?
    } else {
        input
            .canonicalize()
            .with_context(|| format!("Cannot open entry {}", input.display()))?
            .to_string_lossy()
            .into_owned()
    };
    let remote = input_id.starts_with("http://") || input_id.starts_with("https://");
    let local_input = Path::new(&input_id);
    let directory = if remote {
        cwd.as_path()
    } else if local_input.is_dir() {
        local_input
    } else {
        local_input
            .parent()
            .context("Entry has no parent directory")?
    };
    let context = BuildContext::discover(directory)?;
    let mut entries = BTreeMap::new();
    if !remote && local_input.is_dir() {
        for entry in std::fs::read_dir(local_input)? {
            let path = entry?.path();
            if !path.is_file() || path.to_string_lossy().ends_with(".d.ts") || !is_module(&path) {
                continue;
            }
            let name = path
                .file_stem()
                .context("Invalid entry name")?
                .to_string_lossy()
                .into_owned();
            add_entry(
                &mut entries,
                name,
                path.canonicalize()?.to_string_lossy().into_owned(),
            )?;
        }
    } else {
        let path = if remote {
            PathBuf::from(Url::parse(&input_id)?.path())
        } else {
            local_input.to_path_buf()
        };
        let name = path
            .file_stem()
            .and_then(|name| name.to_str())
            .filter(|name| !name.is_empty())
            .unwrap_or("main");
        add_entry(&mut entries, name.to_owned(), input_id.clone())?;
    }
    let entry_base = directory
        .join(".bundle-entry.ts")
        .to_string_lossy()
        .into_owned();
    for entry in additional_entries {
        let (name, specifier) = entry
            .split_once('=')
            .context("Entry must use NAME=SPECIFIER")?;
        if name.is_empty() || specifier.is_empty() {
            bail!("Entry name and specifier must not be empty");
        }
        add_entry(
            &mut entries,
            name.to_owned(),
            context.resolve(specifier, &entry_base)?,
        )?;
    }
    if entries.is_empty() {
        bail!("No module entry points found");
    }
    let output_path = if output.is_absolute() {
        output.to_path_buf()
    } else {
        cwd.join(output)
    };
    let output_path = andromeda_core::normalize_path(&output_path);
    if !remote && (output_path.starts_with(local_input) || local_input.starts_with(&output_path)) {
        bail!("Source and output directories must not overlap");
    }
    let mut queue: VecDeque<String> = entries.values().cloned().collect();
    let mut queued: BTreeSet<String> = queue.iter().cloned().collect();
    let mut modules = BTreeMap::new();
    while let Some(id) = queue.pop_front() {
        let (original, base) = load(&id)?;
        let path = if base.starts_with("http://") || base.starts_with("https://") {
            PathBuf::from(Url::parse(&base)?.path())
        } else {
            PathBuf::from(&base)
        };
        let source = super::transform_source(&original, &path, context.jsx_source.as_deref())
            .map_err(|error| anyhow::anyhow!("Cannot transform {id}: {error}"))?;
        let imports = imports(&source, &base, &context)?;
        for import in &imports {
            if queued.insert(import.target.clone()) {
                queue.push_back(import.target.clone());
            }
        }
        modules.insert(id, Module { source, imports });
    }
    // A graph digest invalidates cyclic imports without requiring recursive filename hashes.
    let mut digest = Sha256::new();
    for (id, module) in &modules {
        digest.update(id.as_bytes());
        digest.update([0]);
        digest.update(module.source.as_bytes());
        digest.update([0]);
        for import in &module.imports {
            digest.update((import.start as u64).to_le_bytes());
            digest.update((import.end as u64).to_le_bytes());
            digest.update(import.target.as_bytes());
            digest.update([0]);
        }
    }
    let graph_hash = digest.finalize();
    let filenames: BTreeMap<String, String> = modules
        .iter()
        .map(|(id, module)| {
            let mut hash = Sha256::new();
            hash.update(graph_hash);
            hash.update(id.as_bytes());
            hash.update(module.source.as_bytes());
            (id.clone(), format!("module-{:x}.js", hash.finalize()))
        })
        .collect();
    std::fs::create_dir_all(output)?;
    let output = output.canonicalize()?;
    for id in modules.keys() {
        if !(id.starts_with("http://") || id.starts_with("https://"))
            && Path::new(id).starts_with(&output)
        {
            bail!("Output directory contains a source module {id}");
        }
    }
    for (id, module) in &modules {
        let mut source = module.source.clone();
        for import in module.imports.iter().rev() {
            source.replace_range(
                import.start..import.end,
                &serde_json::to_string(&format!("./{}", filenames[&import.target]))?,
            );
        }
        std::fs::write(output.join(&filenames[id]), source)?;
    }
    let manifest = Manifest {
        version: 1,
        entries: entries
            .iter()
            .map(|(name, id)| (name.clone(), format!("{prefix}/{}", filenames[id])))
            .collect(),
    };
    let temporary = output.join(format!(".manifest-{}.tmp", std::process::id()));
    std::fs::write(&temporary, serde_json::to_string_pretty(&manifest)?)?;
    std::fs::rename(temporary, output.join("manifest.json"))?;
    Ok(())
}

fn add_entry(entries: &mut BTreeMap<String, String>, name: String, target: String) -> Result<()> {
    if entries.insert(name.clone(), target).is_some() {
        bail!("Duplicate entry {name}");
    }
    Ok(())
}

fn is_module(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|value| value.to_str()),
        Some("ts" | "tsx" | "mts" | "js" | "jsx" | "mjs")
    )
}

fn normalize_target(target: &str) -> Result<String> {
    if Path::new(target).is_absolute() {
        return resolve_file(Path::new(target));
    }
    if let Ok(url) = Url::parse(target) {
        return match url.scheme() {
            "http" | "https" => Ok(url.to_string()),
            "file" => resolve_file(
                &url.to_file_path()
                    .map_err(|_| anyhow::anyhow!("Invalid file URL {target}"))?,
            ),
            _ => bail!(
                "Unsupported browser module scheme {} in {target}",
                url.scheme()
            ),
        };
    }
    resolve_file(Path::new(target))
}

fn load(id: &str) -> Result<(String, String)> {
    if id.starts_with("https://") || id.starts_with("http://") {
        let mut response = ureq::get(id)
            .call()
            .with_context(|| format!("Cannot fetch {id}"))?;
        let base = response.get_uri().to_string();
        let source = response
            .body_mut()
            .read_to_string()
            .with_context(|| format!("Cannot read {id}"))?;
        return Ok((source, base));
    }
    Ok((
        std::fs::read_to_string(id).with_context(|| format!("Cannot read {id}"))?,
        id.to_owned(),
    ))
}

fn imports(source: &str, id: &str, context: &BuildContext) -> Result<Vec<Import>> {
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, source, SourceType::mjs()).parse();
    if !parsed.errors.is_empty() {
        bail!("Cannot parse transformed module {id}");
    }
    let mut found = Vec::new();
    for (specifier, occurrences) in &parsed.module_record.requested_modules {
        let target = context.resolve(specifier.as_str(), id)?;
        for occurrence in occurrences {
            found.push(Import {
                start: occurrence.span.start as usize,
                end: occurrence.span.end as usize,
                target: target.clone(),
            });
        }
    }
    for dynamic in &parsed.module_record.dynamic_imports {
        let span = dynamic.module_request;
        let expression = &source[span.start as usize..span.end as usize];
        let literal = Parser::new(&allocator, expression, SourceType::mjs()).parse_expression();
        let specifier = match literal {
            Ok(Expression::StringLiteral(literal)) => Some(literal.value.to_string()),
            Ok(Expression::TemplateLiteral(literal)) if literal.expressions.is_empty() => Some(
                literal.quasis[0]
                    .value
                    .cooked
                    .context("Invalid dynamic import literal")?
                    .to_string(),
            ),
            _ => None,
        };
        if let Some(specifier) = specifier {
            found.push(Import {
                start: span.start as usize,
                end: span.end as usize,
                target: context.resolve(&specifier, id)?,
            });
        }
    }
    found.sort_by_key(|entry| entry.start);
    Ok(found)
}

fn resolve_file(path: &Path) -> Result<String> {
    // Windows verbatim paths do not normalize forward slashes in Win32 file APIs.
    #[cfg(windows)]
    let normalized;
    #[cfg(windows)]
    let path = {
        let text = path.to_string_lossy();
        if text.contains('/') {
            normalized = PathBuf::from(text.replace('/', "\\"));
            normalized.as_path()
        } else {
            path
        }
    };
    let mut candidates = vec![path.to_path_buf()];
    if path.extension().is_none() {
        for extension in ["ts", "tsx", "mts", "js", "jsx", "mjs"] {
            candidates.push(path.with_extension(extension));
            candidates.push(path.join(format!("index.{extension}")));
        }
    }
    for candidate in candidates {
        if candidate.is_file() {
            return Ok(candidate.canonicalize()?.to_string_lossy().into_owned());
        }
    }
    bail!("Cannot resolve browser module {}", path.display())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn write(root: &Path, path: &str, source: &str) -> PathBuf {
        let path = root.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, source).unwrap();
        path
    }

    fn manifest(output: &Path) -> Value {
        serde_json::from_str(&std::fs::read_to_string(output.join("manifest.json")).unwrap())
            .unwrap()
    }

    fn emitted(output: &Path, name: &str) -> String {
        let value = manifest(output);
        let path = value["entries"][name]
            .as_str()
            .unwrap()
            .rsplit('/')
            .next()
            .unwrap();
        std::fs::read_to_string(output.join(path)).unwrap()
    }

    #[test]
    fn builds_plain_typescript_without_any_framework_or_network() {
        let directory = tempfile::tempdir().unwrap();
        let entry = write(
            directory.path(),
            "main.ts",
            "import { value } from './dependency.ts'; export default value;",
        );
        write(
            directory.path(),
            "dependency.ts",
            "export const value: number = 42;",
        );
        let output = directory.path().join("dist");
        build(&entry, &output, "/assets", &[]).unwrap();
        let value = manifest(&output);
        assert_eq!(value["entries"].as_object().unwrap().len(), 1);
        assert!(value.get("runtime").is_none());
        assert!(value.get("islands").is_none());
        assert!(emitted(&output, "main").contains("./module-"));
        assert_eq!(std::fs::read_dir(&output).unwrap().count(), 3);
    }

    #[test]
    fn resolves_configured_jsx_source_and_file_pragmas() {
        let directory = tempfile::tempdir().unwrap();
        write(
            directory.path(),
            "andromeda.json",
            &json!({
                "runtime": { "jsx_import_source": "view" },
                "imports": { "view/": "./view/", "other/": "./other/" }
            })
            .to_string(),
        );
        write(
            directory.path(),
            "view/jsx-runtime.ts",
            "export const jsx = (tag, props) => ({tag, props});",
        );
        write(
            directory.path(),
            "other/jsx-runtime.ts",
            "export const jsx = (tag, props) => ({tag, props});",
        );
        let input = write(
            directory.path(),
            "pages/configured.tsx",
            "export default <button />;",
        );
        write(
            directory.path(),
            "pages/pragma.tsx",
            "/** @jsxImportSource other */\nexport default <section />;",
        );
        let context = BuildContext::discover(directory.path()).unwrap();
        for (file, expected) in [("configured", "view"), ("pragma", "other")] {
            let path = directory.path().join(format!("pages/{file}.tsx"));
            let source = super::super::transform_source(
                &std::fs::read_to_string(&path).unwrap(),
                &path,
                context.jsx_source.as_deref(),
            )
            .unwrap();
            let found = imports(&source, path.to_str().unwrap(), &context).unwrap();
            assert_eq!(found.len(), 1);
            assert_eq!(
                found[0].target,
                directory
                    .path()
                    .join(format!("{expected}/jsx-runtime.ts"))
                    .canonicalize()
                    .unwrap()
                    .to_string_lossy()
            );
        }
        build(
            input.parent().unwrap(),
            &directory.path().join("dist"),
            "/assets",
            &[],
        )
        .unwrap();
    }

    #[test]
    fn supports_scopes_remote_importers_and_external_import_maps() {
        let directory = tempfile::tempdir().unwrap();
        write(directory.path(), "andromeda.json", &json!({
            "imports": { "widget": "./global.ts", "https://cdn.example/": "./vendor/" },
            "scopes": { "./nested/": { "widget": "./scoped.ts" }, "https://remote.example/": { "widget": "./remote.ts" } },
            "import_map_files": ["maps/imports.json"]
        }).to_string());
        write(
            directory.path(),
            "maps/imports.json",
            r#"{"imports":{"extra":"./extra.ts"}}"#,
        );
        for name in [
            "global.ts",
            "scoped.ts",
            "remote.ts",
            "vendor/module.ts",
            "maps/extra.ts",
        ] {
            write(directory.path(), name, "export default 1;");
        }
        let context = BuildContext::discover(directory.path()).unwrap();
        let nested = write(directory.path(), "nested/main.ts", "export {};")
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert!(
            context
                .resolve("widget", &nested)
                .unwrap()
                .ends_with("scoped.ts")
        );
        assert!(
            context
                .resolve("widget", "https://remote.example/main.ts")
                .unwrap()
                .ends_with("remote.ts")
        );
        assert!(
            Path::new(&context.resolve("extra", &nested).unwrap()).ends_with("maps/extra.ts")
        );
        assert!(
            Path::new(
                &context
                    .resolve("https://cdn.example/module.ts", &nested)
                    .unwrap()
            )
            .ends_with("vendor/module.ts")
        );
    }

    #[test]
    fn adds_only_explicit_named_entries() {
        let directory = tempfile::tempdir().unwrap();
        let entry = write(directory.path(), "src/main.ts", "export default 1;");
        write(directory.path(), "tools/bootstrap.ts", "export default 2;");
        let output = directory.path().join("dist");
        build(
            &entry,
            &output,
            "/scripts",
            &["boot=../tools/bootstrap.ts".into()],
        )
        .unwrap();
        let value = manifest(&output);
        assert_eq!(value["entries"].as_object().unwrap().len(), 2);
        assert!(
            value["entries"]["boot"]
                .as_str()
                .unwrap()
                .starts_with("/scripts/")
        );
        assert!(
            build(
                &entry,
                &output,
                "/scripts",
                &["main=../tools/bootstrap.ts".into()]
            )
            .is_err()
        );
    }

    #[test]
    fn unknown_bare_imports_fail_instead_of_selecting_a_library() {
        let context = BuildContext::default();
        for name in ["preact", "react", "some-library"] {
            assert!(
                context
                    .resolve(name, "/application/main.ts")
                    .unwrap_err()
                    .to_string()
                    .contains("Unmapped module import")
            );
        }
        assert!(
            context
                .resolve("framework:boot", "/application/main.ts")
                .is_err()
        );
    }

    #[test]
    fn bundles_literal_dynamic_imports_and_preserves_computed_imports() {
        let directory = tempfile::tempdir().unwrap();
        let entry = write(
            directory.path(),
            "main.ts",
            "export const literal = () => import('./dependency.ts'); export const computed = path => import(path);",
        );
        write(directory.path(), "dependency.ts", "export default 42;");
        let output = directory.path().join("dist");
        build(&entry, &output, "/assets", &[]).unwrap();
        let source = emitted(&output, "main");
        let context = BuildContext::default();
        let found = imports(&source, output.join("main.js").to_str().unwrap(), &context).unwrap();
        assert_eq!(found.len(), 1);
        assert!(source.contains("import("));
    }

    #[test]
    fn handles_cycles_and_hashes_resolved_import_edges() {
        let directory = tempfile::tempdir().unwrap();
        let entry = write(
            directory.path(),
            "main.ts",
            "import {value} from 'pick'; import './b.ts'; import './c.ts'; export default value;",
        );
        write(
            directory.path(),
            "b.ts",
            "import {other} from './c.ts'; export const value = 1; export const get = () => other;",
        );
        write(
            directory.path(),
            "c.ts",
            "import {value} from './b.ts'; export const other = 2; export const get = () => value;",
        );
        let output = directory.path().join("dist");
        write(
            directory.path(),
            "andromeda.json",
            r#"{"imports":{"pick":"./b.ts"}}"#,
        );
        build(&entry, &output, "/assets", &[]).unwrap();
        let first = manifest(&output);
        build(&entry, &output, "/assets", &[]).unwrap();
        assert_eq!(first, manifest(&output));
        write(
            directory.path(),
            "andromeda.json",
            r#"{"imports":{"pick":"./c.ts"}}"#,
        );
        build(&entry, &output, "/assets", &[]).unwrap();
        assert_ne!(
            first["entries"]["main"],
            manifest(&output)["entries"]["main"]
        );
    }

    #[test]
    fn accepts_file_url_entries_with_encoded_paths() {
        let directory = tempfile::tempdir().unwrap();
        let entry = write(
            directory.path(),
            "entry # space.mts",
            "export const value: number = 42;",
        );
        let output = directory.path().join("dist");
        let url = Url::from_file_path(&entry).unwrap();
        build(Path::new(url.as_str()), &output, "/assets", &[]).unwrap();
        assert_eq!(manifest(&output)["entries"].as_object().unwrap().len(), 1);
    }

    #[test]
    fn leaves_the_published_manifest_unchanged_on_failure() {
        let directory = tempfile::tempdir().unwrap();
        let entry = write(directory.path(), "main.ts", "export default 1;");
        let output = directory.path().join("dist");
        build(&entry, &output, "/assets", &[]).unwrap();
        let first = std::fs::read(output.join("manifest.json")).unwrap();
        write(directory.path(), "main.ts", "import './missing.ts';");
        assert!(build(&entry, &output, "/assets", &[]).is_err());
        assert_eq!(first, std::fs::read(output.join("manifest.json")).unwrap());
    }

    #[test]
    fn remote_imports_use_the_final_response_uri_and_application_map() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            for (index, connection) in listener.incoming().take(2).enumerate() {
                let mut stream = connection.unwrap();
                let mut request = [0; 4096];
                let _ = stream.read(&mut request).unwrap();
                let response = if index == 0 {
                    "HTTP/1.1 302 Found\r\nLocation: /v1/main.mjs\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_owned()
                } else {
                    let source = "export { value } from './helper.mjs';";
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{source}",
                        source.len()
                    )
                };
                stream.write_all(response.as_bytes()).unwrap();
            }
        });
        let (source, base) = load(&format!("http://{address}/latest")).unwrap();
        let found = imports(&source, &base, &BuildContext::default()).unwrap();
        assert_eq!(found[0].target, format!("http://{address}/v1/helper.mjs"));
        server.join().unwrap();
    }
}
