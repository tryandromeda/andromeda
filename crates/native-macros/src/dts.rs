// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use syn::{
    Attribute, FnArg, GenericArgument, ImplItem, Item, ItemFn, ItemImpl, ItemStruct, LitStr, Pat,
    PatType, PathArguments, ReturnType, Type,
};

/// Extract all `#[doc = "..."]` lines from an item's attributes.
pub fn extract_docs(attrs: &[Attribute]) -> Vec<String> {
    let mut lines = Vec::new();
    for attr in attrs {
        if !attr.path().is_ident("doc") {
            continue;
        }
        if let syn::Meta::NameValue(nv) = &attr.meta
            && let syn::Expr::Lit(expr_lit) = &nv.value
            && let syn::Lit::Str(lit) = &expr_lit.lit
        {
            let s = lit.value();
            let trimmed = s.strip_prefix(' ').unwrap_or(&s);
            lines.push(trimmed.to_string());
        }
    }
    lines
}

/// Format extracted doc lines as a JSDoc comment block with the given indentation.
pub fn format_jsdoc(docs: &[String], indent: &str) -> String {
    if docs.is_empty() {
        return String::new();
    }
    if docs.len() == 1 {
        return format!("{indent}/** {} */\n", docs[0].trim());
    }
    let mut out = format!("{indent}/**\n");
    for line in docs {
        if line.trim().is_empty() {
            out.push_str(&format!("{indent} *\n"));
        } else {
            out.push_str(&format!("{indent} * {line}\n"));
        }
    }
    out.push_str(&format!("{indent} */\n"));
    out
}

/// Extract a named string argument from `#[js(key = "...")]` or `#[native_fn(key = "...")]`.
pub fn extract_js_attr_str(attrs: &[Attribute], key: &str) -> Option<String> {
    for attr in attrs {
        if !attr.path().is_ident("js") && !attr.path().is_ident("native_fn") {
            continue;
        }
        let Ok(list) = attr.meta.require_list() else {
            continue;
        };
        let mut found = None;
        let _ = list.parse_nested_meta(|meta| {
            if meta.path.is_ident(key) {
                let value = meta.value()?;
                let lit: LitStr = value.parse()?;
                found = Some(lit.value());
            } else if meta.input.peek(syn::Token![=]) {
                let _ = meta.value()?.parse::<syn::Expr>();
            }
            Ok(())
        });
        if found.is_some() {
            return found;
        }
    }
    None
}

/// Extract all `#[js(ts_decl = "...")]` raw TypeScript declarations on a module.
pub fn extract_ts_decls(attrs: &[Attribute]) -> Vec<String> {
    let mut decls = Vec::new();
    for attr in attrs {
        if !attr.path().is_ident("js") {
            continue;
        }
        let Ok(list) = attr.meta.require_list() else {
            continue;
        };
        let _ = list.parse_nested_meta(|meta| {
            if meta.path.is_ident("ts_decl") {
                let value = meta.value()?;
                let lit: LitStr = value.parse()?;
                decls.push(lit.value());
            } else if meta.input.peek(syn::Token![=]) {
                let _ = meta.value()?.parse::<syn::Expr>();
            }
            Ok(())
        });
    }
    decls
}

/// Convert a Rust type into a TypeScript type string.
pub fn rust_type_to_ts(ty: &Type, for_return: bool) -> (String, bool) {
    match ty {
        Type::Tuple(t) if t.elems.is_empty() => ("void".to_string(), false),
        Type::Reference(r) => rust_type_to_ts(&r.elem, for_return),
        Type::Path(tp) => {
            let Some(seg) = tp.path.segments.last() else {
                return ("unknown".to_string(), false);
            };
            let ident = seg.ident.to_string();
            match ident.as_str() {
                "String" | "str" => ("string".to_string(), false),
                "bool" => ("boolean".to_string(), false),
                "i8" | "i16" | "i32" | "u8" | "u16" | "u32" | "f32" | "f64" => {
                    ("number".to_string(), false)
                }
                "i64" | "u64" | "isize" | "usize" | "JsBigInt" | "JsSignedBigInt" => {
                    ("bigint".to_string(), false)
                }
                "Value" | "Object" => ("unknown".to_string(), false),
                "Option" => {
                    let inner = first_generic_type(&seg.arguments)
                        .map(|t| rust_type_to_ts(t, for_return).0)
                        .unwrap_or_else(|| "unknown".to_string());
                    if for_return {
                        (format!("{inner} | null"), true)
                    } else {
                        (inner, true)
                    }
                }
                "Vec" => {
                    let inner = first_generic_type(&seg.arguments)
                        .map(|t| rust_type_to_ts(t, for_return).0)
                        .unwrap_or_else(|| "unknown".to_string());
                    (format!("{inner}[]"), false)
                }
                "Result" | "JsClassInstance" => first_generic_type(&seg.arguments)
                    .map(|t| rust_type_to_ts(t, for_return))
                    .unwrap_or_else(|| ("void".to_string(), false)),
                other => (other.to_string(), false),
            }
        }
        _ => ("unknown".to_string(), false),
    }
}

fn first_generic_type(args: &PathArguments) -> Option<&Type> {
    let PathArguments::AngleBracketed(ab) = args else {
        return None;
    };
    for arg in &ab.args {
        if let GenericArgument::Type(ty) = arg {
            return Some(ty);
        }
    }
    None
}

fn is_injected_param(name: &str, ty: &Type) -> bool {
    if let Type::Reference(r) = ty
        && let Type::Path(tp) = r.elem.as_ref()
        && let Some(seg) = tp.path.segments.last()
        && (seg.ident == "Agent" || seg.ident == "GcScope")
    {
        return true;
    }
    if let Type::Path(tp) = ty
        && let Some(seg) = tp.path.segments.last()
    {
        if seg.ident == "ArgumentsList" {
            return true;
        }
        if seg.ident == "Value" && (name == "this" || name == "_this") {
            return true;
        }
    }
    false
}

fn snake_to_camel(s: &str) -> String {
    let mut out = String::new();
    let mut upper_next = false;
    for ch in s.chars() {
        if ch == '_' {
            upper_next = true;
        } else if upper_next {
            out.push(ch.to_ascii_uppercase());
            upper_next = false;
        } else {
            out.push(ch);
        }
    }
    out
}

fn format_params<'a>(inputs: impl Iterator<Item = &'a FnArg>) -> String {
    let mut parts = Vec::new();
    for input in inputs {
        let FnArg::Typed(PatType { attrs, pat, ty, .. }) = input else {
            continue;
        };
        let raw_name = match pat.as_ref() {
            Pat::Ident(pi) => pi.ident.to_string(),
            _ => "arg".to_string(),
        };
        if is_injected_param(&raw_name, ty) {
            continue;
        }
        let param_name = extract_js_attr_str(attrs, "name")
            .unwrap_or_else(|| snake_to_camel(raw_name.trim_start_matches('_')));
        let (ts_ty, is_opt) = if let Some(override_ty) = extract_js_attr_str(attrs, "ts_type") {
            let (_, opt) = rust_type_to_ts(ty, false);
            (override_ty, opt)
        } else {
            rust_type_to_ts(ty, false)
        };
        if is_opt {
            parts.push(format!("{param_name}?: {ts_ty}"));
        } else {
            parts.push(format!("{param_name}: {ts_ty}"));
        }
    }
    parts.join(", ")
}

fn format_return_type(attrs: &[Attribute], output: &ReturnType) -> String {
    if let Some(override_ret) = extract_js_attr_str(attrs, "ts_return") {
        return override_ret;
    }
    match output {
        ReturnType::Default => "void".to_string(),
        ReturnType::Type(_, ty) => rust_type_to_ts(ty, true).0,
    }
}

fn render_interface(item: &ItemStruct) -> String {
    let mut out = String::new();
    out.push_str(&format_jsdoc(&extract_docs(&item.attrs), "  "));
    let name = extract_js_attr_str(&item.attrs, "name").unwrap_or_else(|| item.ident.to_string());
    out.push_str(&format!("  export interface {name} {{\n"));
    if let syn::Fields::Named(fields) = &item.fields {
        for field in &fields.named {
            out.push_str(&format_jsdoc(&extract_docs(&field.attrs), "    "));
            let raw_name = field
                .ident
                .as_ref()
                .map(|i| i.to_string())
                .unwrap_or_default();
            let field_name = extract_js_attr_str(&field.attrs, "name")
                .unwrap_or_else(|| snake_to_camel(&raw_name));
            let (ts_ty, is_opt) =
                if let Some(override_ty) = extract_js_attr_str(&field.attrs, "ts_type") {
                    let (_, opt) = rust_type_to_ts(&field.ty, false);
                    (override_ty, opt)
                } else {
                    rust_type_to_ts(&field.ty, false)
                };
            let opt_mark = if is_opt { "?" } else { "" };
            out.push_str(&format!("    {field_name}{opt_mark}: {ts_ty};\n"));
        }
    }
    out.push_str("  }\n");
    out
}

fn render_function(func: &ItemFn, js_name: &str) -> String {
    let mut out = String::new();
    out.push_str(&format_jsdoc(&extract_docs(&func.attrs), "  "));
    let params = format_params(func.sig.inputs.iter());
    let ret = format_return_type(&func.attrs, &func.sig.output);
    out.push_str(&format!("  export function {js_name}({params}): {ret};\n"));
    out
}

fn render_class(item_impl: &ItemImpl, class_name: &str, struct_docs: &[String]) -> String {
    let mut out = String::new();
    let impl_docs = extract_docs(&item_impl.attrs);
    let docs = if !struct_docs.is_empty() {
        struct_docs
    } else {
        &impl_docs
    };
    out.push_str(&format_jsdoc(docs, "  "));
    out.push_str(&format!("  export class {class_name} {{\n"));
    for declaration in extract_ts_decls(&item_impl.attrs) {
        for line in declaration.lines() {
            out.push_str(&format!("    {line}\n"));
        }
    }

    let mut getters: std::collections::BTreeMap<String, (Vec<String>, String, bool)> =
        std::collections::BTreeMap::new();
    let mut setters: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();

    for item in &item_impl.items {
        let ImplItem::Fn(method) = item else {
            continue;
        };
        let declarations = extract_ts_decls(&method.attrs);
        if !declarations.is_empty() {
            out.push_str(&format_jsdoc(&extract_docs(&method.attrs), "    "));
            for declaration in declarations {
                for line in declaration.lines() {
                    out.push_str(&format!("    {line}\n"));
                }
            }
            continue;
        }
        let is_ctor = method
            .attrs
            .iter()
            .any(|a| a.path().is_ident("constructor"));
        let is_getter = method.attrs.iter().any(|a| a.path().is_ident("getter"));
        let is_setter = method.attrs.iter().any(|a| a.path().is_ident("setter"));
        let js_name = crate::extract_js_name(&method.attrs)
            .or_else(|| extract_js_attr_str(&method.attrs, "name"))
            .unwrap_or_else(|| method.sig.ident.to_string());

        if is_ctor {
            out.push_str(&format_jsdoc(&extract_docs(&method.attrs), "    "));
            let params = format_params(method.sig.inputs.iter());
            out.push_str(&format!("    constructor({params});\n"));
        } else if is_getter {
            let ret = format_return_type(&method.attrs, &method.sig.output);
            getters.insert(js_name, (extract_docs(&method.attrs), ret, true));
        } else if is_setter {
            setters.insert(js_name);
        } else {
            let has_receiver = method
                .sig
                .inputs
                .iter()
                .any(|arg| matches!(arg, FnArg::Receiver(_)));
            let static_prefix = if has_receiver || crate::js_flag(&method.attrs, "instance") {
                ""
            } else {
                "static "
            };
            out.push_str(&format_jsdoc(&extract_docs(&method.attrs), "    "));
            let params = format_params(method.sig.inputs.iter());
            let ret = format_return_type(&method.attrs, &method.sig.output);
            out.push_str(&format!("    {static_prefix}{js_name}({params}): {ret};\n"));
        }
    }

    for (prop_name, (docs, ret, _)) in getters {
        out.push_str(&format_jsdoc(&docs, "    "));
        let readonly = if setters.contains(&prop_name) {
            ""
        } else {
            "readonly "
        };
        out.push_str(&format!("    {readonly}{prop_name}: {ret};\n"));
    }

    out.push_str("  }\n");
    out
}

/// Generate a complete TypeScript declaration file for a `#[native_module]`.
pub fn generate_module_dts(specifier: &str, module_attrs: &[Attribute], items: &[Item]) -> String {
    let mut out = String::new();
    out.push_str("// This Source Code Form is subject to the terms of the Mozilla Public\n");
    out.push_str("// License, v. 2.0. If a copy of the MPL was not distributed with this\n");
    out.push_str("// file, You can obtain one at https://mozilla.org/MPL/2.0/.\n\n");
    out.push_str("// Auto-generated from Rust native module. Do not edit by hand.\n\n");
    out.push_str(&format!("declare module \"{specifier}\" {{\n"));

    let mod_docs = extract_docs(module_attrs);
    if !mod_docs.is_empty() {
        out.push_str(&format_jsdoc(&mod_docs, "  "));
    }

    let mut struct_docs_map: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    for item in items {
        if let Item::Struct(s) = item {
            struct_docs_map.insert(s.ident.to_string(), extract_docs(&s.attrs));
        }
    }

    for decl in extract_ts_decls(module_attrs) {
        for line in decl.lines() {
            if line.trim().is_empty() {
                out.push('\n');
            } else {
                out.push_str(&format!("  {line}\n"));
            }
        }
        out.push('\n');
    }

    for item in items {
        match item {
            Item::Struct(s)
                if s.attrs
                    .iter()
                    .any(|a| a.path().is_ident("native_interface")) =>
            {
                out.push_str(&render_interface(s));
                out.push('\n');
            }
            Item::Impl(item_impl)
                if item_impl
                    .attrs
                    .iter()
                    .any(|a| a.path().is_ident("native_class")) =>
            {
                let type_name = match item_impl.self_ty.as_ref() {
                    Type::Path(tp) => tp
                        .path
                        .segments
                        .last()
                        .map(|s| s.ident.to_string())
                        .unwrap_or_default(),
                    _ => String::new(),
                };
                let class_name = extract_js_attr_str(&item_impl.attrs, "name")
                    .unwrap_or_else(|| type_name.clone());
                let sdocs = struct_docs_map
                    .get(&type_name)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                out.push_str(&render_class(item_impl, &class_name, sdocs));
                out.push('\n');
            }
            Item::Fn(func) if func.attrs.iter().any(|a| a.path().is_ident("native_fn")) => {
                let js_name = extract_js_attr_str(&func.attrs, "name")
                    .unwrap_or_else(|| func.sig.ident.to_string());
                out.push_str(&render_function(func, &js_name));
                out.push('\n');
            }
            _ => {}
        }
    }

    while out.ends_with("\n\n") {
        out.pop();
    }
    out.push_str("}\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_exposed_accessor_names_and_emits_class_declarations() {
        let item: ItemImpl = syn::parse_quote! {
            #[native_class]
            #[js(ts_decl = "static parse(input: string): Example | null;\n[Symbol.iterator](): IterableIterator<string>;")]
            impl Example {
                #[js(ts_decl = "request<T>(name: string, callback: () => T): Promise<T>;")]
                fn request() { todo!() }
                #[getter(name = "searchParams")]
                fn search_params(&self) -> String { todo!() }
                #[getter(name = "href")]
                fn href(&self) -> String { todo!() }
                #[setter(name = "href")]
                fn set_href(&self, value: String) { todo!() }
                #[getter("hasRegExpGroups")]
                fn has_regexp_groups(&self) -> bool { todo!() }
            }
        };
        let declaration = render_class(&item, "Example", &[]);
        assert!(declaration.contains("request<T>(name: string, callback: () => T): Promise<T>;"));
        assert!(!declaration.contains("static request()"));
        assert!(declaration.contains("    href: string;"));
        assert!(!declaration.contains("readonly href"));
        assert!(declaration.contains("readonly searchParams: string;"));
        assert!(declaration.contains("readonly hasRegExpGroups: boolean;"));
        assert!(declaration.contains("    static parse(input: string): Example | null;"));
        assert!(declaration.contains("    [Symbol.iterator](): IterableIterator<string>;"));
    }
}
