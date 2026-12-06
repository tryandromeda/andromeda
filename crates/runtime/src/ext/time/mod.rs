// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

pub mod interval;
pub mod timeout;

use std::time::Duration;

use nova_vm::{
    ecmascript::{Agent, ArgumentsList, Function, JsResult, PromiseCapability, Value},
    engine::{Bindable, GcScope, Global},
};
use tokio::time::{Instant, MissedTickBehavior, interval_at};

use andromeda_core::{Extension, ExtensionModule, ExtensionOp, HostData, MacroTask, OpsStorage};

use crate::RuntimeMacroTask;
use interval::{Interval, IntervalId, IntervalsStorage};
use timeout::{Timeout, TimeoutId, TimeoutsStorage};

#[derive(Default)]
pub struct TimeExt;

/// Call a timer callback per the HTML timer steps: ignore non-callables and report exceptions instead of panicking.
pub(crate) fn call_timer_callback(agent: &mut Agent, callback: Value, mut gc: GcScope) {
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
            .as_str(agent)
            .unwrap_or("<non-string error>")
            .to_string();
        eprintln!("Uncaught {message}");
    }
}

impl TimeExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        Extension {
            modules: const {
                &[ExtensionModule::new(
                    "andromeda:time",
                    include_str!("./api.ts"),
                )]
            },
            name: "time",
            ops: vec![
                ExtensionOp::new("internal_sleep", Self::internal_sleep, 1, false),
                ExtensionOp::new("setInterval", Self::set_interval, 2, true),
                ExtensionOp::new("clearInterval", Self::clear_interval, 1, true),
                ExtensionOp::new("setTimeout", Self::set_timeout, 2, true),
                ExtensionOp::new("clearTimeout", Self::clear_timeout, 1, true),
            ],
            storage: Some(Box::new(|storage: &mut OpsStorage| {
                storage.insert(IntervalsStorage::default());
                storage.insert(TimeoutsStorage::default());
            })),
            files: vec![],
        }
    }

    pub fn internal_sleep<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let time_ms = args[0].to_uint32(agent, gc.reborrow()).unwrap();
        let duration = Duration::from_millis(time_ms as u64);

        let promise_capability = PromiseCapability::new(agent, gc.nogc());
        let root_value = Global::new(agent, Value::from(promise_capability.promise()).unbind());
        let host_data = agent.get_host_data();
        let host_data: &HostData<RuntimeMacroTask> = host_data.downcast_ref().unwrap();
        let macro_task_tx = host_data.macro_task_tx();

        host_data.spawn_macro_task(async move {
            tokio::time::sleep(duration).await;
            macro_task_tx.send(MacroTask::ResolvePromise(root_value))
        });

        Ok(Value::Promise(promise_capability.promise()).unbind())
    }

    pub fn set_interval<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let callback = args[0];
        let time_ms = args[1].to_uint32(agent, gc.reborrow()).unwrap();
        // Tokio panics on a zero period, and browsers clamp short intervals anyway
        let period = Duration::from_millis((time_ms as u64).max(1));

        let root_callback = Global::new(agent, callback.unbind());
        let host_data = agent.get_host_data();
        let host_data: &HostData<RuntimeMacroTask> = host_data.downcast_ref().unwrap();
        let macro_task_tx = host_data.macro_task_tx();

        let interval_id = Interval::create(host_data, period, root_callback, |interval_id| {
            host_data.spawn_macro_task(async move {
                // `interval(period)` ticks immediately, so start one period from now
                let mut interval = interval_at(Instant::now() + period, period);
                // After a stall, carry on at the normal pace instead of bursting catch-up ticks
                interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
                loop {
                    interval.tick().await;
                    // Stop firing if the receiver is gone. Treat send failure as an implicit `clearInterval`.
                    if macro_task_tx
                        .send(MacroTask::User(RuntimeMacroTask::RunInterval(interval_id)))
                        .is_err()
                    {
                        break;
                    }
                }
            })
        });

        let interval_id_value =
            Value::from_f64(agent, interval_id.index() as f64, gc.nogc()).unbind();

        Ok(interval_id_value)
    }

    pub fn clear_interval<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let interval_id_value = args[0];
        let interval_id_u32 = interval_id_value.to_uint32(agent, gc.reborrow()).unwrap();
        let interval_id = IntervalId::from_index(interval_id_u32);

        let host_data = agent.get_host_data();
        let host_data: &HostData<RuntimeMacroTask> = host_data.downcast_ref().unwrap();

        // Clear synchronously so an already-queued tick can't run after `clearInterval` returns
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
        let host_data = agent.get_host_data();
        let host_data: &HostData<RuntimeMacroTask> = host_data.downcast_ref().unwrap();
        let macro_task_tx = host_data.macro_task_tx();

        let timeout_id = Timeout::create(host_data, duration, root_callback, |timeout_id| {
            host_data.spawn_macro_task(async move {
                tokio::time::sleep(duration).await;
                // Tolerate dropped receiver.
                let _ = macro_task_tx.send(MacroTask::User(RuntimeMacroTask::RunAndClearTimeout(
                    timeout_id,
                )));
            })
        });

        let timeout_id_value =
            Value::from_f64(agent, timeout_id.index() as f64, gc.nogc()).unbind();

        Ok(timeout_id_value)
    }

    pub fn clear_timeout<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let timeout_id_value = args[0];
        let timeout_id_u32 = timeout_id_value.to_uint32(agent, gc.reborrow()).unwrap();
        let timeout_id = TimeoutId::from_index(timeout_id_u32);

        let host_data = agent.get_host_data();
        let host_data: &HostData<RuntimeMacroTask> = host_data.downcast_ref().unwrap();

        // Clear synchronously, like `clearInterval`
        timeout_id.clear_and_abort(host_data);

        Ok(Value::Undefined)
    }
}
