// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::HashMap;

use andromeda_core::HostData;
use nova_vm::{
    ecmascript::{Agent, ArgumentsList, ExceptionType, JsResult, Value},
    engine::{Bindable, GcScope},
};
use serde::Deserialize;
use serde_json::{Value as JsonValue, json};
use urlpattern::{RegexSyntax, UrlPattern, UrlPatternOptions, quirks, regexp::RegExp};

use crate::RuntimeMacroTask;

#[derive(Debug, Clone)]
struct PatternRegex {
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

#[derive(Default)]
pub(super) struct PatternResources {
    next_id: u32,
    patterns: HashMap<u32, UrlPattern<PatternRegex>>,
}
fn resources(agent: &Agent) -> std::cell::RefMut<'_, PatternResources> {
    let host = agent
        .get_host_data()
        .downcast_ref::<HostData<RuntimeMacroTask>>()
        .unwrap();
    std::cell::RefMut::map(host.storage.borrow_mut(), |storage| {
        storage.get_mut::<PatternResources>().unwrap()
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatternInput {
    input: quirks::StringOrInit<'static>,
    #[serde(rename = "baseURL")]
    base_url: Option<String>,
    #[serde(default)]
    ignore_case: bool,
}

pub(super) fn parse<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let text = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
    let text = text.to_string_lossy(agent).into_owned();
    let result = (|| -> Result<_, String> {
        let input: PatternInput = serde_json::from_str(&text).map_err(|error| error.to_string())?;
        let init = match input.input {
            quirks::StringOrInit::String(source) => {
                let base = input
                    .base_url
                    .as_deref()
                    .map(url::Url::parse)
                    .transpose()
                    .map_err(|error| error.to_string())?;
                urlpattern::UrlPatternInit::parse_constructor_string::<PatternRegex>(&source, base)
                    .map_err(|error| error.to_string())?
            }
            init => quirks::process_construct_pattern_input(init, input.base_url.as_deref())
                .map_err(|error| error.to_string())?,
        };
        let options = UrlPatternOptions {
            ignore_case: input.ignore_case,
            regex_syntax: RegexSyntax::EcmaScript,
        };
        let mut pattern =
            UrlPattern::<PatternRegex>::parse(init, options).map_err(|error| error.to_string())?;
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
                .map_err(|error| error.to_string())?
                .clone();
            component.matcher = urlpattern::matcher::Matcher {
                prefix: String::new(),
                suffix: String::new(),
                ignore_case: false,
                inner: urlpattern::matcher::InnerMatcher::RegExp { regexp: Ok(regex) },
            };
        }
        let mut metadata = serde_json::Map::new();
        metadata.insert("hasRegexpGroups".into(), json!(pattern.has_regexp_groups()));
        for (name, component) in [
            ("protocol", &pattern.protocol),
            ("username", &pattern.username),
            ("password", &pattern.password),
            ("hostname", &pattern.hostname),
            ("port", &pattern.port),
            ("pathname", &pattern.pathname),
            ("search", &pattern.search),
            ("hash", &pattern.hash),
        ] {
            metadata.insert(name.into(), json!({ "patternString": component.pattern_string, "groupNameList": component.group_name_list }));
        }
        let mut resources = resources(agent);
        resources.next_id += 1;
        let id = resources.next_id;
        resources.patterns.insert(id, pattern);
        metadata.insert("id".into(), json!(id));
        Ok(JsonValue::Object(metadata).to_string())
    })();
    match result {
        Ok(result) => Ok(Value::from_string(agent, result, gc.into_nogc())),
        Err(error) => Err(agent.throw_exception(ExceptionType::TypeError, error, gc.into_nogc())),
    }
}

pub(super) fn execute<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let id = args.get(0).to_uint32(agent, gc.reborrow()).unbind()?;
    let text = args.get(1).to_string(agent, gc.reborrow()).unbind()?;
    let text = text.to_string_lossy(agent).into_owned();
    let test = args.get(2) == Value::Boolean(true);
    let result = (|| -> Result<_, String> {
        let input: PatternInput = serde_json::from_str(&text).map_err(|error| error.to_string())?;
        let mut resources = resources(agent);
        let pattern = resources
            .patterns
            .get_mut(&id)
            .ok_or("Unknown URLPattern")?;
        let input = quirks::process_match_input(input.input, input.base_url.as_deref())
            .map_err(|error| error.to_string())?;
        let Some((input, _)) = input else {
            return Ok(if test { "false" } else { "null" }.to_owned());
        };
        if test {
            return pattern
                .test(input)
                .map(|result| result.to_string())
                .map_err(|error| error.to_string());
        }
        let Some(result) = pattern.exec(input).map_err(|error| error.to_string())? else {
            return Ok("null".to_owned());
        };
        let mut value = serde_json::Map::new();
        for (name, component) in [
            ("protocol", result.protocol),
            ("username", result.username),
            ("password", result.password),
            ("hostname", result.hostname),
            ("port", result.port),
            ("pathname", result.pathname),
            ("search", result.search),
            ("hash", result.hash),
        ] {
            value.insert(
                name.into(),
                json!({ "input": component.input, "groups": component.groups }),
            );
        }
        Ok(JsonValue::Object(value).to_string())
    })();
    match result {
        Ok(result) => Ok(Value::from_string(agent, result, gc.into_nogc())),
        Err(error) => Err(agent.throw_exception(ExceptionType::TypeError, error, gc.into_nogc())),
    }
}

pub(super) fn release<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let id = args.get(0).to_uint32(agent, gc)?;
    resources(agent).patterns.remove(&id);
    Ok(Value::Undefined)
}
pub(super) fn form_parse<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let input = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
    let input = input.to_string_lossy(agent);
    let pairs: Vec<_> = url::form_urlencoded::parse(input.as_bytes())
        .into_owned()
        .collect();
    let output = serde_json::to_string(&pairs).expect("String pairs serialize to JSON");
    Ok(Value::from_string(agent, output, gc.into_nogc()))
}

pub(super) fn form_serialize<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let input = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
    let input = input.to_string_lossy(agent);
    let pairs: Vec<(String, String)> = match serde_json::from_str(&input) {
        Ok(pairs) => pairs,
        Err(error) => {
            return Err(agent.throw_exception(
                ExceptionType::TypeError,
                error.to_string(),
                gc.into_nogc(),
            ));
        }
    };
    let output = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(pairs)
        .finish();
    Ok(Value::from_string(agent, output, gc.into_nogc()))
}
