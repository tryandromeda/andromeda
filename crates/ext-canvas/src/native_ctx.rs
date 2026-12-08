// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native EmbedderObject fast-path for `CanvasRenderingContext2D`.

use andromeda_core::{ExtensionHostData, Rid};
use andromeda_native::{define_accessor, define_method};
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, EmbedderObject, ExceptionType, InternalMethods, JsResult, Object,
        PropertyKey, SmallInteger, Value,
    },
    engine::{Bindable, GcScope, Scopable},
};

use crate::{CanvasExt, CanvasResources};

/// Native backing state for a `CanvasRenderingContext2D` EmbedderObject.
pub struct NativeContext2D {
    pub rid: u32,
}

fn extract_live_rid<'gc>(
    agent: &mut Agent,
    this: Value,
    gc: &GcScope<'gc, '_>,
) -> JsResult<'gc, u32> {
    let Ok(emb) = EmbedderObject::try_from(this) else {
        return Err(agent
            .throw_exception_with_static_message(
                ExceptionType::TypeError,
                "Illegal invocation on CanvasRenderingContext2D",
                gc.nogc(),
            )
            .unbind());
    };
    let Some(ctx) = emb.data::<NativeContext2D>(agent) else {
        return Err(agent
            .throw_exception_with_static_message(
                ExceptionType::TypeError,
                "Illegal invocation on CanvasRenderingContext2D",
                gc.nogc(),
            )
            .unbind());
    };
    let rid = ctx.rid;
    let alive = {
        let host_data = agent
            .get_host_data()
            .downcast_ref::<ExtensionHostData>()
            .unwrap();
        let storage = host_data.storage.borrow();
        storage
            .get::<CanvasResources>()
            .is_some_and(|r| r.canvases.get(Rid::from_index(rid)).is_some())
    };
    if !alive {
        return Err(agent
            .throw_exception_with_static_message(
                ExceptionType::Error,
                "InvalidStateError: Canvas has been disposed",
                gc.nogc(),
            )
            .unbind());
    }
    Ok(rid)
}

fn forward_with_rid<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
    op: fn(
        &mut Agent,
        Value<'_>,
        ArgumentsList<'_, '_>,
        GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>>,
) -> JsResult<'gc, Value<'gc>> {
    let rid = extract_live_rid(agent, this, &gc)?;
    let rid_val = Value::from(SmallInteger::from(rid));
    let n = args.len();
    match n {
        0 => {
            let mut buf = [rid_val];
            op(
                agent,
                Value::Undefined,
                ArgumentsList::from_mut_slice(&mut buf),
                gc,
            )
        }
        1 => {
            let mut buf = [rid_val, args.get(0).unbind()];
            op(
                agent,
                Value::Undefined,
                ArgumentsList::from_mut_slice(&mut buf),
                gc,
            )
        }
        2 => {
            let mut buf = [rid_val, args.get(0).unbind(), args.get(1).unbind()];
            op(
                agent,
                Value::Undefined,
                ArgumentsList::from_mut_slice(&mut buf),
                gc,
            )
        }
        3 => {
            let mut buf = [
                rid_val,
                args.get(0).unbind(),
                args.get(1).unbind(),
                args.get(2).unbind(),
            ];
            op(
                agent,
                Value::Undefined,
                ArgumentsList::from_mut_slice(&mut buf),
                gc,
            )
        }
        4 => {
            let mut buf = [
                rid_val,
                args.get(0).unbind(),
                args.get(1).unbind(),
                args.get(2).unbind(),
                args.get(3).unbind(),
            ];
            op(
                agent,
                Value::Undefined,
                ArgumentsList::from_mut_slice(&mut buf),
                gc,
            )
        }
        5 => {
            let mut buf = [
                rid_val,
                args.get(0).unbind(),
                args.get(1).unbind(),
                args.get(2).unbind(),
                args.get(3).unbind(),
                args.get(4).unbind(),
            ];
            op(
                agent,
                Value::Undefined,
                ArgumentsList::from_mut_slice(&mut buf),
                gc,
            )
        }
        6 => {
            let mut buf = [
                rid_val,
                args.get(0).unbind(),
                args.get(1).unbind(),
                args.get(2).unbind(),
                args.get(3).unbind(),
                args.get(4).unbind(),
                args.get(5).unbind(),
            ];
            op(
                agent,
                Value::Undefined,
                ArgumentsList::from_mut_slice(&mut buf),
                gc,
            )
        }
        _ => {
            let mut vec = Vec::with_capacity(n + 1);
            vec.push(rid_val);
            for i in 0..n {
                vec.push(args.get(i).unbind());
            }
            op(
                agent,
                Value::Undefined,
                ArgumentsList::from_mut_slice(&mut vec),
                gc,
            )
        }
    }
}

fn ctx_get_rid<'gc>(
    agent: &mut Agent,
    this: Value,
    _args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let rid = extract_live_rid(agent, this, &gc)?;
    Ok(Value::from(SmallInteger::from(rid)))
}

fn ctx_fill_rect<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        crate::context2d::internal_canvas_fill_rect,
    )
}

fn ctx_stroke_rect<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        CanvasExt::internal_canvas_stroke_rect,
    )
}

fn ctx_clear_rect<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        crate::context2d::internal_canvas_clear_rect,
    )
}

fn ctx_begin_path<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        crate::context2d::internal_canvas_begin_path,
    )
}

fn ctx_close_path<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        crate::context2d::internal_canvas_close_path,
    )
}

fn ctx_move_to<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        crate::context2d::internal_canvas_move_to,
    )
}

fn ctx_line_to<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        crate::context2d::internal_canvas_line_to,
    )
}

fn ctx_rect<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        crate::context2d::internal_canvas_rect,
    )
}

fn extract_single_radius<'gc>(
    agent: &mut Agent,
    val: Value<'static>,
    gc: &mut GcScope<'gc, '_>,
) -> JsResult<'gc, f64> {
    if val.is_undefined() {
        return Ok(0.0);
    }
    let r = if val.is_number() {
        val.to_number(agent, gc.reborrow())
            .unbind()?
            .into_f64(agent)
    } else if let Ok(obj) = Object::try_from(val) {
        let key = PropertyKey::from_static_str(agent, "x", gc.nogc()).unbind();
        let x_val = obj
            .internal_get(agent, key, Value::from(obj), gc.reborrow())
            .unbind()?;
        if x_val.is_undefined() {
            0.0
        } else {
            x_val
                .to_number(agent, gc.reborrow())
                .unbind()?
                .into_f64(agent)
        }
    } else {
        val.to_number(agent, gc.reborrow())
            .unbind()?
            .into_f64(agent)
    };
    if r < 0.0 {
        return Err(agent
            .throw_exception_with_static_message(
                ExceptionType::RangeError,
                "Radius value must be non-negative",
                gc.nogc(),
            )
            .unbind());
    }
    Ok(if r.is_finite() { r } else { 0.0 })
}

fn normalize_round_rect_radii<'gc>(
    agent: &mut Agent,
    radii: Value<'static>,
    gc: &mut GcScope<'gc, '_>,
) -> JsResult<'gc, [f64; 4]> {
    if radii.is_undefined() {
        return Ok([0.0, 0.0, 0.0, 0.0]);
    }
    if radii.is_number() {
        let r = extract_single_radius(agent, radii, gc)?;
        return Ok([r, r, r, r]);
    }
    if let Value::Array(arr) = radii {
        let arr_obj = Object::from(arr);
        let scoped = arr_obj.scope(agent, gc.nogc());
        let len_key = PropertyKey::from_static_str(agent, "length", gc.nogc()).unbind();
        let len_val = scoped
            .get(agent)
            .internal_get(
                agent,
                len_key,
                Value::from(scoped.get(agent)),
                gc.reborrow(),
            )
            .unbind()?;
        let len = len_val
            .to_number(agent, gc.reborrow())
            .unbind()?
            .into_f64(agent) as usize;
        if len == 0 || len > 4 {
            return Err(agent
                .throw_exception_with_static_message(
                    ExceptionType::RangeError,
                    "roundRect radii list must contain between 1 and 4 elements",
                    gc.nogc(),
                )
                .unbind());
        }
        let mut vals = [0.0f64; 4];
        for (i, slot) in vals.iter_mut().enumerate().take(len) {
            let key = PropertyKey::from(i as u32);
            let elem = scoped
                .get(agent)
                .internal_get(agent, key, Value::from(scoped.get(agent)), gc.reborrow())
                .unbind()?;
            *slot = extract_single_radius(agent, elem, gc)?;
        }
        return Ok(match len {
            1 => [vals[0], vals[0], vals[0], vals[0]],
            2 => [vals[0], vals[1], vals[0], vals[1]],
            3 => [vals[0], vals[1], vals[2], vals[1]],
            _ => vals,
        });
    }
    let r = extract_single_radius(agent, radii, gc)?;
    Ok([r, r, r, r])
}

fn ctx_round_rect<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let rid = extract_live_rid(agent, this, &gc)?;
    let rid_val = Value::from(SmallInteger::from(rid));
    let x = args.get(0).unbind();
    let y = args.get(1).unbind();
    let w = args.get(2).unbind();
    let h = args.get(3).unbind();
    let radii = args.get(4).unbind();
    let [tl, tr, br, bl] = normalize_round_rect_radii(agent, radii, &mut gc)?;
    let tl_v = Value::from_f64(agent, tl, gc.nogc()).unbind();
    let tr_v = Value::from_f64(agent, tr, gc.nogc()).unbind();
    let br_v = Value::from_f64(agent, br, gc.nogc()).unbind();
    let bl_v = Value::from_f64(agent, bl, gc.nogc()).unbind();
    let mut buf = [rid_val, x, y, w, h, tl_v, tr_v, br_v, bl_v];
    crate::context2d::internal_canvas_round_rect(
        agent,
        Value::Undefined,
        ArgumentsList::from_mut_slice(&mut buf),
        gc,
    )
}

fn ctx_arc<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(agent, this, args, gc, crate::context2d::internal_canvas_arc)
}

fn ctx_ellipse<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        crate::context2d::internal_canvas_ellipse,
    )
}

fn ctx_bezier_curve_to<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        crate::context2d::internal_canvas_bezier_curve_to,
    )
}

fn ctx_quadratic_curve_to<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        crate::context2d::internal_canvas_quadratic_curve_to,
    )
}

fn ctx_fill<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let rid = extract_live_rid(agent, this, &gc)?;
    let first = args.get(0).unbind();
    if let Ok(obj) = Object::try_from(first) {
        let key = PropertyKey::from_static_str(agent, "getRid", gc.nogc()).unbind();
        if let Ok(val) = obj
            .internal_get(agent, key, Value::from(obj), gc.reborrow())
            .unbind()
            && let Ok(func) = nova_vm::ecmascript::Function::try_from(val)
            && let Ok(path_rid) = nova_vm::ecmascript::call_function(
                agent,
                func,
                Value::from(obj),
                None,
                gc.reborrow(),
            )
            .unbind()
        {
            let mut buf = [Value::from(SmallInteger::from(rid)), path_rid];
            return CanvasExt::internal_canvas_fill_path2d(
                agent,
                Value::Undefined,
                ArgumentsList::from_mut_slice(&mut buf),
                gc,
            );
        }
    }
    let mut buf = [Value::from(SmallInteger::from(rid))];
    crate::context2d::internal_canvas_fill(
        agent,
        Value::Undefined,
        ArgumentsList::from_mut_slice(&mut buf),
        gc,
    )
}

fn ctx_stroke<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let rid = extract_live_rid(agent, this, &gc)?;
    let first = args.get(0).unbind();
    if let Ok(obj) = Object::try_from(first) {
        let key = PropertyKey::from_static_str(agent, "getRid", gc.nogc()).unbind();
        if let Ok(val) = obj
            .internal_get(agent, key, Value::from(obj), gc.reborrow())
            .unbind()
            && let Ok(func) = nova_vm::ecmascript::Function::try_from(val)
            && let Ok(path_rid) = nova_vm::ecmascript::call_function(
                agent,
                func,
                Value::from(obj),
                None,
                gc.reborrow(),
            )
            .unbind()
        {
            let mut buf = [Value::from(SmallInteger::from(rid)), path_rid];
            return CanvasExt::internal_canvas_stroke_path2d(
                agent,
                Value::Undefined,
                ArgumentsList::from_mut_slice(&mut buf),
                gc,
            );
        }
    }
    let mut buf = [Value::from(SmallInteger::from(rid))];
    crate::context2d::internal_canvas_stroke(
        agent,
        Value::Undefined,
        ArgumentsList::from_mut_slice(&mut buf),
        gc,
    )
}

fn ctx_save<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        crate::context2d::internal_canvas_save,
    )
}

fn ctx_restore<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        crate::context2d::internal_canvas_restore,
    )
}

fn ctx_fill_text<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(agent, this, args, gc, CanvasExt::internal_canvas_fill_text)
}

fn ctx_stroke_text<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        CanvasExt::internal_canvas_stroke_text,
    )
}

fn ctx_get_font<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(agent, this, args, gc, CanvasExt::internal_canvas_get_font)
}

fn ctx_set_font<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(agent, this, args, gc, CanvasExt::internal_canvas_set_font)
}

fn ctx_get_text_align<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        CanvasExt::internal_canvas_get_text_align,
    )
}

fn ctx_set_text_align<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        CanvasExt::internal_canvas_set_text_align,
    )
}

fn ctx_get_text_baseline<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        CanvasExt::internal_canvas_get_text_baseline,
    )
}

fn ctx_set_text_baseline<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        CanvasExt::internal_canvas_set_text_baseline,
    )
}

fn ctx_get_global_alpha<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        CanvasExt::internal_canvas_get_global_alpha,
    )
}

fn ctx_set_global_alpha<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        CanvasExt::internal_canvas_set_global_alpha,
    )
}

fn ctx_get_line_width<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        CanvasExt::internal_canvas_get_line_width,
    )
}

fn ctx_set_line_width<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    forward_with_rid(
        agent,
        this,
        args,
        gc,
        crate::context2d::internal_canvas_set_line_width,
    )
}

fn ctx_get_fill_style<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let val = forward_with_rid(
        agent,
        this,
        args,
        gc.reborrow(),
        CanvasExt::internal_canvas_get_fill_style,
    )
    .unbind()?;
    if val.is_number()
        && let Ok(this_obj) = Object::try_from(this)
    {
        let key = PropertyKey::from_static_str(agent, "_lastFillStyleObj", gc.nogc()).unbind();
        if let Ok(cached) = this_obj
            .internal_get(agent, key, Value::from(this_obj), gc.reborrow())
            .unbind()
            && !cached.is_undefined()
        {
            return Ok(cached.bind(gc.into_nogc()));
        }
    }
    Ok(val.bind(gc.into_nogc()))
}

fn ctx_set_fill_style<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let val = args.get(0).unbind();
    if val.is_string() || val.is_number() {
        return forward_with_rid(
            agent,
            this,
            args,
            gc,
            CanvasExt::internal_canvas_set_fill_style,
        );
    }
    let rid = extract_live_rid(agent, this, &gc)?;
    if let Ok(obj) = Object::try_from(val) {
        let key = PropertyKey::from_static_str(agent, "_fillRid", gc.nogc()).unbind();
        if let Ok(fill_rid) = obj
            .internal_get(agent, key, Value::from(obj), gc.reborrow())
            .unbind()
            && fill_rid.is_number()
        {
            if let Ok(this_obj) = Object::try_from(this) {
                let _ = andromeda_native::define_value_property(
                    agent,
                    this_obj,
                    "_lastFillStyleObj",
                    val,
                    false,
                    &mut gc,
                );
            }
            let mut buf = [Value::from(SmallInteger::from(rid)), fill_rid];
            return CanvasExt::internal_canvas_set_fill_style(
                agent,
                Value::Undefined,
                ArgumentsList::from_mut_slice(&mut buf),
                gc,
            );
        }
    }
    Ok(Value::Undefined)
}

fn ctx_get_stroke_style<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let val = forward_with_rid(
        agent,
        this,
        args,
        gc.reborrow(),
        CanvasExt::internal_canvas_get_stroke_style,
    )
    .unbind()?;
    if val.is_number()
        && let Ok(this_obj) = Object::try_from(this)
    {
        let key = PropertyKey::from_static_str(agent, "_lastStrokeStyleObj", gc.nogc()).unbind();
        if let Ok(cached) = this_obj
            .internal_get(agent, key, Value::from(this_obj), gc.reborrow())
            .unbind()
            && !cached.is_undefined()
        {
            return Ok(cached.bind(gc.into_nogc()));
        }
    }
    Ok(val.bind(gc.into_nogc()))
}

fn ctx_set_stroke_style<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let val = args.get(0).unbind();
    if val.is_string() || val.is_number() {
        return forward_with_rid(
            agent,
            this,
            args,
            gc,
            crate::context2d::internal_canvas_set_stroke_style,
        );
    }
    let rid = extract_live_rid(agent, this, &gc)?;
    if let Ok(obj) = Object::try_from(val) {
        let key = PropertyKey::from_static_str(agent, "_fillRid", gc.nogc()).unbind();
        if let Ok(fill_rid) = obj
            .internal_get(agent, key, Value::from(obj), gc.reborrow())
            .unbind()
            && fill_rid.is_number()
        {
            if let Ok(this_obj) = Object::try_from(this) {
                let _ = andromeda_native::define_value_property(
                    agent,
                    this_obj,
                    "_lastStrokeStyleObj",
                    val,
                    false,
                    &mut gc,
                );
            }
            let mut buf = [Value::from(SmallInteger::from(rid)), fill_rid];
            return crate::context2d::internal_canvas_set_stroke_style(
                agent,
                Value::Undefined,
                ArgumentsList::from_mut_slice(&mut buf),
                gc,
            );
        }
    }
    Ok(Value::Undefined)
}

/// Create a native `CanvasRenderingContext2D` EmbedderObject with the given prototype.
pub fn internal_canvas_create_context<'gc>(
    agent: &mut Agent,
    _this: Value<'_>,
    args: ArgumentsList<'_, '_>,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let rid = args.get(0).to_int32(agent, gc.reborrow()).unbind()? as u32;
    let proto = Object::try_from(args.get(1).unbind()).ok();
    let obj = EmbedderObject::new(agent, NativeContext2D { rid }, proto, gc.nogc()).unbind();
    Ok(Value::from(obj).bind(gc.into_nogc()))
}

/// Install native fast-path methods and accessors directly onto `CanvasRenderingContext2D.prototype`.
pub fn internal_canvas_install_native_ctx<'gc>(
    agent: &mut Agent,
    _this: Value<'_>,
    args: ArgumentsList<'_, '_>,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let Ok(proto) = Object::try_from(args.get(0).unbind()) else {
        return Ok(Value::Undefined);
    };
    let scoped = proto.scope(agent, gc.nogc());
    let _ = define_accessor(
        agent,
        scoped.get(agent),
        "_rid",
        Some(ctx_get_rid),
        None,
        &mut gc,
    );
    let _ = define_method(
        agent,
        scoped.get(agent),
        "fillRect",
        ctx_fill_rect,
        4,
        &mut gc,
    );
    let _ = define_method(
        agent,
        scoped.get(agent),
        "strokeRect",
        ctx_stroke_rect,
        4,
        &mut gc,
    );
    let _ = define_method(
        agent,
        scoped.get(agent),
        "clearRect",
        ctx_clear_rect,
        4,
        &mut gc,
    );
    let _ = define_method(
        agent,
        scoped.get(agent),
        "beginPath",
        ctx_begin_path,
        0,
        &mut gc,
    );
    let _ = define_method(
        agent,
        scoped.get(agent),
        "closePath",
        ctx_close_path,
        0,
        &mut gc,
    );
    let _ = define_method(agent, scoped.get(agent), "moveTo", ctx_move_to, 2, &mut gc);
    let _ = define_method(agent, scoped.get(agent), "lineTo", ctx_line_to, 2, &mut gc);
    let _ = define_method(agent, scoped.get(agent), "rect", ctx_rect, 4, &mut gc);
    let _ = define_method(
        agent,
        scoped.get(agent),
        "roundRect",
        ctx_round_rect,
        5,
        &mut gc,
    );
    let _ = define_method(agent, scoped.get(agent), "arc", ctx_arc, 5, &mut gc);
    let _ = define_method(agent, scoped.get(agent), "ellipse", ctx_ellipse, 7, &mut gc);
    let _ = define_method(
        agent,
        scoped.get(agent),
        "bezierCurveTo",
        ctx_bezier_curve_to,
        6,
        &mut gc,
    );
    let _ = define_method(
        agent,
        scoped.get(agent),
        "quadraticCurveTo",
        ctx_quadratic_curve_to,
        4,
        &mut gc,
    );
    let _ = define_method(agent, scoped.get(agent), "fill", ctx_fill, 0, &mut gc);
    let _ = define_method(agent, scoped.get(agent), "stroke", ctx_stroke, 0, &mut gc);
    let _ = define_method(agent, scoped.get(agent), "save", ctx_save, 0, &mut gc);
    let _ = define_method(agent, scoped.get(agent), "restore", ctx_restore, 0, &mut gc);
    let _ = define_method(
        agent,
        scoped.get(agent),
        "fillText",
        ctx_fill_text,
        3,
        &mut gc,
    );
    let _ = define_method(
        agent,
        scoped.get(agent),
        "strokeText",
        ctx_stroke_text,
        3,
        &mut gc,
    );
    let _ = define_accessor(
        agent,
        scoped.get(agent),
        "font",
        Some(ctx_get_font),
        Some(ctx_set_font),
        &mut gc,
    );
    let _ = define_accessor(
        agent,
        scoped.get(agent),
        "textAlign",
        Some(ctx_get_text_align),
        Some(ctx_set_text_align),
        &mut gc,
    );
    let _ = define_accessor(
        agent,
        scoped.get(agent),
        "textBaseline",
        Some(ctx_get_text_baseline),
        Some(ctx_set_text_baseline),
        &mut gc,
    );
    let _ = define_accessor(
        agent,
        scoped.get(agent),
        "globalAlpha",
        Some(ctx_get_global_alpha),
        Some(ctx_set_global_alpha),
        &mut gc,
    );
    let _ = define_accessor(
        agent,
        scoped.get(agent),
        "lineWidth",
        Some(ctx_get_line_width),
        Some(ctx_set_line_width),
        &mut gc,
    );
    let _ = define_accessor(
        agent,
        scoped.get(agent),
        "fillStyle",
        Some(ctx_get_fill_style),
        Some(ctx_set_fill_style),
        &mut gc,
    );
    let _ = define_accessor(
        agent,
        scoped.get(agent),
        "strokeStyle",
        Some(ctx_get_stroke_style),
        Some(ctx_set_stroke_style),
        &mut gc,
    );
    Ok(Value::Undefined)
}
