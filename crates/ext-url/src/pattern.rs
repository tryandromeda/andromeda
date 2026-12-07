// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::borrow::Cow;

use andromeda_native::{JsError, define_value_property};
use nova_vm::{
    ecmascript::{Agent, Array, InternalMethods, Object, OrdinaryObject, PropertyKey, Value},
    engine::{Bindable, GcScope, Scopable},
};
use urlpattern::{RegexSyntax, UrlPattern, UrlPatternOptions, quirks, regexp::RegExp};

use crate::{is_js_truthy, to_usv_string};

#[derive(Debug, Clone)]
pub(crate) struct PatternRegex {
    source: String,
    regex: regress::Regex,
}

impl RegExp for PatternRegex {
    fn syntax() -> RegexSyntax {
        RegexSyntax::EcmaScript
    }

    fn parse(source: &str, flags: &str, _force_eval: bool) -> Result<Self, ()> {
        let options = regress::Flags {
            icase: flags.contains('i'),
            unicode_sets: true,
            unicode: true,
            ..Default::default()
        };
        let regex = regress::Regex::with_flags(source, options).map_err(|_| ())?;
        Ok(Self {
            source: source.to_owned(),
            regex,
        })
    }

    fn matches<'a>(&self, text: &'a str) -> Option<Vec<Option<&'a str>>> {
        let captures = self.regex.find(text)?;
        Some(
            captures
                .captures
                .into_iter()
                .map(|capture| capture.map(|range| &text[range]))
                .collect(),
        )
    }

    fn pattern_string(&self) -> &str {
        &self.source
    }
}

pub(crate) fn is_js_object(v: Value<'static>) -> bool {
    Object::try_from(v).is_ok()
}

pub(crate) fn extract_pattern_input(
    agent: &mut Agent,
    value: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<quirks::StringOrInit<'static>, JsError> {
    if value.is_undefined() || value.is_null() {
        return Ok(quirks::StringOrInit::Init(quirks::UrlPatternInit::default()));
    }
    if let Ok(obj) = Object::try_from(value) {
        let obj_scoped = obj.scope(agent, gc.nogc());
        let mut init = quirks::UrlPatternInit::default();

        macro_rules! read_field {
            ($name:literal, $field:ident) => {{
                let key = PropertyKey::from_static_str(agent, $name, gc.nogc()).unbind();
                let o = obj_scoped.get(agent);
                let v = o
                    .internal_get(agent, key, Value::from(o), gc.reborrow())
                    .unbind()
                    .map_err(|e| JsError::value(e.value().unbind()))?;
                if !v.is_undefined() {
                    let s = to_usv_string(agent, v, gc)?;
                    init.$field = Some(s);
                }
            }};
        }

        read_field!("baseURL", base_url);
        read_field!("hash", hash);
        read_field!("hostname", hostname);
        read_field!("password", password);
        read_field!("pathname", pathname);
        read_field!("port", port);
        read_field!("protocol", protocol);
        read_field!("search", search);
        read_field!("username", username);

        Ok(quirks::StringOrInit::Init(init))
    } else {
        let s = to_usv_string(agent, value, gc)?;
        Ok(quirks::StringOrInit::String(Cow::Owned(s)))
    }
}

pub(crate) fn extract_ignore_case(
    agent: &mut Agent,
    value: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<bool, JsError> {
    if value.is_undefined() || value.is_null() {
        return Ok(false);
    }
    let Ok(obj) = Object::try_from(value) else {
        return Err(JsError::type_error("Expected URLPatternOptions"));
    };
    let key = PropertyKey::from_static_str(agent, "ignoreCase", gc.nogc()).unbind();
    let v = obj
        .internal_get(agent, key, Value::from(obj), gc.reborrow())
        .unbind()
        .map_err(|e| JsError::value(e.value().unbind()))?;
    Ok(is_js_truthy(agent, v))
}

pub(crate) fn compile_pattern(
    input: quirks::StringOrInit<'static>,
    base_url: Option<&str>,
    ignore_case: bool,
) -> Result<UrlPattern<PatternRegex>, JsError> {
    let init = match input {
        quirks::StringOrInit::String(source) => {
            let base = base_url
                .map(url::Url::parse)
                .transpose()
                .map_err(|e| JsError::type_error(e.to_string()))?;
            urlpattern::UrlPatternInit::parse_constructor_string::<PatternRegex>(&source, base)
                .map_err(|e| JsError::type_error(e.to_string()))?
        }
        init => quirks::process_construct_pattern_input(init, base_url)
            .map_err(|e| JsError::type_error(e.to_string()))?,
    };
    let options = UrlPatternOptions {
        ignore_case,
        regex_syntax: RegexSyntax::EcmaScript,
    };
    let mut pattern = UrlPattern::<PatternRegex>::parse(init, options)
        .map_err(|e| JsError::type_error(e.to_string()))?;
    for component in [
        &mut pattern.protocol,
        &mut pattern.username,
        &mut pattern.password,
        &mut pattern.hostname,
        &mut pattern.port,
        &mut pattern.pathname,
        &mut pattern.search,
        &mut pattern.hash,
    ] {
        let regex = component
            .regexp
            .as_ref()
            .map_err(|e| JsError::type_error(e.to_string()))?
            .clone();
        component.matcher = urlpattern::matcher::Matcher {
            prefix: String::new(),
            suffix: String::new(),
            ignore_case: false,
            inner: urlpattern::matcher::InnerMatcher::RegExp { regexp: Ok(regex) },
        };
    }
    Ok(pattern)
}

fn define_str_prop(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &str,
    val: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<(), JsError> {
    let key = PropertyKey::from_str(agent, name, gc.nogc()).unbind();
    obj.internal_define_own_property(
        agent,
        key,
        nova_vm::ecmascript::PropertyDescriptor {
            value: Some(val),
            writable: Some(true),
            enumerable: Some(true),
            configurable: Some(true),
            ..Default::default()
        },
        gc.reborrow(),
    )
    .unbind()
    .map_err(|e| JsError::value(e.value().unbind()))?;
    Ok(())
}

fn string_or_init_to_js(
    agent: &mut Agent,
    input: &quirks::StringOrInit<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    match input {
        quirks::StringOrInit::String(s) => {
            Ok(Value::from_string(agent, s.as_ref().to_string(), gc.nogc()).unbind())
        }
        quirks::StringOrInit::Init(init) => {
            let obj = OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind();
            let obj_scoped = obj.scope(agent, gc.nogc());
            macro_rules! set_opt {
                ($name:literal, $field:ident) => {
                    if let Some(ref val) = init.$field {
                        let v = Value::from_string(agent, val.clone(), gc.nogc()).unbind();
                        let o = Object::from(obj_scoped.get(agent));
                        define_value_property(agent, o, $name, v, true, gc)
                            .map_err(|e| JsError::type_error(e.to_string()))?;
                    }
                };
            }
            set_opt!("baseURL", base_url);
            set_opt!("hash", hash);
            set_opt!("hostname", hostname);
            set_opt!("password", password);
            set_opt!("pathname", pathname);
            set_opt!("port", port);
            set_opt!("protocol", protocol);
            set_opt!("search", search);
            set_opt!("username", username);
            Ok(Value::from(obj_scoped.get(agent)))
        }
    }
}

pub(crate) fn exec_pattern_to_js(
    pattern: &UrlPattern<PatternRegex>,
    agent: &mut Agent,
    input: quirks::StringOrInit<'static>,
    base_url: Option<String>,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    let input_for_result = match &input {
        quirks::StringOrInit::String(s) => quirks::StringOrInit::String(s.clone()),
        quirks::StringOrInit::Init(i) => quirks::StringOrInit::Init(i.clone()),
    };

    let matched = match quirks::process_match_input(input, base_url.as_deref())
        .map_err(|e| JsError::type_error(e.to_string()))?
    {
        Some((match_input, _)) => pattern
            .exec(match_input)
            .map_err(|e| JsError::type_error(e.to_string()))?,
        None => None,
    };

    let Some(result) = matched else {
        return Ok(Value::Null);
    };

    let out = OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind();
    let out_scoped = out.scope(agent, gc.nogc());

    let js_input = string_or_init_to_js(agent, &input_for_result, gc)?;
    let inputs_arr = if let Some(base) = base_url {
        let js_input_scoped = js_input.scope(agent, gc.nogc());
        let base_val = Value::from_string(agent, base, gc.nogc()).unbind();
        let elems = [js_input_scoped.get(agent), base_val];
        Value::from(Array::from_slice(agent, &elems, gc.nogc()).unbind())
    } else {
        let elems = [js_input];
        Value::from(Array::from_slice(agent, &elems, gc.nogc()).unbind())
    };
    let inputs_arr = inputs_arr.scope(agent, gc.nogc());

    let components = [
        ("hash", &pattern.hash.group_name_list, result.hash),
        (
            "hostname",
            &pattern.hostname.group_name_list,
            result.hostname,
        ),
        (
            "password",
            &pattern.password.group_name_list,
            result.password,
        ),
        (
            "pathname",
            &pattern.pathname.group_name_list,
            result.pathname,
        ),
        ("port", &pattern.port.group_name_list, result.port),
        (
            "protocol",
            &pattern.protocol.group_name_list,
            result.protocol,
        ),
        ("search", &pattern.search.group_name_list, result.search),
        (
            "username",
            &pattern.username.group_name_list,
            result.username,
        ),
    ];

    for (comp_name, group_names, comp_result) in components {
        let comp_obj = OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind();
        let comp_scoped = comp_obj.scope(agent, gc.nogc());

        let groups_obj = OrdinaryObject::create_empty_object(agent, gc.nogc()).unbind();
        let groups_scoped = groups_obj.scope(agent, gc.nogc());

        for group_name in group_names {
            let gval = match comp_result.groups.get(group_name).and_then(|v| v.as_ref()) {
                Some(s) => Value::from_string(agent, s.clone(), gc.nogc()).unbind(),
                None => Value::Undefined,
            };
            define_str_prop(
                agent,
                Object::from(groups_scoped.get(agent)),
                group_name,
                gval,
                gc,
            )?;
        }

        define_value_property(
            agent,
            Object::from(comp_scoped.get(agent)),
            "groups",
            Value::from(groups_scoped.get(agent)),
            true,
            gc,
        )
        .map_err(|e| JsError::type_error(e.to_string()))?;

        let input_val = Value::from_string(agent, comp_result.input, gc.nogc()).unbind();
        define_value_property(
            agent,
            Object::from(comp_scoped.get(agent)),
            "input",
            input_val,
            true,
            gc,
        )
        .map_err(|error| JsError::error(error.to_string()))?;

        define_str_prop(
            agent,
            Object::from(out_scoped.get(agent)),
            comp_name,
            Value::from(comp_scoped.get(agent)),
            gc,
        )?;
        if comp_name == "hostname" {
            define_value_property(
                agent,
                Object::from(out_scoped.get(agent)),
                "inputs",
                inputs_arr.get(agent),
                true,
                gc,
            )
            .map_err(|error| JsError::error(error.to_string()))?;
        }
    }

    Ok(Value::from(out_scoped.get(agent)))
}
