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
    engine::Global,
};

use super::call_timer_callback;
use crate::RuntimeMacroTask;

#[derive(Default)]
pub struct TimeoutsStorage {
    timeouts: HashMap<TimeoutId, Timeout>,
    count: Arc<AtomicU32>,
}

/// An Id representing a [Timeout].
#[derive(Debug, PartialEq, Hash, Eq, Clone, Copy)]
pub struct TimeoutId(u32);

impl TimeoutId {
    pub fn index(&self) -> u32 {
        self.0
    }

    pub fn from_index(index: u32) -> Self {
        Self(index)
    }

    /// Remove the timeout, returning it if it was still pending.
    fn take(self, host_data: &HostData<RuntimeMacroTask>) -> Option<Timeout> {
        let mut host_data_storage = host_data.storage.borrow_mut();
        let timeouts_storage: &mut TimeoutsStorage = host_data_storage.get_mut().unwrap();
        timeouts_storage.timeouts.remove(&self)
    }

    /// Remove and abort the timeout. Unknown ids are ignored, as `clearTimeout` requires.
    pub fn clear_and_abort(self, host_data: &HostData<RuntimeMacroTask>) {
        if let Some(timeout) = self.take(host_data) {
            host_data.abort_macro_task(timeout.task_id);
            host_data.clear_macro_task(timeout.task_id);
        }
    }

    /// Execute the Timeout callback.
    pub fn run_and_clear(
        self,
        agent: &mut GcAgent,
        host_data: &HostData<RuntimeMacroTask>,
        realm_root: &RealmRoot,
    ) {
        // Remove it before calling into JS so the storage borrow isn't held during the callback
        let Some(timeout) = self.take(host_data) else {
            // Cleared after its task was already queued
            return;
        };
        host_data.clear_macro_task(timeout.task_id);
        agent.run_in_realm(realm_root, |agent, gc| {
            let callback = timeout.callback.take(agent);
            call_timer_callback(agent, callback, gc);
        });
    }
}

#[derive(Debug, PartialEq)]
pub struct Timeout {
    pub(crate) period: Duration,
    pub(crate) callback: Global<Value<'static>>,
    pub(crate) task_id: TaskId,
}

impl Timeout {
    /// Create a new [Timeout] and return its [TimeoutId].
    pub fn create(
        host_data: &HostData<RuntimeMacroTask>,
        period: Duration,
        callback: Global<Value>,
        task_id: impl FnOnce(TimeoutId) -> TaskId,
    ) -> TimeoutId {
        let mut host_data_storage = host_data.storage.borrow_mut();
        let timeouts_storage: &mut TimeoutsStorage = host_data_storage.get_mut().unwrap();
        // Ids start at 1 so `clearTimeout(undefined)` (0) never clears a real timeout
        let id = timeouts_storage.count.fetch_add(1, Ordering::Relaxed) + 1;
        let timeout_id = TimeoutId(id);
        let task_id = task_id(timeout_id);
        let timeout = Self {
            period,
            callback,
            task_id,
        };

        timeouts_storage.timeouts.insert(timeout_id, timeout);

        timeout_id
    }
}
