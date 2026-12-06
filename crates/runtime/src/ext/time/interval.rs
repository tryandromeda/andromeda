// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicU32, Ordering},
    },
    time::Duration,
};

use andromeda_core::{HostData, TaskId};
use nova_vm::{
    ecmascript::{GcAgent, RealmRoot, Value},
    engine::Bindable,
    engine::Global,
};

use super::call_timer_callback;
use crate::RuntimeMacroTask;

#[derive(Default)]
pub struct IntervalsStorage {
    intervals: HashMap<IntervalId, Interval>,
    count: Arc<AtomicU32>,
}

/// An Id representing an [Interval].
#[derive(Debug, PartialEq, Hash, Eq, Clone, Copy)]
pub struct IntervalId(u32);

impl IntervalId {
    pub fn index(&self) -> u32 {
        self.0
    }

    pub fn from_index(index: u32) -> Self {
        Self(index)
    }

    /// Remove and abort the interval. Unknown ids are ignored, as `clearInterval` requires.
    pub fn clear_and_abort(self, host_data: &HostData<RuntimeMacroTask>) {
        let interval = {
            let mut host_data_storage = host_data.storage.borrow_mut();
            let intervals_storage: &mut IntervalsStorage = host_data_storage.get_mut().unwrap();
            intervals_storage.intervals.remove(&self)
        };
        if let Some(interval) = interval {
            host_data.abort_macro_task(interval.task_id);
            host_data.clear_macro_task(interval.task_id);
        }
    }

    /// Execute the Interval callback.
    pub fn run(
        self,
        agent: &mut GcAgent,
        host_data: &HostData<RuntimeMacroTask>,
        realm_root: &RealmRoot,
    ) {
        agent.run_in_realm(realm_root, |agent, gc| {
            // Release the storage borrow before calling into JS, which may need it
            let callback = {
                let host_data_storage = host_data.storage.borrow();
                let intervals_storage: &IntervalsStorage = host_data_storage.get().unwrap();
                // A tick that was already queued when the interval was cleared
                let Some(interval) = intervals_storage.intervals.get(&self) else {
                    return;
                };
                interval.callback.get(agent, gc.nogc()).unbind()
            };
            call_timer_callback(agent, callback, gc);
        });
    }
}

#[derive(Debug, PartialEq)]
pub struct Interval {
    pub(crate) period: Duration,
    pub(crate) callback: Global<Value<'static>>,
    pub(crate) task_id: TaskId,
}

impl Interval {
    /// Create a new [Interval] and return its [IntervalId].
    pub fn create(
        host_data: &HostData<RuntimeMacroTask>,
        period: Duration,
        callback: Global<Value>,
        task_id: impl FnOnce(IntervalId) -> TaskId,
    ) -> IntervalId {
        let mut host_data_storage = host_data.storage.borrow_mut();
        let intervals_storage: &mut IntervalsStorage = host_data_storage.get_mut().unwrap();
        // Ids start at 1 so `clearInterval(undefined)` (0) never clears a real interval
        let id = intervals_storage.count.fetch_add(1, Ordering::Relaxed) + 1;
        let interval_id = IntervalId(id);
        let task_id = task_id(interval_id);
        let interval = Self {
            period,
            callback,
            task_id,
        };

        intervals_storage.intervals.insert(interval_id, interval);

        interval_id
    }
}
