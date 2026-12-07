use andromeda_ext_file::{BlobSnapshot, blob_snapshot, restore_blob};
use nova_vm::{
    ecmascript::{Agent, ArgumentsList, EmbedderObject, ExceptionType, JsResult, Value},
    engine::{Bindable, GcScope},
};

pub fn is_native_object<'gc>(
    _agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    _gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    Ok(Value::Boolean(
        EmbedderObject::try_from(args.get(0)).is_ok(),
    ))
}

pub fn snapshot<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Some(blob) = blob_snapshot(agent, args.get(0).unbind()) else {
        return Ok(Value::Undefined);
    };
    let packet = serde_json::json!({
        "type": if blob.name.is_some() { "File" } else { "Blob" },
        "bytes": blob.bytes, "mime": blob.content_type, "name": blob.name, "lastModified": blob.last_modified,
    });
    Ok(Value::from_string(
        agent,
        packet.to_string(),
        gc.into_nogc(),
    ))
}

pub fn restore<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let text = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
    let parsed = serde_json::from_str::<serde_json::Value>(&text.to_string_lossy(agent));
    let Some(packet) = parsed.ok() else {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Invalid Blob clone packet",
            gc.into_nogc(),
        ));
    };
    let data = (|| {
        let kind = packet.get("type")?.as_str()?;
        if kind != "Blob" && kind != "File" {
            return None;
        }
        let bytes = packet
            .get("bytes")?
            .as_array()?
            .iter()
            .map(|byte| byte.as_u64().and_then(|byte| u8::try_from(byte).ok()))
            .collect::<Option<Vec<u8>>>()?;
        let content_type = packet.get("mime")?.as_str()?.to_owned();
        let name = if kind == "File" {
            Some(packet.get("name")?.as_str()?.to_owned())
        } else {
            None
        };
        let last_modified = if kind == "File" {
            Some(packet.get("lastModified")?.as_f64()?)
        } else {
            None
        };
        Some(BlobSnapshot {
            bytes,
            content_type,
            name,
            last_modified,
        })
    })();
    let Some(data) = data else {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Invalid Blob clone packet",
            gc.into_nogc(),
        ));
    };
    Ok(restore_blob(agent, data, &gc).bind(gc.into_nogc()))
}
