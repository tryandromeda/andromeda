// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use nova_vm::{
    ecmascript::{Agent, Function, Value},
    engine::{Bindable, GcScope},
};

use crate::{ExtensionHostData, RuntimeError};

pub fn call_callback(agent: &mut Agent, callback: Value, mut gc: GcScope<'_, '_>) {
    let Ok(function) = Function::try_from(callback) else {
        return;
    };
    if let Err(error) = function
        .call(agent, Value::Undefined, &mut [], gc.reborrow())
        .unbind()
    {
        let message = error
            .value()
            .string_repr(agent, gc.reborrow())
            .to_string_lossy(agent)
            .into_owned();
        if let Some(host) = agent.get_host_data().downcast_ref::<ExtensionHostData>() {
            host.report_diagnostic(RuntimeError::runtime_error(message));
        }
    }
}
