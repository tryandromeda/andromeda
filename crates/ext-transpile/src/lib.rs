// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::path::Path;

use andromeda_core::{Extension, ExtensionModule, ExtensionOp};
use nova_vm::{
    ecmascript::{Agent, ArgumentsList, ExceptionType, JsResult, Value},
    engine::{Bindable, GcScope},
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

#[derive(Default)]
pub struct TranspileExt;

#[hotpath::measure_all]
impl TranspileExt {
    pub fn new_extension() -> Extension {
        Extension {
            modules: const {
                &[ExtensionModule::new(
                    "andromeda:transpile",
                    include_str!("./transpile.ts"),
                )]
            },
            id: "andromeda:transpile",
            dependencies: &[],
            ops: vec![ExtensionOp::new(
                "internal_transpile",
                Self::internal_transpile,
                4,
                false,
            )],
            storage: None,
            files: vec![],
        }
    }

    fn internal_transpile<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let source = args
            .get(0)
            .to_string(agent, gc.reborrow())
            .unbind()?
            .as_str(agent)
            .unwrap_or("")
            .to_string();
        let filename = args
            .get(1)
            .to_string(agent, gc.reborrow())
            .unbind()?
            .as_str(agent)
            .unwrap_or("module.tsx")
            .to_string();
        let jsx_import_source = args
            .get(2)
            .to_string(agent, gc.reborrow())
            .unbind()?
            .as_str(agent)
            .unwrap_or("")
            .to_string();
        let minify = args
            .get(3)
            .to_string(agent, gc.reborrow())
            .unbind()?
            .as_str(agent)
            .unwrap_or("false")
            == "true";

        let jsx_opt = if jsx_import_source.is_empty() {
            None
        } else {
            Some(jsx_import_source.as_str())
        };

        match transpile_source(&source, &filename, jsx_opt, minify) {
            Ok(code) => Ok(Value::from_string(agent, code, gc.nogc()).unbind()),
            Err(message) => {
                Err(agent.throw_exception(ExceptionType::SyntaxError, message, gc.into_nogc()))
            }
        }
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
}
