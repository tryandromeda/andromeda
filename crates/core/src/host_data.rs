// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    future::Future,
    ops::Deref,
    sync::{
        Arc,
        atomic::{AtomicU32, Ordering},
        mpsc::Sender,
    },
};

use anymap::AnyMap;
use nova_vm::{ecmascript::SourceTextModule, engine::Global};
use tokio::task::JoinHandle;

use crate::{EventLoopProxy, MacroTask, RuntimeError, RuntimeResult, TaskId};

pub type OpsStorage = AnyMap;

pub type LocalOpsStorage = RefCell<OpsStorage>;

pub struct HostData<UserMacroTask> {
    pub macro_task_tx: Sender<MacroTask<UserMacroTask>>,
    pub(crate) extension_data: ExtensionHostData,
}

impl<UserMacroTask: Send + 'static> HostData<UserMacroTask> {
    pub fn new(macro_task_tx: Sender<MacroTask<UserMacroTask>>) -> Self {
        Self {
            extension_data: ExtensionHostData::new(EventLoopProxy::new(macro_task_tx.clone())),
            macro_task_tx,
        }
    }
}

impl<UserMacroTask> HostData<UserMacroTask> {
    pub fn macro_task_tx(&self) -> Sender<MacroTask<UserMacroTask>> {
        self.macro_task_tx.clone()
    }
}

impl<UserMacroTask> Deref for HostData<UserMacroTask> {
    type Target = ExtensionHostData;

    fn deref(&self) -> &Self::Target {
        &self.extension_data
    }
}

/// Realm-thread state and scheduling shared by all extensions.
pub struct ExtensionHostData {
    pub storage: LocalOpsStorage,
    pub(crate) extension_module_roots: RefCell<Vec<Global<SourceTextModule<'static>>>>,
    event_loop_proxy: EventLoopProxy,
    wait_for_tasks: Cell<bool>,
    diagnostics: RefCell<Vec<RuntimeError>>,
    /// Counter of active macro tasks.
    pub macro_task_count: Arc<AtomicU32>,
    /// Registry of async tasks.
    pub tasks: RefCell<HashMap<TaskId, JoinHandle<()>>>,
    /// Counter of accumulative created async tasks. Used for ID generation.
    pub task_count: Arc<AtomicU32>,
}

impl ExtensionHostData {
    fn new(event_loop_proxy: EventLoopProxy) -> Self {
        Self {
            storage: RefCell::new(AnyMap::new()),
            extension_module_roots: RefCell::default(),
            event_loop_proxy,
            wait_for_tasks: Cell::new(true),
            diagnostics: RefCell::default(),
            macro_task_count: Arc::new(AtomicU32::new(0)),
            tasks: RefCell::default(),
            task_count: Arc::default(),
        }
    }

    pub fn event_loop_proxy(&self) -> EventLoopProxy {
        self.event_loop_proxy.clone()
    }

    /// Record a non-fatal diagnostic for the host to report.
    pub fn report_diagnostic(&self, error: RuntimeError) {
        self.diagnostics.borrow_mut().push(error);
    }

    pub fn take_diagnostics(&self) -> Vec<RuntimeError> {
        self.diagnostics.take()
    }

    /// Let the loop exit without waiting for outstanding background tasks.
    pub fn stop_waiting_for_tasks(&self) {
        self.wait_for_tasks.set(false);
    }

    pub(crate) fn has_pending_tasks(&self) -> bool {
        self.wait_for_tasks.get() && self.macro_task_count.load(Ordering::Acquire) > 0
    }

    /// Spawn an async task in the Tokio Runtime that self-registers and unregisters automatically.
    /// Its given [TaskId] is returned.
    pub fn spawn_macro_task<F>(&self, future: F) -> TaskId
    where
        F: Future + Send + 'static,
        F::Output: Send + 'static,
    {
        let macro_task_count = self.macro_task_count.clone();
        macro_task_count.fetch_add(1, Ordering::Release);
        // The count drops exactly once, when the future is dropped (done or aborted).
        // Don't also decrement in `abort_macro_task`: the counter would wrap.
        let guard = MacroTaskGuard(macro_task_count);

        let task_handle = tokio::spawn(async move {
            let _guard = guard;
            future.await;
        });

        let task_id = TaskId::from_index(self.task_count.fetch_add(1, Ordering::Relaxed));
        self.tasks.borrow_mut().insert(task_id, task_handle);

        task_id
    }

    /// Abort a MacroTask execution given its [TaskId].
    pub fn abort_macro_task(&self, task_id: TaskId) {
        let tasks = self.tasks.borrow();
        if let Some(task) = tasks.get(&task_id) {
            task.abort();
        }
    }

    /// Clear a MacroTask given its [TaskId].
    pub fn clear_macro_task(&self, task_id: TaskId) {
        self.tasks.borrow_mut().remove(&task_id);
    }

    /// Abort a MacroTask execution given its [TaskId] with proper error handling.
    pub fn abort_macro_task_safe(&self, task_id: TaskId) -> RuntimeResult<()> {
        let tasks = self.tasks.borrow();
        let task = tasks
            .get(&task_id)
            .ok_or_else(|| RuntimeError::task_error(task_id.index(), "Task not found"))?;
        // Dropping the aborted future releases its count (see spawn_macro_task).
        task.abort();
        Ok(())
    }

    /// Clear a MacroTask given its [TaskId] with proper error handling.
    pub fn clear_macro_task_safe(&self, task_id: TaskId) -> RuntimeResult<()> {
        self.tasks
            .borrow_mut()
            .remove(&task_id)
            .ok_or_else(|| RuntimeError::task_error(task_id.index(), "Task not found"))?;
        Ok(())
    }
}

/// Releases one pending-macro-task count when dropped.
struct MacroTaskGuard(Arc<AtomicU32>);

impl Drop for MacroTaskGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Release);
    }
}
