// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::HashMap;
use std::time::Duration;

use andromeda_core::{Extension, ExtensionHostData, OpsStorage};
use andromeda_native::prelude::*;
use nova_vm::{
    ecmascript::{Agent, InternalMethods, Object, PromiseCapability, PropertyKey, Value},
    engine::{Bindable, GcScope, Global, Scopable},
};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CronError {
    #[error("Cron name cannot exceed 64 characters: current length {0}")]
    NameExceeded(usize),
    #[error(
        "Invalid cron name: only alphanumeric characters, whitespace, hyphens, and underscores are allowed"
    )]
    NameInvalid,
    #[error("Cron with this name already exists")]
    AlreadyExists,
    #[error("Too many crons")]
    TooManyCrons,
    #[error("Invalid cron schedule")]
    InvalidCron,
    #[error("Invalid backoff schedule")]
    InvalidBackoff,
    #[error("Acquire error: {0}")]
    AcquireError(#[from] tokio::sync::AcquireError),
    #[error("Other error: {0}")]
    Other(String),
}

/// Specification for a cron job containing schedule and retry configuration.
#[derive(Clone, Debug)]
pub struct CronSpec {
    pub name: String,
    pub cron_schedule: String,
    pub backoff_schedule: Option<Vec<u32>>,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct CronId(u32);

impl CronId {
    pub fn from_index(index: u32) -> Self {
        Self(index)
    }

    pub fn index(self) -> u32 {
        self.0
    }

    pub fn run(
        &self,
        agent: &mut nova_vm::ecmascript::GcAgent,
        host_data: &ExtensionHostData,
        realm_root: &nova_vm::ecmascript::RealmRoot,
    ) {
        agent.run_in_realm(realm_root, |agent, gc| {
            let callback = {
                let storage = host_data.storage.borrow();
                let Some(cron_job) = storage
                    .get::<CronsStorage>()
                    .and_then(|crons_storage| crons_storage.get_cron(self))
                else {
                    return;
                };
                cron_job.callback.get(agent, gc.nogc()).unbind()
            };
            andromeda_core::call_callback(agent, callback, gc);
        });
    }

    pub fn clear_and_abort(&self, host_data: &ExtensionHostData) {
        let mut storage = host_data.storage.borrow_mut();
        if let Some(crons_storage) = storage.get_mut::<CronsStorage>() {
            crons_storage.crons.remove(self);
        }
    }
}

pub struct CronJob {
    pub id: CronId,
    pub spec: CronSpec,
    pub callback: Global<Value<'static>>,
    pub next_deadline: Option<u64>,
    pub success: bool,
    pub retries: u32,
}

impl CronJob {
    pub fn clear_and_abort(&self, host_data: &ExtensionHostData) {
        let mut storage = host_data.storage.borrow_mut();
        let crons_storage: &mut CronsStorage = storage.get_mut().unwrap();
        crons_storage.crons.remove(&self.id);
    }
}

#[derive(Default)]
pub struct CronsStorage {
    pub crons: HashMap<CronId, CronJob>,
    pub next_id: u32,
}

impl CronsStorage {
    pub fn create_cron(&mut self, spec: CronSpec, callback: Global<Value<'static>>) -> CronId {
        let id = CronId(self.next_id);
        self.next_id += 1;

        let cron_job = CronJob {
            id,
            spec,
            callback,
            next_deadline: None,
            success: true,
            retries: 0,
        };

        self.crons.insert(id, cron_job);
        id
    }

    pub fn get_cron(&self, id: &CronId) -> Option<&CronJob> {
        self.crons.get(id)
    }

    pub fn get_cron_mut(&mut self, id: &CronId) -> Option<&mut CronJob> {
        self.crons.get_mut(id)
    }
}

fn read_prop(
    agent: &mut Agent,
    obj: Object<'static>,
    name: &'static str,
    gc: &mut GcScope<'_, '_>,
) -> Option<Value<'static>> {
    let key = PropertyKey::from_static_str(agent, name, gc.nogc()).unbind();
    let val = obj
        .internal_get(agent, key, Value::from(obj), gc.reborrow())
        .ok()?
        .unbind();
    if val.is_undefined() { None } else { Some(val) }
}

fn check_int_range(field: &str, value: f64, min: i64, max: i64) -> Result<i64, JsError> {
    if !value.is_finite() || value.fract() != 0.0 {
        return Err(JsError::type_error(format!(
            "Cron field \"{field}\" must be an integer, got {value}"
        )));
    }
    let iv = value as i64;
    if iv < min || iv > max {
        return Err(JsError::range_error(format!(
            "Cron field \"{field}\" value {iv} is out of range [{min}, {max}]"
        )));
    }
    Ok(iv)
}

fn expr_to_cron_field(
    agent: &mut Agent,
    field: &str,
    val: Option<Value<'static>>,
    min: i64,
    max: i64,
    gc: &mut GcScope<'_, '_>,
) -> Result<String, JsError> {
    let Some(val) = val else {
        return Ok("*".to_string());
    };
    if val.is_number() {
        let n = f64::from_js(agent, val, gc.reborrow()).map_err(|_| {
            JsError::type_error(format!("Invalid number for cron field \"{field}\""))
        })?;
        return Ok(check_int_range(field, n, min, max)?.to_string());
    }
    let Ok(obj) = Object::try_from(val) else {
        return Err(JsError::type_error(format!(
            "Cron field \"{field}\" must be a number or schedule object"
        )));
    };
    let scoped = obj.scope(agent, gc.nogc());
    let exact = read_prop(agent, scoped.get(agent).unbind(), "exact", gc);
    let start = read_prop(agent, scoped.get(agent).unbind(), "start", gc);
    let end = read_prop(agent, scoped.get(agent).unbind(), "end", gc);
    let every = read_prop(agent, scoped.get(agent).unbind(), "every", gc);

    if exact.is_some() && (start.is_some() || end.is_some() || every.is_some()) {
        return Err(JsError::type_error(format!(
            "Cron field \"{field}\" must use either exact or start/end/every"
        )));
    }

    if let Some(exact_val) = exact {
        if exact_val.is_number() {
            let n = f64::from_js(agent, exact_val, gc.reborrow())
                .map_err(|_| JsError::type_error("Invalid exact value"))?;
            return Ok(check_int_range(field, n, min, max)?.to_string());
        }
        if let Ok(arr) = Object::try_from(exact_val) {
            let scoped_arr = arr.scope(agent, gc.nogc());
            let len = read_prop(agent, scoped_arr.get(agent).unbind(), "length", gc)
                .and_then(|v| u32::from_js(agent, v, gc.reborrow()).ok())
                .unwrap_or(0);
            if len == 0 {
                return Err(JsError::type_error(format!(
                    "Cron field \"{field}\" exact list must not be empty"
                )));
            }
            let mut parts = Vec::with_capacity(len as usize);
            for i in 0..len {
                let key = PropertyKey::Integer(i.into());
                let elem = scoped_arr
                    .get(agent)
                    .internal_get(
                        agent,
                        key,
                        Value::from(scoped_arr.get(agent)),
                        gc.reborrow(),
                    )
                    .map_err(|_| JsError::type_error("Invalid exact element"))?
                    .unbind();
                let n = f64::from_js(agent, elem, gc.reborrow())
                    .map_err(|_| JsError::type_error("Exact element must be a number"))?;
                parts.push(check_int_range(field, n, min, max)?.to_string());
            }
            return Ok(parts.join(","));
        }
        return Err(JsError::type_error(format!(
            "Cron field \"{field}\" exact must be a number or number[]"
        )));
    }

    if start.is_none() && end.is_none() && every.is_none() {
        return Err(JsError::type_error(format!(
            "Cron field \"{field}\" requires at least one of start, end, or every"
        )));
    }

    if let (Some(ev_val), None, None) = (every, start, end) {
        let ev = f64::from_js(agent, ev_val, gc.reborrow())
            .map_err(|_| JsError::type_error("Invalid every value"))?;
        let iv = check_int_range(field, ev, 1, max)?;
        return Ok(format!("*/{iv}"));
    }

    if let (Some(st_val), Some(en_val)) = (start, end) {
        let st_n = f64::from_js(agent, st_val, gc.reborrow())
            .map_err(|_| JsError::type_error("Invalid start value"))?;
        let en_n = f64::from_js(agent, en_val, gc.reborrow())
            .map_err(|_| JsError::type_error("Invalid end value"))?;
        let st = check_int_range(field, st_n, min, max)?;
        let en = check_int_range(field, en_n, min, max)?;
        if st > en {
            return Err(JsError::range_error(format!(
                "Cron field \"{field}\" start ({st}) must be <= end ({en})"
            )));
        }
        if let Some(ev_val) = every {
            let ev_n = f64::from_js(agent, ev_val, gc.reborrow())
                .map_err(|_| JsError::type_error("Invalid every value"))?;
            let ev = check_int_range(field, ev_n, 1, max)?;
            return Ok(format!("{st}-{en}/{ev}"));
        }
        return Ok(format!("{st}-{en}"));
    }

    Err(JsError::type_error(format!(
        "Cron field \"{field}\" range form must be {{every}}, {{start, end}}, or {{start, end, every}}"
    )))
}

fn schedule_value_to_string(
    agent: &mut Agent,
    schedule: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<String, JsError> {
    if schedule.is_string() {
        return String::from_js(agent, schedule, gc.reborrow())
            .map_err(|_| JsError::type_error("Invalid cron schedule string"));
    }
    let Ok(obj) = Object::try_from(schedule) else {
        return Err(JsError::type_error(
            "cron schedule must be a string or CronSchedule object",
        ));
    };
    let scoped = obj.scope(agent, gc.nogc());
    let minute_val = read_prop(agent, scoped.get(agent).unbind(), "minute", gc);
    let minute = expr_to_cron_field(agent, "minute", minute_val, 0, 59, gc)?;
    let hour_val = read_prop(agent, scoped.get(agent).unbind(), "hour", gc);
    let hour = expr_to_cron_field(agent, "hour", hour_val, 0, 23, gc)?;
    let dom_val = read_prop(agent, scoped.get(agent).unbind(), "dayOfMonth", gc);
    let dom = expr_to_cron_field(agent, "dayOfMonth", dom_val, 1, 31, gc)?;
    let month_val = read_prop(agent, scoped.get(agent).unbind(), "month", gc);
    let month = expr_to_cron_field(agent, "month", month_val, 1, 12, gc)?;
    let dow_val = read_prop(agent, scoped.get(agent).unbind(), "dayOfWeek", gc);
    let dow = expr_to_cron_field(agent, "dayOfWeek", dow_val, 1, 7, gc)?;
    Ok(format!("{minute} {hour} {dom} {month} {dow}"))
}

#[native_module("andromeda:cron")]
#[js(
    ts_decl = "export type CronScheduleExpression = number | { exact: number | number[] } | { start?: number; end?: number; every?: number };\nexport interface CronSchedule {\n  minute?: CronScheduleExpression;\n  hour?: CronScheduleExpression;\n  dayOfMonth?: CronScheduleExpression;\n  month?: CronScheduleExpression;\n  dayOfWeek?: CronScheduleExpression;\n}"
)]
pub mod cron_module {
    use super::*;

    /// Create a cron job that periodically executes the provided handler on the given UTC schedule.
    #[native_fn]
    #[js(ts_return = "Promise<void>")]
    pub fn cron(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        name: String,
        #[js(ts_type = "string | CronSchedule")] schedule: Value<'static>,
        #[js(ts_type = "() => Promise<void> | void")] handler: Value<'static>,
    ) -> Result<Value<'static>, JsError> {
        if name.is_empty() {
            return Err(JsError::type_error("Cron name must not be empty"));
        }
        if name.len() > 64 {
            return Err(JsError::type_error(
                "Cron name must not exceed 64 characters",
            ));
        }
        if !name
            .chars()
            .all(|c| c.is_ascii_whitespace() || c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            return Err(JsError::type_error(
                "Cron name may only contain alphanumeric characters, whitespace, hyphens, and underscores",
            ));
        }
        if !handler.is_function() {
            return Err(JsError::type_error("Cron handler must be a function"));
        }

        let cron_string = schedule_value_to_string(agent, schedule, gc)?;
        if cron_string.parse::<saffron::Cron>().is_err() {
            return Err(JsError::type_error(format!(
                "Invalid cron schedule {cron_string:?}"
            )));
        }

        let callback = Global::new(agent, handler);
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let spec = CronSpec {
            name,
            cron_schedule: cron_string.clone(),
            backoff_schedule: None,
        };
        let cron_id = {
            let mut storage = host_data.storage.borrow_mut();
            let crons_storage: &mut CronsStorage = storage.get_mut().unwrap();
            crons_storage.create_cron(spec, callback)
        };
        let proxy = host_data.event_loop_proxy();

        host_data.spawn_macro_task(async move {
            let parsed = cron_string.parse::<saffron::Cron>().unwrap();
            loop {
                let now = chrono::Utc::now();
                if let Some(next_deadline) = parsed.next_after(now) {
                    let duration =
                        (next_deadline.timestamp_millis() - now.timestamp_millis()).max(0) as u64;
                    tokio::time::sleep(Duration::from_millis(duration)).await;
                    if proxy
                        .post(move |context| {
                            cron_id.run(context.agent, context.host_data, context.realm_root);
                        })
                        .is_err()
                    {
                        break;
                    }
                } else {
                    break;
                }
            }
        });

        let capability = PromiseCapability::new(agent, gc.nogc()).unbind();
        let promise = capability.promise();
        capability.resolve(agent, Value::Undefined, gc.reborrow());
        Ok(Value::Promise(promise))
    }
}

#[derive(Default)]
pub struct CronExt;

impl CronExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        let mut ext = cron_module::new_extension();
        ext.storage = Some(Box::new(|storage: &mut OpsStorage| {
            storage.insert(CronsStorage::default());
        }));
        ext
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn syncs_generated_dts() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/module.d.ts");
        std::fs::write(&path, cron_module::DTS).unwrap();
        assert!(cron_module::DTS.contains("export function cron("));
    }
}
