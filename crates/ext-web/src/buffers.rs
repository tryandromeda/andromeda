// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use nova_vm::{
    ecmascript::{Agent, ArgumentsList, ArrayBuffer, ExceptionType, JsResult, Value},
    engine::{Bindable, GcScope},
};

pub(super) fn transfer_buffer<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let gc = gc.into_nogc();
    let Value::ArrayBuffer(buffer) = args.get(0).bind(gc) else {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Expected an ArrayBuffer",
            gc,
        ));
    };
    if buffer.is_detached(agent) {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Cannot transfer a detached ArrayBuffer",
            gc,
        ));
    }
    let bytes = buffer.as_slice(agent).to_vec();
    let transferred = ArrayBuffer::new(agent, bytes.len(), gc)?;
    transferred.as_mut_slice(agent).copy_from_slice(&bytes);
    buffer.detach(agent, None, gc)?;
    Ok(Value::from(transferred))
}

pub(super) fn is_detached<'gc>(
    agent: &mut Agent,
    _this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let gc = gc.into_nogc();
    let Value::ArrayBuffer(buffer) = args.get(0).bind(gc) else {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::TypeError,
            "Expected an ArrayBuffer",
            gc,
        ));
    };
    Ok(Value::Boolean(buffer.is_detached(agent)))
}
