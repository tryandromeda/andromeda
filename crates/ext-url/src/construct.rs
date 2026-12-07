use super::*;

pub(super) struct PreparedUrl {
    pub(super) input: String,
    pub(super) base: Option<String>,
}

pub(super) struct PreparedSearchParams(pub(super) Vec<(String, String)>);

pub(super) struct PreparedPattern {
    pub(super) input: quirks::StringOrInit<'static>,
    pub(super) base: Option<String>,
    pub(super) ignore_case: bool,
}

fn capsule<T: Send + 'static>(agent: &mut Agent, value: T, gc: &GcScope<'_, '_>) -> Value<'static> {
    Value::from(EmbedderObject::new(agent, value, None, gc.nogc()).unbind())
}

pub(super) fn take_prepared<T: Send + 'static>(agent: &mut Agent, value: Value<'static>) -> T {
    EmbedderObject::try_from(value)
        .unwrap()
        .take_data::<T>(agent)
        .unwrap()
}

pub(super) fn prepare_url_arguments(
    agent: &mut Agent,
    mut args: ArgumentsList,
    gc: &mut GcScope<'_, '_>,
) -> Result<Vec<Value<'static>>, JsError> {
    args.with_scoped(
        agent,
        |agent, args, mut gc| {
            let value = args.get(agent, 0, gc.nogc()).unbind();
            let input = to_usv_string(agent, value, &mut gc)?;
            let value = args.get(agent, 1, gc.nogc()).unbind();
            let base = if value.is_undefined() {
                None
            } else {
                Some(to_usv_string(agent, value, &mut gc)?)
            };
            Ok(vec![capsule(agent, PreparedUrl { input, base }, &gc)])
        },
        gc.reborrow(),
    )
}

pub(super) fn prepare_search_params_arguments(
    agent: &mut Agent,
    mut args: ArgumentsList,
    gc: &mut GcScope<'_, '_>,
) -> Result<Vec<Value<'static>>, JsError> {
    args.with_scoped(
        agent,
        |agent, args, mut gc| {
            let value = args.get(agent, 0, gc.nogc()).unbind();
            let list = convert_search_params_init(agent, &mut gc, Some(value))?;
            Ok(vec![capsule(agent, PreparedSearchParams(list), &gc)])
        },
        gc.reborrow(),
    )
}

pub(super) fn prepare_pattern_arguments(
    agent: &mut Agent,
    mut args: ArgumentsList,
    gc: &mut GcScope<'_, '_>,
) -> Result<Vec<Value<'static>>, JsError> {
    let has_third = args.len() > 2;
    args.with_scoped(
        agent,
        |agent, args, mut gc| {
            let value = args.get(agent, 0, gc.nogc()).unbind();
            let input = extract_pattern_input(agent, value, &mut gc)?;
            let second = args.get(agent, 1, gc.nogc()).unbind();
            let (base, ignore_case) = if !has_third
                && (second.is_undefined() || second.is_null() || is_js_object(second))
            {
                (None, extract_ignore_case(agent, second, &mut gc)?)
            } else {
                let base = to_usv_string(agent, second, &mut gc)?;
                let options = args.get(agent, 2, gc.nogc()).unbind();
                (Some(base), extract_ignore_case(agent, options, &mut gc)?)
            };
            Ok(vec![capsule(
                agent,
                PreparedPattern {
                    input,
                    base,
                    ignore_case,
                },
                &gc,
            )])
        },
        gc.reborrow(),
    )
}
