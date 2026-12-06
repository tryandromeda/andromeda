// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#![allow(clippy::result_large_err)]

use crate::error::{BundleStage, CliError, CliResult};
use oxc_allocator::Allocator;
use oxc_mangler::MangleOptions;
use oxc_minifier::{Minifier, MinifierOptions};
use oxc_parser::Parser;
use oxc_semantic::SemanticBuilder;
use oxc_span::SourceType;
use oxc_transformer::{JsxOptions, JsxRuntime, TransformOptions, Transformer, TypeScriptOptions};
use std::path::Path;

mod production;
pub use production::bundle_production;

/// Bundles, transforms, and minifies a JavaScript or TypeScript file, or every
/// `.ts`/`.tsx`/`.js`/`.jsx` file in a directory (non-recursive).
pub fn bundle(input: &str, output: &str) -> CliResult<()> {
    let input_path = Path::new(input);
    let output_path = Path::new(output);

    if input_path.is_dir() {
        return bundle_dir(input_path, output_path);
    }

    bundle_file(input_path, output_path)
}

fn bundle_dir(input_dir: &Path, output_dir: &Path) -> CliResult<()> {
    std::fs::create_dir_all(output_dir)
        .map_err(|e| CliError::file_read_error(output_dir.to_path_buf(), e))?;

    let entries = std::fs::read_dir(input_dir)
        .map_err(|e| CliError::file_read_error(input_dir.to_path_buf(), e))?;

    for entry in entries {
        let entry = entry.map_err(|e| CliError::file_read_error(input_dir.to_path_buf(), e))?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
        if !matches!(ext, "ts" | "tsx" | "js" | "jsx") {
            continue;
        }

        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        let out_ext = if matches!(ext, "ts" | "tsx") {
            "js"
        } else {
            ext
        };
        let out_path = output_dir.join(format!("{stem}.{out_ext}"));

        bundle_file(&path, &out_path)?;
        println!("Bundled {} -> {}", path.display(), out_path.display());
    }

    Ok(())
}

fn bundle_file(input_path: &Path, output_path: &Path) -> CliResult<()> {
    let source_text = crate::error::read_file_with_context(input_path)?;
    let jsx_source = configured_jsx_source(input_path)?;
    let code = transform_source(&source_text, input_path, jsx_source.as_deref())?;
    std::fs::write(output_path, code)
        .map_err(|e| CliError::file_read_error(output_path.to_path_buf(), e))?;
    Ok(())
}

fn configured_jsx_source(input_path: &Path) -> CliResult<Option<String>> {
    let directory = input_path
        .parent()
        .filter(|path| !path.as_os_str().is_empty());
    match crate::config::ConfigManager::find_config_file(directory) {
        Some((path, _)) => Ok(crate::config::ConfigManager::load_config(&path)?
            .runtime
            .jsx_import_source),
        None => Ok(None),
    }
}

pub(super) fn transform_source(
    source_text: &str,
    input_path: &Path,
    jsx_source: Option<&str>,
) -> CliResult<String> {
    let allocator = Allocator::default();
    let source_type = SourceType::from_path(input_path).unwrap_or_default();

    let ret = Parser::new(&allocator, source_text, source_type).parse();

    if !ret.errors.is_empty() {
        eprintln!("Parser errors:");
        let diagnostics: Vec<String> = ret.errors.iter().map(|e| e.to_string()).collect();
        for d in &diagnostics {
            eprintln!("  {d}");
        }
        return Err(CliError::bundle_error(
            input_path.to_path_buf(),
            BundleStage::Parse,
            format!("Failed to parse {}", input_path.display()),
            diagnostics,
        ));
    }

    let mut program = ret.program;

    let need_transform = should_transform_typescript(input_path, Path::new("output.js"));

    if need_transform {
        let transform_options = TransformOptions {
            typescript: TypeScriptOptions {
                ..Default::default()
            },
            jsx: JsxOptions {
                runtime: JsxRuntime::Automatic,
                import_source: jsx_source.map(str::to_owned),
                ..JsxOptions::enable()
            },
            ..Default::default()
        };

        let semantic_ret = SemanticBuilder::new().build(&program);

        if !semantic_ret.errors.is_empty() {
            eprintln!("Semantic analysis errors:");
            let diagnostics: Vec<String> =
                semantic_ret.errors.iter().map(|e| e.to_string()).collect();
            for d in &diagnostics {
                eprintln!("  {d}");
            }
            return Err(CliError::bundle_error(
                input_path.to_path_buf(),
                BundleStage::Semantic,
                "Failed semantic analysis",
                diagnostics,
            ));
        }

        let scoping = semantic_ret.semantic.into_scoping();
        let transformer_ret = Transformer::new(&allocator, input_path, &transform_options)
            .build_with_scoping(scoping, &mut program);

        if !transformer_ret.errors.is_empty() {
            eprintln!("Transform errors:");
            let diagnostics: Vec<String> = transformer_ret
                .errors
                .iter()
                .map(|e| e.to_string())
                .collect();
            for d in &diagnostics {
                eprintln!("  {d}");
            }
            return Err(CliError::bundle_error(
                input_path.to_path_buf(),
                BundleStage::Transform,
                "Failed to transform TypeScript",
                diagnostics,
            ));
        }
    }

    // TODO get minifier settings from config file
    let options = MinifierOptions {
        mangle: Some(MangleOptions::default()),
        compress: None,
    };
    let minified = Minifier::new(options).minify(&allocator, &mut program);

    let code = oxc_codegen::Codegen::new()
        .with_options(oxc_codegen::CodegenOptions {
            minify: true,
            comments: oxc_codegen::CommentOptions::disabled(),
            ..oxc_codegen::CodegenOptions::default()
        })
        .with_scoping(minified.scoping)
        .build(&program)
        .code;

    Ok(code)
}

/// Determines if a TypeScript or JSX transform pass is needed based on
/// input/output extensions (plain `.jsx` input included).
fn should_transform_typescript(input_path: &Path, output_path: &Path) -> bool {
    let input_ext = input_path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let output_ext = output_path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("");

    matches!(
        (input_ext, output_ext),
        ("ts", "js")
            | ("mts", "js")
            | ("tsx", "jsx")
            | ("ts", "jsx")
            | ("tsx", "js")
            | ("jsx", "js")
    )
}
