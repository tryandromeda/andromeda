// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::path::Path;

use andromeda_core::Extension;
use andromeda_native::prelude::*;
use nova_vm::{
    ecmascript::{Agent, InternalMethods, Object, PropertyKey, Value},
    engine::{Bindable, GcScope, Scopable},
};
use oxc_allocator::Allocator;
use oxc_codegen::{Codegen, CodegenOptions};
use oxc_parser::Parser;
use oxc_semantic::SemanticBuilder;
use oxc_span::SourceType;
use oxc_transformer::{JsxRuntime, TransformOptions, Transformer};

pub fn transpile_source(
    source: &str,
    filename: &str,
    jsx_import_source: Option<&str>,
    minify: bool,
) -> Result<String, String> {
    let allocator = Allocator::default();
    let source_type = SourceType::from_path(filename).unwrap_or_else(|_| SourceType::tsx());
    let parsed = Parser::new(&allocator, source, source_type).parse();
    if !parsed.errors.is_empty() {
        let messages: Vec<String> = parsed.errors.iter().map(|e| e.to_string()).collect();
        return Err(format!(
            "Failed to parse {filename}: {}",
            messages.join("; ")
        ));
    }

    let mut program = parsed.program;
    let semantic = SemanticBuilder::new().build(&program);

    let mut options = TransformOptions::default();
    options.jsx.runtime = JsxRuntime::Automatic;
    options.jsx.development = false;
    if let Some(import_source) = jsx_import_source
        && !import_source.is_empty()
    {
        options.jsx.import_source = Some(import_source.to_string());
    }

    let transformed = Transformer::new(&allocator, Path::new(filename), &options)
        .build_with_scoping(semantic.semantic.into_scoping(), &mut program);
    if !transformed.errors.is_empty() {
        let messages: Vec<String> = transformed.errors.iter().map(|e| e.to_string()).collect();
        return Err(format!(
            "Failed to transform {filename}: {}",
            messages.join("; ")
        ));
    }

    let codegen_options = CodegenOptions {
        minify,
        ..Default::default()
    };
    Ok(Codegen::new()
        .with_options(codegen_options)
        .build(&program)
        .code)
}

#[native_module("andromeda:transpile")]
pub mod transpile_module {
    use super::*;

    /// Options controlling TypeScript and JSX transpilation.
    #[native_interface]
    #[derive(Default)]
    pub struct TranspileOptions {
        /// Filename used to infer TypeScript and JSX syntax. Defaults to "module.tsx".
        pub filename: Option<String>,
        /// Automatic JSX runtime import source, such as "preact" or "react".
        #[js(name = "jsxImportSource")]
        pub jsx_import_source: Option<String>,
        /// Minify whitespace and comments in emitted JavaScript.
        pub minify: Option<bool>,
    }

    /// Transpile TypeScript and JSX source code to ES module JavaScript via OXC.
    #[native_fn]
    pub fn transpile(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        source: String,
        #[js(ts_type = "TranspileOptions")] options: Option<Object<'static>>,
    ) -> Result<String, JsError> {
        let mut filename = String::from("module.tsx");
        let mut jsx_import_source: Option<String> = None;
        let mut minify = false;

        if let Some(opts) = options {
            let scoped = opts.scope(agent, gc.nogc());

            let fname_key = PropertyKey::from_static_str(agent, "filename", gc.nogc()).unbind();
            if let Ok(val) = scoped.get(agent).internal_get(
                agent,
                fname_key,
                Value::from(scoped.get(agent)),
                gc.reborrow(),
            ) {
                let val = val.unbind();
                if !val.is_undefined()
                    && !val.is_null()
                    && let Ok(s) = String::from_js(agent, val, gc.reborrow())
                {
                    filename = s;
                }
            }

            let jsx_key =
                PropertyKey::from_static_str(agent, "jsxImportSource", gc.nogc()).unbind();
            if let Ok(val) = scoped.get(agent).internal_get(
                agent,
                jsx_key,
                Value::from(scoped.get(agent)),
                gc.reborrow(),
            ) {
                let val = val.unbind();
                if !val.is_undefined()
                    && !val.is_null()
                    && let Ok(s) = String::from_js(agent, val, gc.reborrow())
                    && !s.is_empty()
                {
                    jsx_import_source = Some(s);
                }
            }

            let min_key = PropertyKey::from_static_str(agent, "minify", gc.nogc()).unbind();
            if let Ok(val) = scoped.get(agent).internal_get(
                agent,
                min_key,
                Value::from(scoped.get(agent)),
                gc.reborrow(),
            ) {
                let val = val.unbind();
                if !val.is_undefined() && !val.is_null() {
                    minify = bool::from_js(agent, val, gc.reborrow()).unwrap_or(false);
                }
            }
        }

        transpile_source(&source, &filename, jsx_import_source.as_deref(), minify)
            .map_err(JsError::syntax_error)
    }
}

#[derive(Default)]
pub struct TranspileExt;

impl TranspileExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        transpile_module::new_extension()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transpiles_tsx_with_preact_and_unicode() {
        let source = r#"
import { useState } from "preact/hooks";
export interface Props { label: string }
export default function Counter({ label }: Props) {
  const [n, setN] = useState<number>(0);
  return <button onClick={() => setN(n + 1)}>{label}…</button>;
}
"#;
        let out = transpile_source(source, "Counter.tsx", Some("preact"), false).unwrap();
        assert!(out.contains("preact/jsx-runtime"));
        assert!(!out.contains("interface Props"));
        assert!(out.contains("…"));
    }

    #[test]
    fn respects_file_jsx_pragma_and_minify() {
        let source = "/** @jsxImportSource custom-jsx */\nexport default <div />;";
        let out = transpile_source(source, "App.tsx", Some("preact"), true).unwrap();
        assert!(out.contains("custom-jsx/jsx-runtime"));
    }

    #[test]
    fn syncs_generated_dts() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/transpile.d.ts");
        std::fs::write(&path, transpile_module::DTS).unwrap();
        assert!(transpile_module::DTS.contains("export interface TranspileOptions"));
        assert!(transpile_module::DTS.contains("export function transpile("));
    }
}
