// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::HashMap;
use std::time::Duration;

use andromeda_core::{Extension, ExtensionHostData, OpsStorage};
use andromeda_native::define_value_property;
use andromeda_native::prelude::*;
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, Function, InternalMethods, Number, Object, OrdinaryObject,
        PromiseCapability, PropertyKey, Value, call_function,
    },
    engine::{Bindable, GcScope, Global, Scopable},
};

#[cfg(feature = "canvas")]
pub mod canvas_bridge;
pub mod events;
pub mod keymap;
pub mod state;

use events::{EventDetail, SerializedWindowEvent};
use state::{CreateWindowOptions as StateWindowOptions, PendingCreation, WindowingState};

struct WindowEntry {
    listeners: HashMap<String, Vec<Global<Function<'static>>>>,
}

#[derive(Default)]
struct WindowRegistry {
    entries: HashMap<u32, WindowEntry>,
    presented_this_tick: bool,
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
    if val.is_undefined() || val.is_null() {
        None
    } else {
        Some(val)
    }
}

fn parse_window_options(
    agent: &mut Agent,
    options: Option<Object<'static>>,
    gc: &mut GcScope<'_, '_>,
) -> StateWindowOptions {
    let mut opts = StateWindowOptions {
        title: "Andromeda".to_string(),
        width: 800,
        height: 600,
        resizable: true,
        visible: true,
    };
    let Some(obj) = options else {
        return opts;
    };
    let scoped = obj.scope(agent, gc.nogc());
    if let Some(v) = read_prop(agent, scoped.get(agent).unbind(), "title", gc)
        && let Ok(s) = String::from_js(agent, v, gc.reborrow())
    {
        opts.title = s;
    }
    if let Some(v) = read_prop(agent, scoped.get(agent).unbind(), "width", gc)
        && let Ok(n) = u32::from_js(agent, v, gc.reborrow())
    {
        opts.width = n;
    }
    if let Some(v) = read_prop(agent, scoped.get(agent).unbind(), "height", gc)
        && let Ok(n) = u32::from_js(agent, v, gc.reborrow())
    {
        opts.height = n;
    }
    if let Some(v) = read_prop(agent, scoped.get(agent).unbind(), "resizable", gc) {
        opts.resizable = bool::from_js(agent, v, gc.reborrow()).unwrap_or(true);
    }
    if let Some(v) = read_prop(agent, scoped.get(agent).unbind(), "visible", gc) {
        opts.visible = bool::from_js(agent, v, gc.reborrow()).unwrap_or(true);
    }
    opts
}

fn event_detail_to_js(
    agent: &mut Agent,
    detail: &EventDetail,
    gc: &mut GcScope<'_, '_>,
) -> Value<'static> {
    let obj: Object<'static> = OrdinaryObject::create_empty_object(agent, gc.nogc())
        .unbind()
        .into();
    let scoped = obj.scope(agent, gc.nogc());

    match detail {
        EventDetail::Empty {} => {}
        EventDetail::Resize {
            width,
            height,
            scale_factor,
        } => {
            let w = Value::from(Number::from_i64(agent, *width as i64, gc.nogc())).unbind();
            let h = Value::from(Number::from_i64(agent, *height as i64, gc.nogc())).unbind();
            let sf = Value::from_f64(agent, *scale_factor, gc.nogc()).unbind();
            let _ = define_value_property(agent, scoped.get(agent).unbind(), "width", w, true, gc);
            let _ = define_value_property(agent, scoped.get(agent).unbind(), "height", h, true, gc);
            let _ = define_value_property(
                agent,
                scoped.get(agent).unbind(),
                "scaleFactor",
                sf,
                true,
                gc,
            );
        }
        EventDetail::Key {
            key,
            code,
            key_code,
            which,
            location,
            alt_key,
            ctrl_key,
            meta_key,
            shift_key,
            repeat,
            is_composing,
        } => {
            let key_v = Value::from_string(agent, key.clone(), gc.nogc()).unbind();
            let code_v = Value::from_string(agent, code.clone(), gc.nogc()).unbind();
            let kc_v = Value::from(Number::from_i64(agent, *key_code as i64, gc.nogc())).unbind();
            let wh_v = Value::from(Number::from_i64(agent, *which as i64, gc.nogc())).unbind();
            let loc_v = Value::from(Number::from_i64(agent, *location as i64, gc.nogc())).unbind();
            let t = scoped.get(agent).unbind();
            let _ = define_value_property(agent, t, "key", key_v, true, gc);
            let _ = define_value_property(agent, t, "code", code_v, true, gc);
            let _ = define_value_property(agent, t, "keyCode", kc_v, true, gc);
            let _ = define_value_property(agent, t, "which", wh_v, true, gc);
            let _ = define_value_property(agent, t, "location", loc_v, true, gc);
            let _ = define_value_property(agent, t, "altKey", Value::Boolean(*alt_key), true, gc);
            let _ = define_value_property(agent, t, "ctrlKey", Value::Boolean(*ctrl_key), true, gc);
            let _ = define_value_property(agent, t, "metaKey", Value::Boolean(*meta_key), true, gc);
            let _ =
                define_value_property(agent, t, "shiftKey", Value::Boolean(*shift_key), true, gc);
            let _ = define_value_property(agent, t, "repeat", Value::Boolean(*repeat), true, gc);
            let _ = define_value_property(
                agent,
                t,
                "isComposing",
                Value::Boolean(*is_composing),
                true,
                gc,
            );
        }
        EventDetail::Mouse {
            x,
            y,
            button,
            buttons,
            alt_key,
            ctrl_key,
            meta_key,
            shift_key,
        } => {
            let xv = Value::from_f64(agent, *x, gc.nogc()).unbind();
            let yv = Value::from_f64(agent, *y, gc.nogc()).unbind();
            let bv = Value::from(Number::from_i64(agent, *button as i64, gc.nogc())).unbind();
            let bsv = Value::from(Number::from_i64(agent, *buttons as i64, gc.nogc())).unbind();
            let t = scoped.get(agent).unbind();
            let _ = define_value_property(agent, t, "x", xv, true, gc);
            let _ = define_value_property(agent, t, "y", yv, true, gc);
            let _ = define_value_property(agent, t, "button", bv, true, gc);
            let _ = define_value_property(agent, t, "buttons", bsv, true, gc);
            let _ = define_value_property(agent, t, "altKey", Value::Boolean(*alt_key), true, gc);
            let _ = define_value_property(agent, t, "ctrlKey", Value::Boolean(*ctrl_key), true, gc);
            let _ = define_value_property(agent, t, "metaKey", Value::Boolean(*meta_key), true, gc);
            let _ =
                define_value_property(agent, t, "shiftKey", Value::Boolean(*shift_key), true, gc);
        }
    }

    Value::from(scoped.get(agent)).unbind()
}

fn dispatch_window_event(
    agent: &mut Agent,
    rid: u32,
    event_type: &str,
    event_val: Value<'static>,
    gc: &mut GcScope<'_, '_>,
) {
    let listeners: Vec<Function<'static>> = {
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let storage = host_data.storage.borrow();
        let Some(reg) = storage.get::<WindowRegistry>() else {
            return;
        };
        let Some(entry) = reg.entries.get(&rid) else {
            return;
        };
        let Some(list) = entry.listeners.get(event_type) else {
            return;
        };
        list.iter()
            .map(|g| g.get(agent, gc.nogc()).unbind())
            .collect()
    };

    for func in listeners {
        let mut arg_vals = [event_val];
        let args = ArgumentsList::from_mut_slice(&mut arg_vals);
        let _ = call_function(agent, func, Value::Undefined, Some(args), gc.reborrow());
    }
}

fn close_all_windows(agent: &mut Agent) {
    let host_data = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap();
    let mut storage = host_data.storage.borrow_mut();
    let rids: Vec<u32> = storage
        .get::<WindowRegistry>()
        .map(|r| r.entries.keys().copied().collect())
        .unwrap_or_default();
    if let Some(reg) = storage.get_mut::<WindowRegistry>() {
        reg.entries.clear();
    }
    if let Some(state) = storage.get_mut::<WindowingState>() {
        for rid in rids {
            state.app.remove(rid);
        }
    }
}

fn schedule_mainloop_tick(
    agent: &mut Agent,
    promise_root: Global<Value<'static>>,
    callback_root: Option<Global<Function<'static>>>,
    presented: bool,
) {
    let host_data = agent
        .get_host_data()
        .downcast_ref::<ExtensionHostData>()
        .unwrap();
    let proxy = host_data.event_loop_proxy();
    host_data.spawn_macro_task(async move {
        if presented {
            tokio::task::yield_now().await;
        } else {
            tokio::time::sleep(Duration::from_millis(8)).await;
        }
        let _ = proxy.post(move |ctx| {
            ctx.agent.run_in_realm(ctx.realm_root, |agent, mut gc| {
                run_mainloop_step(agent, promise_root, callback_root, &mut gc);
            });
        });
    });
}

fn run_mainloop_step(
    agent: &mut Agent,
    promise_root: Global<Value<'static>>,
    callback_root: Option<Global<Function<'static>>>,
    gc: &mut GcScope<'_, '_>,
) {
    let (has_open, events): (bool, Vec<SerializedWindowEvent>) = {
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let mut storage = host_data.storage.borrow_mut();
        let has_open = if let Some(reg) = storage.get_mut::<WindowRegistry>() {
            reg.presented_this_tick = false;
            !reg.entries.is_empty()
        } else {
            false
        };
        let events = if has_open {
            if let Some(state) = storage.get_mut::<WindowingState>() {
                state.pump(Duration::ZERO);
                state.app.pending_events.drain(..).collect()
            } else {
                Vec::new()
            }
        } else {
            Vec::new()
        };
        (has_open, events)
    };

    if !has_open {
        close_all_windows(agent);
        if let Some(cb) = callback_root {
            let _ = cb.take(agent);
        }
        let Value::Promise(promise) = promise_root.take(agent) else {
            return;
        };
        PromiseCapability::from_promise(promise, false).resolve(
            agent,
            Value::Undefined,
            gc.reborrow(),
        );
        return;
    }

    for ev in events {
        let detail_val = event_detail_to_js(agent, &ev.detail, gc);
        let ev_obj: Object<'static> = OrdinaryObject::create_empty_object(agent, gc.nogc())
            .unbind()
            .into();
        let scoped_ev = ev_obj.scope(agent, gc.nogc());
        let type_val = Value::from_static_str(agent, ev.kind, gc.nogc()).unbind();
        let _ = define_value_property(
            agent,
            scoped_ev.get(agent).unbind(),
            "type",
            type_val,
            true,
            gc,
        );
        let _ = define_value_property(
            agent,
            scoped_ev.get(agent).unbind(),
            "detail",
            detail_val,
            true,
            gc,
        );
        dispatch_window_event(
            agent,
            ev.rid,
            ev.kind,
            Value::from(scoped_ev.get(agent)).unbind(),
            gc,
        );
        if ev.kind == "close" {
            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap();
            let mut storage = host_data.storage.borrow_mut();
            if let Some(reg) = storage.get_mut::<WindowRegistry>() {
                reg.entries.remove(&ev.rid);
            }
            if let Some(state) = storage.get_mut::<WindowingState>() {
                state.app.remove(ev.rid);
            }
        }
    }

    if let Some(ref cb_global) = callback_root {
        let cb = cb_global.get(agent, gc.nogc()).unbind();
        if let Err(err) = call_function(agent, cb, Value::Undefined, None, gc.reborrow()) {
            let err_val = err.value().unbind();
            close_all_windows(agent);
            if let Some(cb_root) = callback_root {
                let _ = cb_root.take(agent);
            }
            let Value::Promise(promise) = promise_root.take(agent) else {
                return;
            };
            PromiseCapability::from_promise(promise, false).reject(agent, err_val, gc.nogc());
            return;
        }
    }

    let presented = {
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let storage = host_data.storage.borrow();
        storage
            .get::<WindowRegistry>()
            .is_some_and(|r| r.presented_this_tick)
    };
    schedule_mainloop_tick(agent, promise_root, callback_root, presented);
}

#[native_module("andromeda:window")]
#[js(
    ts_decl = "export type WindowEventListener<D = unknown> = (event: WindowEvent<D>) => void;\nexport interface WindowEvent<D = unknown> {\n  type: string;\n  detail: D;\n  target?: Window;\n}"
)]
pub mod window_module {
    use super::*;

    /// Options for creating a native OS window.
    #[native_interface]
    pub struct CreateWindowOptions {
        /// OS window title. Defaults to "Andromeda".
        pub title: Option<String>,
        /// Inner width in logical pixels. Defaults to 800.
        pub width: Option<u32>,
        /// Inner height in logical pixels. Defaults to 600.
        pub height: Option<u32>,
        /// Whether the user can resize the window. Defaults to true.
        pub resizable: Option<bool>,
        /// Whether the window is visible on creation. Defaults to true.
        pub visible: Option<bool>,
    }

    /// Window inner size and display scale factor.
    #[native_interface]
    pub struct WindowSize {
        /// Inner width in physical pixels.
        pub width: u32,
        /// Inner height in physical pixels.
        pub height: u32,
        /// Display HiDPI scale factor.
        #[js(name = "scaleFactor")]
        pub scale_factor: f64,
    }

    /// Native window and display handle payload compatible with WebGPU surface creation.
    #[native_interface]
    pub struct RawWindowHandleData {
        /// Native windowing system for this handle.
        #[js(ts_type = "\"cocoa\" | \"win32\" | \"x11\" | \"wayland\"")]
        pub system: String,
        /// Pointer-sized window handle encoded as a decimal string.
        #[js(name = "windowHandle")]
        pub window_handle: String,
        /// Pointer-sized display handle encoded as a decimal string.
        #[js(name = "displayHandle")]
        pub display_handle: String,
        /// Current inner width in physical pixels.
        pub width: u32,
        /// Current inner height in physical pixels.
        pub height: u32,
    }

    /// A native OS window driven by winit and wgpu.
    #[derive(Clone)]
    pub struct Window {
        rid: u32,
        title: String,
        width: u32,
        height: u32,
        closed: bool,
    }

    #[native_class]
    impl Window {
        /// Create and open a new native OS window.
        #[constructor]
        pub fn new(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "CreateWindowOptions")] options: Option<Object<'static>>,
        ) -> Result<Self, JsError> {
            let opts = parse_window_options(agent, options, gc);
            let title = opts.title.clone();
            let req_w = opts.width;
            let req_h = opts.height;

            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap();

            let rid = {
                let mut storage = host_data.storage.borrow_mut();
                let state: &mut WindowingState = storage.get_mut().unwrap();
                state
                    .ensure_event_loop()
                    .map_err(|e| JsError::error(format!("window.createWindow {e}")))?;
                let rid = state.app.reserve_rid();
                state
                    .app
                    .pending_creations
                    .push(PendingCreation { rid, options: opts });
                rid
            };

            let deadline = std::time::Instant::now() + Duration::from_millis(1500);
            let (actual_w, actual_h) = loop {
                let mut storage = host_data.storage.borrow_mut();
                let state: &mut WindowingState = storage.get_mut().unwrap();
                state.pump(Duration::from_millis(10));
                if let Some(win) = state.app.windows.get(&rid) {
                    let size = win.window.inner_size();
                    break (size.width, size.height);
                }
                if std::time::Instant::now() >= deadline {
                    return Err(JsError::error("window.createWindow timed out"));
                }
            };
            let _ = (req_w, req_h);

            {
                let mut storage = host_data.storage.borrow_mut();
                let reg = storage.get_mut::<WindowRegistry>().unwrap();
                reg.entries.insert(
                    rid,
                    WindowEntry {
                        listeners: HashMap::new(),
                    },
                );
            }

            Ok(Self {
                rid,
                title,
                width: actual_w,
                height: actual_h,
                closed: false,
            })
        }

        /// Internal resource ID for this window.
        #[getter]
        pub fn rid(&self) -> u32 {
            self.rid
        }

        /// Current window title.
        #[getter]
        pub fn title(&self) -> String {
            self.title.clone()
        }

        /// Current inner width in pixels.
        #[getter]
        pub fn width(&self) -> u32 {
            self.width
        }

        /// Current inner height in pixels.
        #[getter]
        pub fn height(&self) -> u32 {
            self.height
        }

        /// Whether this window has been closed.
        #[getter]
        pub fn closed(&self) -> bool {
            self.closed
        }

        /// Close this native window and release its OS resources.
        pub fn close(self, agent: &mut Agent) {
            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap();
            let mut storage = host_data.storage.borrow_mut();
            if let Some(reg) = storage.get_mut::<WindowRegistry>() {
                reg.entries.remove(&self.rid);
            }
            if let Some(state) = storage.get_mut::<WindowingState>() {
                state.app.remove(self.rid);
            }
        }

        /// Register an event listener for the given window event type.
        #[js(name = "addEventListener")]
        pub fn add_event_listener(
            self,
            agent: &mut Agent,
            event_type: String,
            #[js(ts_type = "WindowEventListener")] listener: Value<'static>,
        ) {
            let Ok(func) = Function::try_from(listener) else {
                return;
            };
            let global = Global::new(agent, func.unbind());
            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap();
            let mut storage = host_data.storage.borrow_mut();
            if let Some(reg) = storage.get_mut::<WindowRegistry>()
                && let Some(entry) = reg.entries.get_mut(&self.rid)
            {
                entry.listeners.entry(event_type).or_default().push(global);
            }
        }

        /// Remove a previously registered window event listener.
        #[js(name = "removeEventListener")]
        pub fn remove_event_listener(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            event_type: String,
            #[js(ts_type = "WindowEventListener")] listener: Value<'static>,
        ) {
            let Ok(target_fn) = Function::try_from(listener) else {
                return;
            };
            let target_fn = target_fn.unbind();
            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap();
            let mut storage = host_data.storage.borrow_mut();
            if let Some(reg) = storage.get_mut::<WindowRegistry>()
                && let Some(entry) = reg.entries.get_mut(&self.rid)
                && let Some(list) = entry.listeners.get_mut(&event_type)
            {
                list.retain(|g| g.get(agent, gc.nogc()).unbind() != target_fn);
            }
        }

        /// Dispatch a plain event object to registered listeners on this window.
        #[js(name = "dispatchEvent")]
        pub fn dispatch_event(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "WindowEvent")] event: Object<'static>,
        ) -> bool {
            let event_type = read_prop(agent, event, "type", gc)
                .and_then(|v| String::from_js(agent, v, gc.reborrow()).ok())
                .unwrap_or_default();
            dispatch_window_event(agent, self.rid, &event_type, Value::from(event), gc);
            true
        }

        /// Return the native window and display handles along with current size.
        #[js(name = "rawHandle", ts_return = "RawWindowHandleData")]
        pub fn raw_handle(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<Value<'static>, JsError> {
            let (system, wh, dh, width, height) = {
                let host_data = agent
                    .get_host_data()
                    .downcast_ref::<ExtensionHostData>()
                    .unwrap();
                let storage = host_data.storage.borrow();
                let state: &WindowingState = storage.get().unwrap();
                match state.app.get(self.rid) {
                    Some(d) if !d.closed => {
                        extract_raw_handle(&d.window).map_err(JsError::error)?
                    }
                    _ => return Err(JsError::error("window.rawHandle window has been closed")),
                }
            };
            let obj: Object<'static> = OrdinaryObject::create_empty_object(agent, gc.nogc())
                .unbind()
                .into();
            let scoped = obj.scope(agent, gc.nogc());
            let sys_v = Value::from_static_str(agent, system, gc.nogc()).unbind();
            let wh_v = Value::from_string(agent, wh.to_string(), gc.nogc()).unbind();
            let dh_v = Value::from_string(agent, dh.to_string(), gc.nogc()).unbind();
            let w_v = Value::from(Number::from_i64(agent, width as i64, gc.nogc())).unbind();
            let h_v = Value::from(Number::from_i64(agent, height as i64, gc.nogc())).unbind();
            let t = scoped.get(agent).unbind();
            let _ = define_value_property(agent, t, "system", sys_v, true, gc);
            let _ = define_value_property(agent, t, "windowHandle", wh_v, true, gc);
            let _ = define_value_property(agent, t, "displayHandle", dh_v, true, gc);
            let _ = define_value_property(agent, t, "width", w_v, true, gc);
            let _ = define_value_property(agent, t, "height", h_v, true, gc);
            Ok(Value::from(scoped.get(agent)).unbind())
        }

        /// Update the OS window title.
        #[js(name = "setTitle")]
        pub fn set_title(self, agent: &mut Agent, title: String) -> Result<(), JsError> {
            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap();
            let mut storage = host_data.storage.borrow_mut();
            let state: &mut WindowingState = storage.get_mut().unwrap();
            match state.app.get_mut(self.rid) {
                Some(d) if !d.closed => {
                    d.window.set_title(&title);
                    Ok(())
                }
                _ => Err(JsError::error("window.setTitle window has been closed")),
            }
        }

        /// Query the window inner size and display scale factor.
        #[js(name = "getSize", ts_return = "WindowSize")]
        pub fn get_size(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
        ) -> Result<Value<'static>, JsError> {
            let (width, height, scale) = {
                let host_data = agent
                    .get_host_data()
                    .downcast_ref::<ExtensionHostData>()
                    .unwrap();
                let storage = host_data.storage.borrow();
                let state: &WindowingState = storage.get().unwrap();
                match state.app.get(self.rid) {
                    Some(d) if !d.closed => {
                        let s = d.window.inner_size();
                        (s.width, s.height, d.window.scale_factor())
                    }
                    _ => return Err(JsError::error("window.getSize window has been closed")),
                }
            };
            let obj: Object<'static> = OrdinaryObject::create_empty_object(agent, gc.nogc())
                .unbind()
                .into();
            let scoped = obj.scope(agent, gc.nogc());
            let w_v = Value::from(Number::from_i64(agent, width as i64, gc.nogc())).unbind();
            let h_v = Value::from(Number::from_i64(agent, height as i64, gc.nogc())).unbind();
            let sf_v = Value::from_f64(agent, scale, gc.nogc()).unbind();
            let t = scoped.get(agent).unbind();
            let _ = define_value_property(agent, t, "width", w_v, true, gc);
            let _ = define_value_property(agent, t, "height", h_v, true, gc);
            let _ = define_value_property(agent, t, "scaleFactor", sf_v, true, gc);
            Ok(Value::from(scoped.get(agent)).unbind())
        }

        /// Request a new logical inner size for the window.
        #[js(name = "setSize")]
        pub fn set_size(self, agent: &mut Agent, width: u32, height: u32) -> Result<(), JsError> {
            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap();
            let mut storage = host_data.storage.borrow_mut();
            let state: &mut WindowingState = storage.get_mut().unwrap();
            match state.app.get_mut(self.rid) {
                Some(d) if !d.closed => {
                    let _ = d
                        .window
                        .request_inner_size(winit::dpi::LogicalSize::new(width, height));
                    Ok(())
                }
                _ => Err(JsError::error("window.setSize window has been closed")),
            }
        }

        /// Show or hide the window.
        #[js(name = "setVisible")]
        pub fn set_visible(self, agent: &mut Agent, visible: bool) -> Result<(), JsError> {
            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap();
            let mut storage = host_data.storage.borrow_mut();
            let state: &mut WindowingState = storage.get_mut().unwrap();
            match state.app.get_mut(self.rid) {
                Some(d) if !d.closed => {
                    d.window.set_visible(visible);
                    Ok(())
                }
                _ => Err(JsError::error("window.setVisible window has been closed")),
            }
        }

        /// Clear the window swapchain to an RGBA color and present a frame.
        pub fn present(
            self,
            agent: &mut Agent,
            r: f32,
            g: f32,
            b: f32,
            a: Option<f32>,
        ) -> Result<(), JsError> {
            let host_data = agent
                .get_host_data()
                .downcast_ref::<ExtensionHostData>()
                .unwrap();
            let mut storage = host_data.storage.borrow_mut();
            let res = {
                let state: &mut WindowingState = storage.get_mut().unwrap();
                state
                    .ensure_gpu()
                    .map_err(|e| JsError::error(format!("window.present {e}")))?;
                present_color_on_window(state, self.rid, r, g, b, a.unwrap_or(1.0))
                    .map_err(|e| JsError::error(format!("window.present {e}")))
            };
            if res.is_ok()
                && let Some(reg) = storage.get_mut::<WindowRegistry>()
            {
                reg.presented_this_tick = true;
            }
            res
        }

        /// Present the latest frame of an OffscreenCanvas into this window.
        #[js(name = "presentCanvas")]
        pub fn present_canvas(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "OffscreenCanvas")] canvas: Object<'static>,
        ) -> Result<(), JsError> {
            #[cfg(feature = "canvas")]
            {
                let rid_val = read_prop(agent, canvas, "rid", gc).ok_or_else(|| {
                    JsError::type_error("presentCanvas expected an object with a numeric rid")
                })?;
                let canvas_rid = u32::from_js(agent, rid_val, gc.reborrow())
                    .map_err(|_| JsError::type_error("presentCanvas invalid canvas rid"))?;
                let host_data = agent
                    .get_host_data()
                    .downcast_ref::<ExtensionHostData>()
                    .unwrap();
                canvas_bridge::present_canvas_on_window(host_data, self.rid, canvas_rid)
                    .map_err(|e| JsError::error(format!("window.presentCanvas {e}")))?;
                if let Some(reg) = host_data.storage.borrow_mut().get_mut::<WindowRegistry>() {
                    reg.presented_this_tick = true;
                }
                Ok(())
            }
            #[cfg(not(feature = "canvas"))]
            {
                let _ = (agent, gc, canvas);
                Err(JsError::error(
                    "presentCanvas requires both window and canvas features",
                ))
            }
        }

        /// Drive the winit event loop until all open windows are closed.
        #[js(ts_return = "Promise<void>")]
        pub fn mainloop(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            #[js(ts_type = "() => void | Promise<void>")] callback: Option<Value<'static>>,
        ) -> Value<'static> {
            run_mainloop(agent, gc, callback)
        }
    }

    /// Shorthand for creating a new Window.
    #[native_fn(name = "createWindow")]
    pub fn create_window(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        #[js(ts_type = "CreateWindowOptions")] options: Option<Object<'static>>,
    ) -> Result<JsClassInstance<Window>, JsError> {
        Window::new(agent, gc, options).map(JsClassInstance)
    }

    /// Drive the winit event loop until all open windows are closed.
    #[native_fn]
    #[js(ts_return = "Promise<void>")]
    pub fn mainloop(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        #[js(ts_type = "() => void | Promise<void>")] callback: Option<Value<'static>>,
    ) -> Value<'static> {
        run_mainloop(agent, gc, callback)
    }
}

fn run_mainloop(
    agent: &mut Agent,
    gc: &mut GcScope<'_, '_>,
    callback: Option<Value<'static>>,
) -> Value<'static> {
    let capability = PromiseCapability::new(agent, gc.nogc());
    let promise = capability.promise().unbind();
    let promise_root = Global::new(agent, Value::from(promise));
    let callback_root = callback
        .and_then(|v| Function::try_from(v).ok())
        .map(|f| Global::new(agent, f.unbind()));
    let presented = {
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let storage = host_data.storage.borrow();
        storage
            .get::<WindowRegistry>()
            .is_some_and(|r| r.presented_this_tick)
    };
    schedule_mainloop_tick(agent, promise_root, callback_root, presented);
    Value::Promise(promise)
}

fn extract_raw_handle(
    window: &winit::window::Window,
) -> Result<(&'static str, u64, u64, u32, u32), String> {
    use raw_window_handle::{HasDisplayHandle, HasWindowHandle, RawDisplayHandle, RawWindowHandle};

    let wh = window
        .window_handle()
        .map_err(|e| format!("window_handle unavailable {e}"))?;
    let dh = window
        .display_handle()
        .map_err(|e| format!("display_handle unavailable {e}"))?;
    let size = window.inner_size();

    let (system, window_value) = match wh.as_raw() {
        RawWindowHandle::AppKit(h) => ("cocoa", h.ns_view.as_ptr() as u64),
        RawWindowHandle::Win32(h) => ("win32", h.hwnd.get() as u64),
        #[allow(clippy::useless_conversion)]
        RawWindowHandle::Xlib(h) => ("x11", u64::from(h.window)),
        #[allow(clippy::useless_conversion)]
        RawWindowHandle::Xcb(h) => ("x11", u64::from(h.window.get())),
        RawWindowHandle::Wayland(h) => ("wayland", h.surface.as_ptr() as u64),
        other => return Err(format!("unsupported window handle variant {other:?}")),
    };

    let display_value: u64 = match dh.as_raw() {
        RawDisplayHandle::AppKit(_) => 0,
        RawDisplayHandle::Xlib(h) => h.display.map_or(0, |p| p.as_ptr() as u64),
        RawDisplayHandle::Xcb(h) => h.connection.map_or(0, |p| p.as_ptr() as u64),
        RawDisplayHandle::Wayland(h) => h.display.as_ptr() as u64,
        _ => 0,
    };

    Ok((system, window_value, display_value, size.width, size.height))
}

/// The windowing extension backed by a pure-Rust synthetic module.
#[derive(Default)]
pub struct WindowExt;

impl WindowExt {
    pub fn new_extension() -> Extension {
        let mut ext = window_module::new_extension();
        ext.storage = Some(Box::new(|storage: &mut OpsStorage| {
            storage.insert(WindowingState::default());
            storage.insert(WindowRegistry::default());
            #[cfg(feature = "canvas")]
            storage.insert(andromeda_ext_canvas::CanvasGpuProvider(|storage| {
                storage
                    .get_mut::<WindowingState>()
                    .ok_or_else(|| "Window extension is not initialized".to_string())?
                    .ensure_gpu()
                    .map(|gpu| (gpu.device.clone(), gpu.queue.clone()))
            }));
        }));
        ext
    }
}

/// Pre-tick hook invoked once per iteration of `Runtime::run`.
pub fn pump_windowing_state(host_data: &ExtensionHostData) {
    let mut storage = host_data.storage.borrow_mut();
    if let Some(state) = storage.get_mut::<WindowingState>() {
        state.pump(Duration::ZERO);
    }
}

fn present_color_on_window(
    state: &mut WindowingState,
    rid: u32,
    r: f32,
    g: f32,
    b: f32,
    a: f32,
) -> Result<(), String> {
    use raw_window_handle::{HasDisplayHandle, HasWindowHandle};
    let gpu = state.gpu.as_ref().ok_or("GPU not initialized")?;
    let data = match state.app.windows.get_mut(&rid) {
        Some(d) if !d.closed => d,
        _ => return Err("window has been closed".to_string()),
    };

    if data.surface.is_none() {
        let target = wgpu::SurfaceTargetUnsafe::RawHandle {
            raw_display_handle: Some(
                data.window
                    .display_handle()
                    .map_err(|e| format!("display_handle {e}"))?
                    .as_raw(),
            ),
            raw_window_handle: data
                .window
                .window_handle()
                .map_err(|e| format!("window_handle {e}"))?
                .as_raw(),
        };
        let surface = unsafe { gpu.instance.create_surface_unsafe(target) }
            .map_err(|e| format!("create_surface {e}"))?;
        data.surface = Some(surface);
    }

    let size = data.window.inner_size();
    let (width, height) = (size.width.max(1), size.height.max(1));

    let needs_config = match &data.surface_config {
        None => true,
        Some(cfg) => cfg.width != width || cfg.height != height,
    };
    if needs_config {
        let surface = data.surface.as_ref().unwrap();
        let caps = surface.get_capabilities(&gpu.adapter);
        let format = caps
            .formats
            .iter()
            .copied()
            .find(|f| f.has_srgb_suffix())
            .unwrap_or(caps.formats[0]);
        let present_mode = if caps.present_modes.contains(&wgpu::PresentMode::Fifo) {
            wgpu::PresentMode::Fifo
        } else {
            caps.present_modes[0]
        };
        let alpha_mode = caps.alpha_modes[0];
        let cfg = wgpu::SurfaceConfiguration {
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            format,
            color_space: wgpu::SurfaceColorSpace::Auto,
            width,
            height,
            present_mode,
            desired_maximum_frame_latency: 2,
            alpha_mode,
            view_formats: vec![],
        };
        surface.configure(&gpu.device, &cfg);
        data.surface_config = Some(cfg);
    }

    let surface = data.surface.as_ref().unwrap();
    let frame = match surface.get_current_texture() {
        wgpu::CurrentSurfaceTexture::Success(tex)
        | wgpu::CurrentSurfaceTexture::Suboptimal(tex) => tex,
        wgpu::CurrentSurfaceTexture::Occluded | wgpu::CurrentSurfaceTexture::Timeout => {
            return Ok(());
        }
        other => return Err(format!("get_current_texture {other:?}")),
    };
    let view = frame
        .texture
        .create_view(&wgpu::TextureViewDescriptor::default());
    let mut encoder = gpu
        .device
        .create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("andromeda-window-present"),
        });
    {
        let _pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("andromeda-window-clear"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &view,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color {
                        r: r as f64,
                        g: g as f64,
                        b: b as f64,
                        a: a as f64,
                    }),
                    store: wgpu::StoreOp::Store,
                },
                depth_slice: None,
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
    }
    data.window.pre_present_notify();
    gpu.queue.submit(std::iter::once(encoder.finish()));
    gpu.queue.present(frame);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn syncs_generated_dts() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/module.d.ts");
        std::fs::write(&path, window_module::DTS).unwrap();
        assert!(window_module::DTS.contains("export class Window"));
        assert!(window_module::DTS.contains("export function createWindow("));
        assert!(window_module::DTS.contains("export function mainloop("));
    }
}
