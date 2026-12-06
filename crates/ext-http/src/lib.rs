// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use andromeda_core::{Extension, ExtensionModule, ExtensionOp};
use nova_vm::{
    ecmascript::{Agent, ArgumentsList, ExceptionType, JsResult, Value, uint8_array_from_slice},
    engine::GcScope,
};

#[derive(Default)]
pub struct ServeExt;

impl ServeExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        Extension {
            modules: const {
                &[
                    ExtensionModule::new("andromeda:http", include_str!("./mod.ts")),
                    ExtensionModule::new(
                        "andromeda-internal:websocket",
                        include_str!("./websocket.ts"),
                    ),
                ]
            },
            id: "andromeda:http",
            dependencies: &["andromeda:fetch", "andromeda:sockets"],
            ops: vec![ExtensionOp::new(
                "internal_websocket_random",
                Self::random,
                1,
                false,
            )],
            storage: None,
            files: vec![include_str!("./globals.ts")],
        }
    }

    fn random<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let count = match args.get(0) {
            Value::Integer(size) if size.into_i64() == 4 => 4,
            Value::Integer(size) if size.into_i64() == 16 => 16,
            _ => {
                return Err(agent.throw_exception_with_static_message(
                    ExceptionType::TypeError,
                    "Invalid WebSocket random byte count",
                    gc.into_nogc(),
                ));
            }
        };
        let mut bytes = [0; 16];
        let bytes = &mut bytes[..count];
        if let Err(error) = getrandom::fill(bytes) {
            return Err(agent.throw_exception(
                ExceptionType::Error,
                error.to_string(),
                gc.into_nogc(),
            ));
        }
        uint8_array_from_slice(agent, bytes, gc.into_nogc()).map(Value::from)
    }
}
