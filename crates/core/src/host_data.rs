// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::{
    cell::RefCell,
    collections::HashMap,
    future::Future,
    sync::{
        Arc,
        atomic::{AtomicU32, Ordering},
        mpsc::Sender,
    },
};

use anymap::AnyMap;
use nova_vm::{ecmascript::SourceTextModule, engine::Global};
use tokio::task::JoinHandle;

use crate::{MacroTask, RuntimeError, RuntimeResult, TaskId};

pub type OpsStorage = AnyMap;

pub type LocalOpsStorage = RefCell<OpsStorage>;

/// Data created and used by the Runtime.
pub struct HostData<UserMacroTask> {
    /// Storage used by the built-in functions.
    pub storage: LocalOpsStorage,
    pub(crate) extension_module_roots: RefCell<Vec<Global<SourceTextModule<'static>>>>,
    /// Send macro tasks to the event loop.
    pub macro_task_tx: Sender<MacroTask<UserMacroTask>>,
    /// Counter of active macro tasks.
    pub macro_task_count: Arc<AtomicU32>,
    /// Registry of async tasks.
    pub tasks: RefCell<HashMap<TaskId, JoinHandle<()>>>,
    /// Counter of accumulative created async tasks. Used for ID generation.
    pub task_count: Arc<AtomicU32>,
}

impl<UserMacroTask> HostData<UserMacroTask> {
    pub fn new(macro_task_tx: Sender<MacroTask<UserMacroTask>>) -> Self {
        Self {
            storage: RefCell::new(AnyMap::new()),
            extension_module_roots: RefCell::default(),
            macro_task_tx,
            macro_task_count: Arc::new(AtomicU32::new(0)),
            tasks: RefCell::default(),
            task_count: Arc::default(),
        }
    }

    /// Get an owned sender to the macro tasks event loop.
    pub fn macro_task_tx(&self) -> Sender<MacroTask<UserMacroTask>> {
        self.macro_task_tx.clone()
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
        let Some(task) = tasks.get(&task_id) else {
            eprintln!("abort_macro_task: task {} not found", task_id.index());
            return;
        };
        // Dropping the aborted future releases its count (see spawn_macro_task).
        task.abort();
    }

    /// Clear a MacroTask given its [TaskId].
    pub fn clear_macro_task(&self, task_id: TaskId) {
        if self.tasks.borrow_mut().remove(&task_id).is_none() {
            eprintln!("clear_macro_task: task {} not found", task_id.index());
        }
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
