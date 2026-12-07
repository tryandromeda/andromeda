// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

pub mod interval;
pub mod timeout;

use std::time::Duration;

use andromeda_core::{
    Extension, ExtensionHostData, ExtensionOp, ExtensionTask, OpsStorage,
};
use andromeda_native::prelude::*;
use nova_vm::{
    ecmascript::{Agent, ArgumentsList, JsResult, PromiseCapability, Value},
    engine::{Bindable, GcScope, Global},
};
use tokio::time::{Instant, MissedTickBehavior, interval_at};

use interval::{Interval, IntervalId, IntervalsStorage};
use timeout::{Timeout, TimeoutId, TimeoutsStorage};

pub(crate) use andromeda_core::call_callback as call_timer_callback;

#[native_module("andromeda:time")]
pub mod time_module {
    use super::*;

    /// Returns a Promise that resolves after the specified duration in milliseconds.
    #[native_fn]
    #[js(ts_return = "Promise<void>")]
    pub fn sleep(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        duration: u32,
    ) -> Value<'static> {
        let dur = Duration::from_millis(duration as u64);
        let capability = PromiseCapability::new(agent, gc.nogc());
        let promise = capability.promise().unbind();
        let root_value = Global::new(agent, Value::from(promise));
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let proxy = host_data.event_loop_proxy();

        host_data.spawn_macro_task(async move {
            tokio::time::sleep(dur).await;
            let _ = proxy.send(ExtensionTask::ResolvePromise(root_value));
        });

        Value::Promise(promise)
    }
}

#[derive(Default)]
pub struct TimeExt;

impl TimeExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        let mut ext = time_module::new_extension();
        ext.ops = vec![
            ExtensionOp::new("setInterval", Self::set_interval, 2, true),
            ExtensionOp::new("clearInterval", Self::clear_interval, 1, true),
            ExtensionOp::new("setTimeout", Self::set_timeout, 2, true),
            ExtensionOp::new("clearTimeout", Self::clear_timeout, 1, true),
        ];
        ext.storage = Some(Box::new(|storage: &mut OpsStorage| {
            storage.insert(IntervalsStorage::default());
            storage.insert(TimeoutsStorage::default());
        }));
        ext
    }

    pub fn set_interval<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let callback = args[0];
        let time_ms = args[1].to_uint32(agent, gc.reborrow()).unwrap();
        let period = Duration::from_millis((time_ms as u64).max(1));

        let root_callback = Global::new(agent, callback.unbind());
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let proxy = host_data.event_loop_proxy();

        let interval_id = Interval::create(host_data, period, root_callback, |interval_id| {
            host_data.spawn_macro_task(async move {
                let mut interval = interval_at(Instant::now() + period, period);
                interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
                loop {
                    interval.tick().await;
                    if proxy
                        .post(move |context| {
                            interval_id.run(context.agent, context.host_data, context.realm_root);
                        })
                        .is_err()
                    {
                        break;
                    }
                }
            })
        });

        Ok(Value::from_f64(agent, interval_id.index() as f64, gc.nogc()).unbind())
    }

    pub fn clear_interval<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let interval_id_u32 = args[0].to_uint32(agent, gc.reborrow()).unwrap();
        let interval_id = IntervalId::from_index(interval_id_u32);
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        interval_id.clear_and_abort(host_data);
        Ok(Value::Undefined)
    }

    pub fn set_timeout<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let callback = args[0];
        let time_ms = args[1].to_uint32(agent, gc.reborrow()).unwrap();
        let duration = Duration::from_millis(time_ms as u64);

        let root_callback = Global::new(agent, callback.unbind());
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let proxy = host_data.event_loop_proxy();

        let timeout_id = Timeout::create(host_data, duration, root_callback, |timeout_id| {
            host_data.spawn_macro_task(async move {
                tokio::time::sleep(duration).await;
                let _ = proxy.post(move |context| {
                    timeout_id.run_and_clear(context.agent, context.host_data, context.realm_root);
                });
            })
        });

        Ok(Value::from_f64(agent, timeout_id.index() as f64, gc.nogc()).unbind())
    }

    pub fn clear_timeout<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let timeout_id_u32 = args[0].to_uint32(agent, gc.reborrow()).unwrap();
        let timeout_id = TimeoutId::from_index(timeout_id_u32);
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        timeout_id.clear_and_abort(host_data);
        Ok(Value::Undefined)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn syncs_generated_dts() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/module.d.ts");
        std::fs::write(&path, time_module::DTS).unwrap();
        assert!(time_module::DTS.contains("export function sleep("));
    }
}
