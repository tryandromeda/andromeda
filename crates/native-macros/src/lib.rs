// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

mod dts;

use proc_macro::TokenStream;
use proc_macro2::{Span, TokenStream as TokenStream2};
use quote::{format_ident, quote};
use syn::{
    Attribute, FnArg, Ident, ImplItem, Item, ItemFn, ItemImpl, ItemMod, ItemStruct, LitStr, Pat,
    PatType, Receiver, ReturnType, Type, parse_macro_input,
};

/// Mark a Rust struct to emit a TypeScript `export interface` in the module's `.d.ts`.
#[proc_macro_attribute]
pub fn native_interface(_attr: TokenStream, item: TokenStream) -> TokenStream {
    let mut item_struct = parse_macro_input!(item as ItemStruct);
    item_struct.attrs.retain(|attr| !attr.path().is_ident("js"));
    if let syn::Fields::Named(ref mut fields) = item_struct.fields {
        for field in &mut fields.named {
            field.attrs.retain(|attr| !attr.path().is_ident("js"));
        }
    }
    quote! { #item_struct }.into()
}

/// Mark a Rust function to generate a Nova BuiltinFunction wrapper.
#[proc_macro_attribute]
pub fn native_fn(attr: TokenStream, item: TokenStream) -> TokenStream {
    let custom_name = parse_optional_name(attr.into());
    let func = parse_macro_input!(item as ItemFn);
    match expand_native_fn(&func, custom_name) {
        Ok(tokens) => tokens.into(),
        Err(err) => err.to_compile_error().into(),
    }
}

/// Mark an `impl` block to implement `NativeClass` and generate Nova constructor/prototype objects.
#[proc_macro_attribute]
pub fn native_class(attr: TokenStream, item: TokenStream) -> TokenStream {
    let custom_name = parse_optional_name(attr.into());
    let item_impl = parse_macro_input!(item as ItemImpl);
    match expand_native_class(item_impl, custom_name) {
        Ok(tokens) => tokens.into(),
        Err(err) => err.to_compile_error().into(),
    }
}

/// Mark a Rust module to generate a pure-Rust `Extension` backed by Nova `SyntheticModule`.
#[proc_macro_attribute]
pub fn native_module(attr: TokenStream, item: TokenStream) -> TokenStream {
    let specifier = parse_macro_input!(attr as LitStr);
    let module = parse_macro_input!(item as ItemMod);
    match expand_native_module(specifier, module) {
        Ok(tokens) => tokens.into(),
        Err(err) => err.to_compile_error().into(),
    }
}

fn parse_optional_name(tokens: TokenStream2) -> Option<String> {
    if tokens.is_empty() {
        return None;
    }
    if let Ok(lit) = syn::parse2::<LitStr>(tokens.clone()) {
        return Some(lit.value());
    }
    let meta = syn::parse2::<syn::MetaNameValue>(tokens).ok()?;
    if meta.path.is_ident("name")
        && let syn::Expr::Lit(expr_lit) = meta.value
        && let syn::Lit::Str(lit) = expr_lit.lit
    {
        return Some(lit.value());
    }
    None
}

fn has_attr(attrs: &[Attribute], name: &str) -> bool {
    attrs.iter().any(|attr| attr.path().is_ident(name))
}

pub(crate) fn js_flag(attrs: &[Attribute], name: &str) -> bool {
    attrs
        .iter()
        .filter(|attr| attr.path().is_ident("js"))
        .any(|attr| {
            let mut found = false;
            let _ = attr.parse_nested_meta(|meta| {
                if meta.path.is_ident(name) {
                    found = true;
                }
                if meta.input.peek(syn::Token![=]) {
                    let _: syn::Expr = meta.value()?.parse()?;
                }
                Ok(())
            });
            found
        })
}

fn js_integer(attrs: &[Attribute], name: &str) -> Option<u32> {
    let mut result = None;
    for attr in attrs.iter().filter(|attr| attr.path().is_ident("js")) {
        let _ = attr.parse_nested_meta(|meta| {
            if meta.path.is_ident(name) {
                result = Some(meta.value()?.parse::<syn::LitInt>()?.base10_parse()?);
            } else if meta.input.peek(syn::Token![=]) {
                let _: syn::Expr = meta.value()?.parse()?;
            }
            Ok(())
        });
    }
    result
}

fn required_args(params: &[(Ident, ParamKind)]) -> u32 {
    params.iter().filter_map(|(_, kind)| match kind {
        ParamKind::JsArg { ty, .. } => Some(ty),
        _ => None,
    }).take_while(|ty| !matches!(ty.as_ref(), Type::Path(path) if path.path.segments.last().is_some_and(|part| part.ident == "Option"))).count() as u32
}

fn require_arguments(required: u32, name: &str) -> TokenStream2 {
    quote! {
        if args.len() < #required as usize {
            return Err(agent.throw_exception(
                ::nova_vm::ecmascript::ExceptionType::TypeError,
                format!("{} requires at least {} arguments", #name, #required),
                gc.nogc(),
            ).unbind());
        }
    }
}

fn extract_js_name(attrs: &[Attribute]) -> Option<String> {
    for attr in attrs {
        if (attr.path().is_ident("js")
            || attr.path().is_ident("getter")
            || attr.path().is_ident("setter")
            || attr.path().is_ident("native_fn"))
            && let syn::Meta::List(list) = &attr.meta
            && let Some(name) = parse_optional_name(list.tokens.clone())
        {
            return Some(name);
        }
    }
    None
}

fn extract_js_symbol(attrs: &[Attribute]) -> Option<String> {
    for attr in attrs {
        if attr.path().is_ident("js")
            && let syn::Meta::List(list) = &attr.meta
            && let Ok(meta) = syn::parse2::<syn::MetaNameValue>(list.tokens.clone())
            && meta.path.is_ident("symbol")
            && let syn::Expr::Lit(expr_lit) = meta.value
            && let syn::Lit::Str(lit) = expr_lit.lit
        {
            return Some(lit.value());
        }
    }
    None
}

fn strip_helper_attrs(attrs: &mut Vec<Attribute>) {
    attrs.retain(|attr| {
        !attr.path().is_ident("constructor")
            && !attr.path().is_ident("getter")
            && !attr.path().is_ident("setter")
            && !attr.path().is_ident("js")
    });
}

enum ParamKind {
    AgentMut,
    AgentRef,
    GcMut,
    ThisValue,
    ArgsList,
    JsArg { index: usize, ty: Box<Type> },
}

type ClassifiedParams = (Option<Receiver>, Vec<(Ident, ParamKind)>, u32);

fn classify_params<'a>(inputs: impl Iterator<Item = &'a FnArg>) -> syn::Result<ClassifiedParams> {
    let mut receiver = None;
    let mut params = Vec::new();
    let mut js_index = 0usize;

    for input in inputs {
        match input {
            FnArg::Receiver(r) => {
                receiver = Some(r.clone());
            }
            FnArg::Typed(PatType { pat, ty, .. }) => {
                let name = match pat.as_ref() {
                    Pat::Ident(pi) => pi.ident.clone(),
                    _ => format_ident!("__arg_{}", js_index),
                };
                let kind = classify_typed_param(&name, ty, &mut js_index);
                params.push((name, kind));
            }
        }
    }
    Ok((receiver, params, js_index as u32))
}

fn classify_typed_param(name: &Ident, ty: &Type, js_index: &mut usize) -> ParamKind {
    if let Type::Reference(r) = ty
        && let Type::Path(tp) = r.elem.as_ref()
        && let Some(seg) = tp.path.segments.last()
    {
        if seg.ident == "Agent" {
            return if r.mutability.is_some() {
                ParamKind::AgentMut
            } else {
                ParamKind::AgentRef
            };
        }
        if seg.ident == "GcScope" {
            return ParamKind::GcMut;
        }
    }
    if let Type::Path(tp) = ty
        && let Some(seg) = tp.path.segments.last()
    {
        if seg.ident == "ArgumentsList" {
            return ParamKind::ArgsList;
        }
        if seg.ident == "Value" && (name == "this" || name == "_this") {
            return ParamKind::ThisValue;
        }
    }
    let idx = *js_index;
    *js_index += 1;
    ParamKind::JsArg {
        index: idx,
        ty: Box::new(ty.clone()),
    }
}

fn engine_handle(ty: &Type) -> Option<bool> {
    let Type::Path(path) = ty else {
        return None;
    };
    let last = path.path.segments.last()?;
    if [
        "Value",
        "Object",
        "Function",
        "EmbedderObject",
        "Array",
        "Promise",
        "ArrayBuffer",
        "SharedArrayBuffer",
        "TypedArray",
    ]
    .iter()
    .any(|name| last.ident == *name)
    {
        return Some(false);
    }
    if last.ident == "Option" {
        let syn::PathArguments::AngleBracketed(arguments) = &last.arguments else {
            return None;
        };
        if let Some(syn::GenericArgument::Type(inner)) = arguments.args.first() {
            return engine_handle(inner).map(|_| true);
        }
    }
    None
}

fn build_arg_extractions(
    params: &[(Ident, ParamKind)],
    webidl: bool,
) -> (
    Vec<TokenStream2>,
    Vec<TokenStream2>,
    Vec<TokenStream2>,
    TokenStream2,
) {
    let mut extractions = Vec::new();
    let mut call_args = Vec::new();
    let mut refreshes = Vec::new();
    let count = params
        .iter()
        .filter(|(_, kind)| matches!(kind, ParamKind::JsArg { .. }))
        .count();
    let mixed = count > 0
        && params
            .iter()
            .any(|(_, kind)| matches!(kind, ParamKind::ArgsList));
    let input_roots = if mixed {
        quote! {
            let __js_input_roots: Vec<_> = args.iter().map(|value| ::nova_vm::engine::Scopable::scope(*value, agent, gc.nogc())).collect();
        }
    } else if count > 0 {
        let indices = 0..count;
        quote! {
            let __js_input_roots = [#(::nova_vm::engine::Scopable::scope(args.get(#indices), agent, gc.nogc())),*];
        }
    } else {
        quote! {}
    };

    for (ident, kind) in params {
        match kind {
            ParamKind::AgentMut => call_args.push(quote! { agent }),
            ParamKind::AgentRef => call_args.push(quote! { &*agent }),
            ParamKind::GcMut => call_args.push(quote! { &mut gc }),
            ParamKind::ThisValue => call_args.push(quote! { this.unbind() }),
            ParamKind::ArgsList => call_args.push(quote! { args }),
            ParamKind::JsArg { index, ty } => {
                let var = format_ident!("__js_arg_{}", ident);
                let mut conversion = quote! { <#ty as ::andromeda_native::FromJsValue>::from_js };
                if webidl
                    && let Type::Path(path) = ty.as_ref()
                    && let Some(segment) = path.path.segments.last()
                {
                    if segment.ident == "Option" {
                        if let syn::PathArguments::AngleBracketed(arguments) = &segment.arguments {
                            let inner = arguments.args.first().unwrap();
                            conversion =
                                quote! { ::andromeda_native::from_webidl_optional::<#inner> };
                            if let syn::GenericArgument::Type(Type::Path(path)) = inner {
                                if path.path.is_ident("u32") {
                                    conversion =
                                        quote! { ::andromeda_native::from_webidl_optional_u32 };
                                }
                                if path.path.is_ident("i32") {
                                    conversion =
                                        quote! { ::andromeda_native::from_webidl_optional_i32 };
                                }
                            }
                        }
                    } else if segment.ident == "u32" {
                        conversion = quote! { ::andromeda_native::from_webidl_u32 };
                    } else if segment.ident == "i32" {
                        conversion = quote! { ::andromeda_native::from_webidl_i32 };
                    }
                }
                extractions.push(quote! {
                    let #var: #ty = #conversion(
                        agent,
                        __js_input_roots.get(#index).map_or(::nova_vm::ecmascript::Value::Undefined, |root| root.get(agent)),
                        gc.reborrow(),
                    )
                    .map_err(|e| e.unbind())?;
                });
                if let Some(optional) = engine_handle(ty) {
                    let root = format_ident!("__js_root_{}", ident);
                    if optional {
                        extractions.push(quote! { let #root = #var.map(|value| ::nova_vm::engine::Scopable::scope(value, agent, gc.nogc())); });
                        refreshes.push(
                            quote! { let #var: #ty = #root.as_ref().map(|root| root.get(agent)); },
                        );
                    } else {
                        extractions.push(quote! { let #root = ::nova_vm::engine::Scopable::scope(#var, agent, gc.nogc()); });
                        refreshes.push(quote! { let #var: #ty = #root.get(agent); });
                    }
                }
                call_args.push(quote! { #var });
            }
        }
    }

    if mixed {
        refreshes.push(quote! {
            let mut __js_refreshed_args: Vec<_> = __js_input_roots.iter().map(|root| root.get(agent)).collect();
            let args = ::nova_vm::ecmascript::ArgumentsList::from_mut_slice(&mut __js_refreshed_args);
        });
    }
    (extractions, call_args, refreshes, input_roots)
}

fn strip_param_js_attrs(sig: &mut syn::Signature) {
    for input in &mut sig.inputs {
        if let FnArg::Typed(pat_type) = input {
            pat_type.attrs.retain(|attr| !attr.path().is_ident("js"));
        }
    }
}

fn expand_native_fn(func: &ItemFn, custom_name: Option<String>) -> syn::Result<TokenStream2> {
    let mut clean_func = func.clone();
    let fn_ident = clean_func.sig.ident.clone();
    let js_name = custom_name
        .or_else(|| dts::extract_js_attr_str(&clean_func.attrs, "name"))
        .unwrap_or_else(|| fn_ident.to_string());
    clean_func.attrs.retain(|attr| !attr.path().is_ident("js"));
    strip_param_js_attrs(&mut clean_func.sig);

    let wrapper_ident = format_ident!("__nova_{}", fn_ident);
    let arity_ident = format_ident!("__NOVA_ARITY_{}", fn_ident.to_string().to_uppercase());
    let name_ident = format_ident!("__NOVA_NAME_{}", fn_ident.to_string().to_uppercase());
    let vis = &clean_func.vis;

    let (_receiver, params, arity) = classify_params(clean_func.sig.inputs.iter())?;
    let (extractions, call_args, refreshes, input_roots) = build_arg_extractions(&params, false);

    let call_expr = quote! { #fn_ident(#(#call_args),*) };
    let return_stmt = match &clean_func.sig.output {
        ReturnType::Default => quote! {
            #call_expr;
            Ok(::nova_vm::ecmascript::Value::Undefined)
        },
        ReturnType::Type(_, _) => quote! {
            let __ret = #call_expr;
            ::andromeda_native::ToJsValue::to_js(__ret, agent, gc)
        },
    };

    Ok(quote! {
        #clean_func

        #[doc(hidden)]
        #[allow(non_upper_case_globals)]
        #vis const #arity_ident: u32 = #arity;

        #[doc(hidden)]
        #[allow(non_upper_case_globals)]
        #vis const #name_ident: &'static str = #js_name;

        #[doc(hidden)]
        #[allow(non_snake_case, unused_mut, unused_variables)]
        #vis fn #wrapper_ident<'gc>(
            agent: &mut ::nova_vm::ecmascript::Agent,
            this: ::nova_vm::ecmascript::Value,
            args: ::nova_vm::ecmascript::ArgumentsList,
            mut gc: ::nova_vm::engine::GcScope<'gc, '_>,
        ) -> ::nova_vm::ecmascript::JsResult<'gc, ::nova_vm::ecmascript::Value<'gc>> {
            use ::nova_vm::engine::Bindable;
            let __this_root = ::nova_vm::engine::Scopable::scope(this, agent, gc.nogc());
            #input_roots
            #(#extractions)*
            #(#refreshes)*
            let this = __this_root.get(agent);
            #return_stmt
        }
    })
}

fn expand_native_class(
    mut item_impl: ItemImpl,
    custom_name: Option<String>,
) -> syn::Result<TokenStream2> {
    let self_ty = item_impl.self_ty.clone();
    let type_ident = match self_ty.as_ref() {
        Type::Path(tp) => tp
            .path
            .segments
            .last()
            .ok_or_else(|| syn::Error::new(Span::call_site(), "Expected a named struct type"))?
            .ident
            .clone(),
        _ => {
            return Err(syn::Error::new(
                Span::call_site(),
                "#[native_class] requires a named struct type",
            ));
        }
    };
    let class_name = custom_name.unwrap_or_else(|| type_ident.to_string());
    let webidl = js_flag(&item_impl.attrs, "webidl");
    item_impl.attrs.retain(|attr| !attr.path().is_ident("js"));

    let mut ctor_fn: Option<(Ident, u32, TokenStream2)> = None;
    let mut helper_fns: Vec<TokenStream2> = Vec::new();
    let mut proto_registrations: Vec<TokenStream2> = Vec::new();
    let mut static_registrations: Vec<TokenStream2> = Vec::new();
    let mut getters: std::collections::BTreeMap<String, (Option<Ident>, Option<Ident>)> =
        std::collections::BTreeMap::new();

    for item in &mut item_impl.items {
        let ImplItem::Fn(method) = item else {
            continue;
        };

        let is_ctor = has_attr(&method.attrs, "constructor");
        let is_getter = has_attr(&method.attrs, "getter");
        let is_setter = has_attr(&method.attrs, "setter");
        let js_symbol = extract_js_symbol(&method.attrs);
        let js_name = extract_js_name(&method.attrs)
            .or_else(|| dts::extract_js_attr_str(&method.attrs, "name"))
            .unwrap_or_else(|| method.sig.ident.to_string());
        let instance = js_flag(&method.attrs, "instance");
        let explicit_required = js_integer(&method.attrs, "required");
        let explicit_length = js_integer(&method.attrs, "length");
        let promise_return = js_flag(&method.attrs, "promise");
        let preconvert = dts::extract_js_attr_str(&method.attrs, "preconvert")
            .map(|name| syn::parse_str::<syn::Path>(&name))
            .transpose()?;

        strip_helper_attrs(&mut method.attrs);
        strip_param_js_attrs(&mut method.sig);

        let method_ident = method.sig.ident.clone();
        let (receiver, params, inferred_arity) = classify_params(method.sig.inputs.iter())?;
        let required =
            explicit_required.unwrap_or_else(|| if webidl { required_args(&params) } else { 0 });
        let arity = explicit_length.or(explicit_required).unwrap_or_else(|| {
            if webidl {
                required_args(&params)
            } else {
                inferred_arity
            }
        });
        let argument_check = require_arguments(required, &js_name);
        let (extractions, call_args, refreshes, input_roots) =
            build_arg_extractions(&params, webidl);

        if is_ctor {
            let (prepare_arguments, refresh_prepared_arguments) = preconvert.map(|helper| (
                quote! {
                    let mut __prepared_args = #helper(agent, args, &mut gc)
                        .map_err(|error| ::andromeda_native::JsError::throw(error, agent, gc.reborrow()).unbind())?;
                    let __prepared_roots: Vec<_> = __prepared_args.iter().map(|value| ::nova_vm::engine::Scopable::scope(*value, agent, gc.nogc())).collect();
                    let args = ::nova_vm::ecmascript::ArgumentsList::from_mut_slice(&mut __prepared_args);
                },
                quote! {
                    let mut __prepared_refreshed_args: Vec<_> = __prepared_roots.iter().map(|root| root.get(agent)).collect();
                    let args = ::nova_vm::ecmascript::ArgumentsList::from_mut_slice(&mut __prepared_refreshed_args);
                },
            )).unwrap_or_default();
            let ctor_wrapper = format_ident!("__nova_ctor_{}", type_ident);
            let is_result = returns_result(&method.sig.output);
            let construct_stmt = if is_result {
                quote! {
                    let __instance = match #self_ty::#method_ident(#(#call_args),*) {
                        Ok(inst) => inst,
                        Err(err) => return Err(::andromeda_native::JsError::throw(err, agent, gc)),
                    };
                }
            } else {
                quote! {
                    let __instance = #self_ty::#method_ident(#(#call_args),*);
                }
            };
            let wrapper = quote! {
                #[allow(non_snake_case, unused_mut, unused_variables)]
                fn #ctor_wrapper<'gc>(
                    agent: &mut ::nova_vm::ecmascript::Agent,
                    this: ::nova_vm::ecmascript::Value,
                    args: ::nova_vm::ecmascript::ArgumentsList,
                    new_target: Option<::nova_vm::ecmascript::Object>,
                    mut gc: ::nova_vm::engine::GcScope<'gc, '_>,
                ) -> ::nova_vm::ecmascript::JsResult<'gc, ::nova_vm::ecmascript::Value<'gc>> {
                    use ::nova_vm::engine::Bindable;
                    if new_target.is_none() {
                        return Err(agent.throw_exception(
                            ::nova_vm::ecmascript::ExceptionType::TypeError,
                            format!("Class constructor {} cannot be invoked without 'new'", #class_name),
                            gc.into_nogc(),
                        ));
                    }
                    use ::nova_vm::engine::Scopable;
                    let __new_target = new_target.unwrap().scope(agent, gc.nogc());
                    let __this_root = ::nova_vm::engine::Scopable::scope(this, agent, gc.nogc());
                    #argument_check
                    #prepare_arguments
                    #input_roots
                    #(#extractions)*
                    let __prototype = if #webidl {
                        use ::nova_vm::ecmascript::InternalMethods;
                        let __target = __new_target.get(agent);
                        let __key = ::nova_vm::ecmascript::PropertyKey::from_static_str(agent, "prototype", gc.nogc()).unbind();
                        let __value = __target.internal_get(agent, __key, __target.into(), gc.reborrow()).unbind()?;
                        ::nova_vm::ecmascript::Object::try_from(__value).ok()
                            .or_else(|| <#self_ty as ::andromeda_native::NativeClass>::prototype(agent, &gc))
                            .map(|prototype| ::nova_vm::engine::Scopable::scope(prototype, agent, gc.nogc()))
                    } else { None };
                    #(#refreshes)*
                    #refresh_prepared_arguments
                    let this = __this_root.get(agent);
                    #construct_stmt

                    let __obj = <#self_ty as ::andromeda_native::NativeClass>::into_embedder_object(
                        __instance,
                        agent,
                        &gc,
                    );
                    let __root = __obj.scope(agent, gc.nogc());
                    if let Some(__prototype) = __prototype {
                        use ::nova_vm::ecmascript::InternalSlots;
                        let __prototype = __prototype.get(agent);
                        __root.get(agent).internal_set_prototype(agent, Some(__prototype));
                    }
                    Ok(::nova_vm::ecmascript::Value::from(__root.get(agent)).bind(gc.into_nogc()))
                }
            };
            ctor_fn = Some((ctor_wrapper, arity, wrapper));
            continue;
        }

        let wrapper_ident = format_ident!("__nova_method_{}_{}", type_ident, method_ident);
        let call_block = build_method_call_block(
            &self_ty,
            &method_ident,
            receiver.as_ref(),
            &call_args,
            &method.sig.output,
            promise_return,
        );

        let brand_check = if webidl && receiver.is_some() {
            quote! {
                <#self_ty as ::andromeda_native::NativeClass>::borrow_from_this(agent, this, gc.reborrow()).map_err(|error| error.unbind())?;
            }
        } else {
            quote! {}
        };
        let body = quote! {
            #brand_check
            #argument_check
            #(#extractions)*
            #(#refreshes)*
            let this = __this_root.get(agent);
            #call_block
        };
        let body = if promise_return {
            quote! {
                let __result = (|| -> ::nova_vm::ecmascript::JsResult<'static, ::nova_vm::ecmascript::Value<'static>> { #body })();
                match __result {
                    Ok(value) => Ok(value.bind(gc.into_nogc())),
                    Err(error) => {
                        let capability = ::nova_vm::ecmascript::PromiseCapability::new(agent, gc.nogc()).unbind();
                        let promise = capability.promise();
                        capability.reject(agent, error.value().unbind(), gc.nogc());
                        Ok(::nova_vm::ecmascript::Value::Promise(promise).bind(gc.into_nogc()))
                    }
                }
            }
        } else {
            body
        };

        helper_fns.push(quote! {
            #[allow(non_snake_case, unused_mut, unused_variables)]
            fn #wrapper_ident<'gc>(
                agent: &mut ::nova_vm::ecmascript::Agent,
                this: ::nova_vm::ecmascript::Value,
                args: ::nova_vm::ecmascript::ArgumentsList,
                mut gc: ::nova_vm::engine::GcScope<'gc, '_>,
            ) -> ::nova_vm::ecmascript::JsResult<'gc, ::nova_vm::ecmascript::Value<'gc>> {
                use ::nova_vm::engine::Bindable;
                let __this_root = ::nova_vm::engine::Scopable::scope(this, agent, gc.nogc());
            #input_roots
                #body
            }
        });

        if is_getter {
            let entry = getters.entry(js_name).or_insert((None, None));
            entry.0 = Some(wrapper_ident);
        } else if is_setter {
            let entry = getters.entry(js_name).or_insert((None, None));
            entry.1 = Some(wrapper_ident);
        } else if let Some(sym_name) = js_symbol {
            let sym_variant = match sym_name.as_str() {
                "iterator" => quote! { ::nova_vm::heap::WellKnownSymbols::Iterator },
                "toStringTag" => quote! { ::nova_vm::heap::WellKnownSymbols::ToStringTag },
                other => {
                    return Err(syn::Error::new(
                        Span::call_site(),
                        format!("Unsupported well-known symbol '{other}'"),
                    ));
                }
            };
            proto_registrations.push(quote! {
                ::andromeda_native::define_symbol_method(
                    agent,
                    proto,
                    #sym_variant,
                    #js_name,
                    #wrapper_ident,
                    #arity,
                    gc,
                )?;
            });
        } else if receiver.is_some() || instance {
            proto_registrations.push(quote! {
                ::andromeda_native::define_method(
                    agent,
                    proto,
                    #js_name,
                    #wrapper_ident,
                    #arity,
                    gc,
                )?;
            });
        } else {
            static_registrations.push(quote! {
                ::andromeda_native::define_method(
                    agent,
                    ctor,
                    #js_name,
                    #wrapper_ident,
                    #arity,
                    gc,
                )?;
            });
        }
    }

    for (prop_name, (getter, setter)) in getters {
        let g = match getter {
            Some(ident) => quote! { Some(#ident as ::nova_vm::ecmascript::RegularFn) },
            None => quote! { None },
        };
        let s = match setter {
            Some(ident) => quote! { Some(#ident as ::nova_vm::ecmascript::RegularFn) },
            None => quote! { None },
        };
        proto_registrations.push(quote! {
            ::andromeda_native::define_accessor(agent, proto, #prop_name, #g, #s, gc)?;
        });
    }

    let (ctor_ident, ctor_arity, ctor_def) = match ctor_fn {
        Some((ident, arity, def)) => (ident, arity, def),
        None => {
            let fallback_ident = format_ident!("__nova_ctor_{}", type_ident);
            let def = quote! {
                #[allow(non_snake_case)]
                fn #fallback_ident<'gc>(
                    agent: &mut ::nova_vm::ecmascript::Agent,
                    _this: ::nova_vm::ecmascript::Value,
                    _args: ::nova_vm::ecmascript::ArgumentsList,
                    _new_target: Option<::nova_vm::ecmascript::Object>,
                    gc: ::nova_vm::engine::GcScope<'gc, '_>,
                ) -> ::nova_vm::ecmascript::JsResult<'gc, ::nova_vm::ecmascript::Value<'gc>> {
                    Err(agent.throw_exception(
                        ::nova_vm::ecmascript::ExceptionType::TypeError,
                        format!("Illegal constructor {}", #class_name),
                        gc.into_nogc(),
                    ))
                }
            };
            (fallback_ident, 0, def)
        }
    };

    Ok(quote! {
        #item_impl

        impl ::andromeda_native::NativeClass for #self_ty {
            const NAME: &'static str = #class_name;

            fn build_class(
                agent: &mut ::nova_vm::ecmascript::Agent,
                gc: &mut ::nova_vm::engine::GcScope<'_, '_>,
            ) -> ::andromeda_core::RuntimeResult<(
                ::nova_vm::ecmascript::Object<'static>,
                ::nova_vm::ecmascript::Object<'static>,
            )> {
                #ctor_def
                #(#helper_fns)*

                let (ctor, proto) = ::andromeda_native::create_class_objects(
                    agent,
                    #class_name,
                    #ctor_arity,
                    #ctor_ident,
                    gc,
                )?;
                #(#proto_registrations)*
                #(#static_registrations)*
                if #webidl {
                    ::andromeda_native::finish_webidl_class(agent, proto, #class_name, gc)?;
                }
                Ok((ctor, proto))
            }
        }
    })
}

fn build_method_call_block(
    self_ty: &Type,
    method_ident: &Ident,
    receiver: Option<&Receiver>,
    call_args: &[TokenStream2],
    output: &ReturnType,
    promise_return: bool,
) -> TokenStream2 {
    let return_conv = match output {
        ReturnType::Default => quote! {
            Ok(::nova_vm::ecmascript::Value::Undefined)
        },
        ReturnType::Type(_, _) if promise_return => quote! {
            ::andromeda_native::ToJsValue::to_js(__ret, agent, gc.reborrow()).unbind()
        },
        ReturnType::Type(_, _) => quote! {
            ::andromeda_native::ToJsValue::to_js(__ret, agent, gc)
        },
    };

    match receiver {
        Some(recv) if recv.reference.is_none() => quote! {
            let __this_owned = {
                let __this_ref = <#self_ty as ::andromeda_native::NativeClass>::borrow_from_this(
                    agent,
                    this,
                    gc.reborrow(),
                )
                .map_err(|e| e.unbind())?;
                ::core::clone::Clone::clone(__this_ref)
            };
            let __ret = __this_owned.#method_ident(#(#call_args),*);
            #return_conv
        },
        Some(recv) if recv.mutability.is_some() => quote! {
            let __ret = {
                let __this_ref = <#self_ty as ::andromeda_native::NativeClass>::borrow_mut_from_this(
                    agent,
                    this,
                    gc.reborrow(),
                )
                .map_err(|e| e.unbind())?;
                __this_ref.#method_ident(#(#call_args),*)
            };
            #return_conv
        },
        Some(_) => quote! {
            let __ret = {
                let __this_ref = <#self_ty as ::andromeda_native::NativeClass>::borrow_from_this(
                    agent,
                    this,
                    gc.reborrow(),
                )
                .map_err(|e| e.unbind())?;
                __this_ref.#method_ident(#(#call_args),*)
            };
            #return_conv
        },
        None => quote! {
            let __ret = #self_ty::#method_ident(#(#call_args),*);
            #return_conv
        },
    }
}

fn returns_result(output: &ReturnType) -> bool {
    let ReturnType::Type(_, ty) = output else {
        return false;
    };
    if let Type::Path(tp) = ty.as_ref()
        && let Some(seg) = tp.path.segments.last()
    {
        return seg.ident == "Result";
    }
    false
}

fn expand_native_module(specifier: LitStr, mut module: ItemMod) -> syn::Result<TokenStream2> {
    let dts_text = {
        let Some((_brace, ref items)) = module.content else {
            return Err(syn::Error::new(
                Span::call_site(),
                "#[native_module] must be used on an inline module block",
            ));
        };
        dts::generate_module_dts(&specifier.value(), &module.attrs, items)
    };
    module.attrs.retain(|attr| !attr.path().is_ident("js"));

    let Some((_brace, ref mut items)) = module.content else {
        unreachable!()
    };

    let dts_const: Item = syn::parse2(quote! {
        pub const DTS: &'static str = #dts_text;
    })?;
    items.push(dts_const);

    let mut fn_exports: Vec<(Ident, Ident, Ident)> = Vec::new();
    let mut class_exports: Vec<Box<Type>> = Vec::new();

    for item in items.iter() {
        match item {
            Item::Fn(func) if has_attr(&func.attrs, "native_fn") => {
                let ident = &func.sig.ident;
                let wrapper = format_ident!("__nova_{}", ident);
                let arity = format_ident!("__NOVA_ARITY_{}", ident.to_string().to_uppercase());
                let name = format_ident!("__NOVA_NAME_{}", ident.to_string().to_uppercase());
                fn_exports.push((name, arity, wrapper));
            }
            Item::Impl(item_impl) if has_attr(&item_impl.attrs, "native_class") => {
                class_exports.push(item_impl.self_ty.clone());
            }
            _ => {}
        }
    }

    let fn_calls = fn_exports.iter().map(|(name, arity, wrapper)| {
        quote! {
            builder.function(#name, #arity, #wrapper);
        }
    });
    let class_calls = class_exports.iter().map(|ty| {
        quote! {
            builder.class::<#ty>()?;
        }
    });

    let init_fn: Item = syn::parse2(quote! {
        pub fn init_native_module(
            agent: &mut ::nova_vm::ecmascript::Agent,
            gc: &mut ::nova_vm::engine::GcScope<'_, '_>,
        ) -> ::andromeda_core::RuntimeResult<Vec<(&'static str, ::nova_vm::ecmascript::Value<'static>)>> {
            let mut builder = ::andromeda_native::NativeModuleBuilder::new(agent, gc);
            #(#class_calls)*
            #(#fn_calls)*
            Ok(builder.build())
        }
    })?;

    let ext_fn: Item = syn::parse2(quote! {
        pub fn new_extension() -> ::andromeda_core::Extension {
            ::andromeda_core::Extension {
                id: #specifier,
                dependencies: &[],
                ops: Vec::new(),
                storage: None,
                files: Vec::new(),
                modules: const {
                    &[::andromeda_core::ExtensionModule::native(
                        #specifier,
                        init_native_module,
                    )]
                },
            }
        }
    })?;

    items.push(init_fn);
    items.push(ext_fn);

    Ok(quote! { #module })
}
