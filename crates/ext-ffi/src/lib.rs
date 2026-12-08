// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

mod callbacks;
mod core;

use std::ffi::{CStr, CString};
use std::os::raw::c_void;
use std::ptr;
use std::sync::{Arc, Mutex};

use andromeda_core::Extension;
use andromeda_native::prelude::*;
use andromeda_native::{create_closure, define_value_property};
use libffi::middle;
use libloading::Library as LibloadingLibrary;
use nova_vm::ecmascript::PromiseCapability;
use nova_vm::engine::Global;
use nova_vm::{
    ecmascript::{
        Agent, ArgumentsList, ArrayBuffer, BigInt, DataView, ExceptionType, InternalMethods,
        JsResult, Number, Object, OrdinaryObject, PropertyKey, TypedArray, Value,
        uint8_array_from_slice,
    },
    engine::{Bindable, GcScope, Scopable},
};

use crate::core::{ForeignFunction, NativeType, NativeValue};

/// Opaque non-null pointer object
#[derive(Debug, Clone, Copy)]
pub struct PointerObject {
    pub addr: usize,
}

impl PointerObject {
    fn from_value(agent: &Agent, value: Value) -> Result<Option<usize>, JsError> {
        if value.is_null() || value.is_undefined() {
            return Ok(None);
        }
        if let Value::EmbedderObject(obj) = value
            && let Some(ptr_obj) = obj.data::<PointerObject>(agent)
        {
            return Ok(if ptr_obj.addr == 0 {
                None
            } else {
                Some(ptr_obj.addr)
            });
        }
        Err(JsError::type_error("Expected a PointerObject or null"))
    }

    fn require_addr(agent: &Agent, value: Value) -> Result<usize, JsError> {
        Self::from_value(agent, value)?.ok_or_else(|| JsError::type_error("Pointer cannot be null"))
    }

    fn to_js_opt(addr: usize, agent: &mut Agent, gc: &GcScope<'_, '_>) -> Value<'static> {
        if addr == 0 {
            Value::Null
        } else {
            Value::from(PointerObject { addr }.into_embedder_object(agent, gc))
        }
    }
}

fn buffer_bounds(
    agent: &Agent,
    value: Value,
) -> Result<(ArrayBuffer<'static>, usize, usize), JsError> {
    let (buffer, offset, length) = if let Ok(buffer) = ArrayBuffer::try_from(value) {
        (buffer, 0, buffer.byte_length(agent))
    } else if let Ok(view) = DataView::try_from(value) {
        let buffer = view.viewed_array_buffer(agent);
        if buffer.is_detached(agent) {
            return Err(JsError::type_error("FFI buffer is detached"));
        }
        let offset = view.byte_offset(agent);
        (
            buffer,
            offset,
            view.byte_length(agent)
                .unwrap_or_else(|| buffer.byte_length(agent).saturating_sub(offset)),
        )
    } else if let Ok(view) = TypedArray::try_from(value) {
        let buffer = view.get_viewed_array_buffer(agent);
        if buffer.is_detached(agent) {
            return Err(JsError::type_error("FFI buffer is detached"));
        }
        let offset = view.byte_offset(agent);
        (
            buffer,
            offset,
            view.array_length(agent)
                .map(|length| {
                    length
                        * match view {
                            TypedArray::Int8Array(_)
                            | TypedArray::Uint8Array(_)
                            | TypedArray::Uint8ClampedArray(_) => 1,
                            TypedArray::Int16Array(_) | TypedArray::Uint16Array(_) => 2,
                            TypedArray::Int32Array(_)
                            | TypedArray::Uint32Array(_)
                            | TypedArray::Float32Array(_) => 4,
                            TypedArray::Float64Array(_)
                            | TypedArray::BigInt64Array(_)
                            | TypedArray::BigUint64Array(_) => 8,
                            #[allow(unreachable_patterns)]
                            _ => 2,
                        }
                })
                .unwrap_or_else(|| buffer.byte_length(agent).saturating_sub(offset)),
        )
    } else {
        return Err(JsError::type_error(
            "Expected a TypedArray, DataView, or ArrayBuffer",
        ));
    };
    if buffer.is_detached(agent)
        || offset
            .checked_add(length)
            .is_none_or(|end| end > buffer.byte_length(agent))
    {
        return Err(JsError::type_error(
            "FFI buffer is detached or out of bounds",
        ));
    }
    Ok((buffer.unbind(), offset, length))
}
fn extract_buffer_slice(agent: &Agent, value: Value) -> Result<(*const u8, usize), JsError> {
    let (buffer, offset, length) = buffer_bounds(agent, value)?;
    Ok((
        buffer.as_slice(agent)[offset..offset + length].as_ptr(),
        length,
    ))
}
fn extract_buffer_mut_slice<'a>(
    agent: &'a mut Agent,
    value: Value,
) -> Result<&'a mut [u8], JsError> {
    let (buffer, offset, length) = buffer_bounds(agent, value)?;
    Ok(&mut buffer.as_mut_slice(agent)[offset..offset + length])
}

/// Static utility class
pub struct UnsafePointer;

/// Memory view class
#[derive(Clone, Copy)]
pub struct UnsafePointerView {
    addr: usize,
}

/// Raw native function pointer wrapper
#[derive(Clone)]
pub struct UnsafeFnPointer {
    addr: usize,
    definition: ForeignFunction,
}

/// Callback wrapper
#[derive(Clone, Copy)]
pub struct UnsafeCallback {
    id: u64,
    addr: usize,
}

/// Native dynamic library handle
pub struct DynamicLibrary {
    library: Arc<Mutex<Option<Arc<LibloadingLibrary>>>>,
}

/// Per-symbol closure state bound onto each callable function in `lib.symbols`.
struct SymbolInvoker {
    library: Arc<Mutex<Option<Arc<LibloadingLibrary>>>>,
    ptr: usize,
    definition: ForeignFunction,
}

#[allow(clippy::non_send_fields_in_send_ty)]
unsafe impl Send for SymbolInvoker {}

fn invoke_symbol_closure<'gc>(
    agent: &mut Agent,
    this: Value,
    args: ArgumentsList,
    mut gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Value<'gc>> {
    let (library, ptr_addr, definition) = {
        let Value::EmbedderObject(env) = this else {
            return Err(agent.throw_exception_with_static_message(
                ExceptionType::TypeError,
                "Invalid FFI symbol invoker",
                gc.into_nogc(),
            ));
        };
        let Some(invoker) = env.data::<SymbolInvoker>(agent) else {
            return Err(agent.throw_exception_with_static_message(
                ExceptionType::TypeError,
                "Invalid FFI symbol invoker",
                gc.into_nogc(),
            ));
        };
        (
            Arc::clone(&invoker.library),
            invoker.ptr,
            invoker.definition.clone(),
        )
    };

    let lease = library
        .lock()
        .map_err(|_| {
            agent.throw_exception_with_static_message(
                ExceptionType::Error,
                "Failed to lock FFI library",
                gc.nogc(),
            )
        })
        .map_err(Bindable::unbind)?
        .clone();
    let Some(lease) = lease else {
        return Err(agent.throw_exception_with_static_message(
            ExceptionType::Error,
            "Cannot call symbol on a closed DynamicLibrary",
            gc.into_nogc(),
        ));
    };
    let result = call_ffi_with_js_args(
        agent,
        ptr_addr as *const c_void,
        &definition,
        args,
        &mut gc,
        Some(lease),
    );
    match result {
        Ok(val) => Ok(val.bind(gc.into_nogc())),
        Err(err) => Err(err.throw(agent, gc)),
    }
}

fn parse_native_type_value(
    agent: &mut Agent,
    value: Value,
    gc: &mut GcScope<'_, '_>,
) -> Result<NativeType, JsError> {
    let s = String::from_js(agent, value, gc.reborrow())
        .map_err(|_| JsError::type_error("FFI type must be a string"))?;
    NativeType::from_string(&s)
        .ok_or_else(|| JsError::type_error(format!("Unsupported FFI type '{s}'")))
}

fn parse_foreign_function_obj(
    agent: &mut Agent,
    def_obj: Object<'static>,
    gc: &mut GcScope<'_, '_>,
) -> Result<ForeignFunction, JsError> {
    let scoped_def = def_obj.scope(agent, gc.nogc());

    let name_key = PropertyKey::from_static_str(agent, "name", gc.nogc()).unbind();
    let name_val = scoped_def
        .get(agent)
        .internal_get(
            agent,
            name_key,
            Value::from(scoped_def.get(agent)),
            gc.reborrow(),
        )
        .unbind()
        .map_err(|_| JsError::type_error("Failed to read symbol name"))?;
    let name = if name_val.is_undefined() || name_val.is_null() {
        None
    } else {
        Some(
            String::from_js(agent, name_val, gc.reborrow())
                .map_err(|_| JsError::type_error("Symbol 'name' must be a string"))?,
        )
    };

    let opt_key = PropertyKey::from_static_str(agent, "optional", gc.nogc()).unbind();
    let opt_val = scoped_def
        .get(agent)
        .internal_get(
            agent,
            opt_key,
            Value::from(scoped_def.get(agent)),
            gc.reborrow(),
        )
        .unbind()
        .unwrap_or(Value::Boolean(false));
    let optional = bool::from_js(agent, opt_val, gc.reborrow()).unwrap_or(false);

    let nb_key = PropertyKey::from_static_str(agent, "nonblocking", gc.nogc()).unbind();
    let nb_val = scoped_def
        .get(agent)
        .internal_get(
            agent,
            nb_key,
            Value::from(scoped_def.get(agent)),
            gc.reborrow(),
        )
        .unbind()
        .unwrap_or(Value::Boolean(false));
    let nonblocking = bool::from_js(agent, nb_val, gc.reborrow()).unwrap_or(false);

    let params_key = PropertyKey::from_static_str(agent, "parameters", gc.nogc()).unbind();
    let params_val = scoped_def
        .get(agent)
        .internal_get(
            agent,
            params_key,
            Value::from(scoped_def.get(agent)),
            gc.reborrow(),
        )
        .unbind()
        .map_err(|_| JsError::type_error("Failed to read 'parameters'"))?;

    let mut parameters = Vec::new();
    if let Ok(params_obj) = Object::try_from(params_val) {
        let scoped_params = params_obj.scope(agent, gc.nogc());
        let len_key = PropertyKey::from_static_str(agent, "length", gc.nogc()).unbind();
        let len_val = scoped_params
            .get(agent)
            .internal_get(
                agent,
                len_key,
                Value::from(scoped_params.get(agent)),
                gc.reborrow(),
            )
            .unbind()
            .unwrap_or(Value::from(0u32));
        let len = u32::from_js(agent, len_val, gc.reborrow()).unwrap_or(0);
        for i in 0..len {
            let idx_key = PropertyKey::Integer(i.into());
            let elem = scoped_params
                .get(agent)
                .internal_get(
                    agent,
                    idx_key,
                    Value::from(scoped_params.get(agent)),
                    gc.reborrow(),
                )
                .unbind()
                .map_err(|_| JsError::type_error("Failed to read parameter type"))?;
            let parameter = parse_native_type_value(agent, elem, gc)?;
            if matches!(parameter, NativeType::Void) {
                return Err(JsError::type_error("Function parameters cannot be void"));
            }
            parameters.push(parameter);
        }
    }

    let result_key = PropertyKey::from_static_str(agent, "result", gc.nogc()).unbind();
    let result_val = scoped_def
        .get(agent)
        .internal_get(
            agent,
            result_key,
            Value::from(scoped_def.get(agent)),
            gc.reborrow(),
        )
        .unbind()
        .map_err(|_| JsError::type_error("Failed to read 'result'"))?;
    let result = if result_val.is_undefined() {
        NativeType::Void
    } else {
        parse_native_type_value(agent, result_val, gc)?
    };

    Ok(ForeignFunction {
        name,
        parameters,
        result,
        nonblocking,
        optional,
    })
}

fn marshal_js_arg(
    agent: &mut Agent,
    value: Value,
    ty: &NativeType,
    gc: &mut GcScope<'_, '_>,
) -> Result<NativeValue, JsError> {
    match ty {
        NativeType::Void => Ok(NativeValue { void_value: () }),
        NativeType::Bool => Ok(NativeValue {
            bool_value: bool::from_js(agent, value, gc.reborrow()).unwrap_or(false),
        }),
        NativeType::U8 => Ok(NativeValue {
            u8_value: u8::from_js(agent, value, gc.reborrow())
                .map_err(|error| JsError::value(error.value().unbind()))?,
        }),
        NativeType::I8 => Ok(NativeValue {
            i8_value: i8::from_js(agent, value, gc.reborrow())
                .map_err(|error| JsError::value(error.value().unbind()))?,
        }),
        NativeType::U16 => Ok(NativeValue {
            u16_value: u16::from_js(agent, value, gc.reborrow())
                .map_err(|error| JsError::value(error.value().unbind()))?,
        }),
        NativeType::I16 => Ok(NativeValue {
            i16_value: i16::from_js(agent, value, gc.reborrow())
                .map_err(|error| JsError::value(error.value().unbind()))?,
        }),
        NativeType::U32 => Ok(NativeValue {
            u32_value: u32::from_js(agent, value, gc.reborrow())
                .map_err(|error| JsError::value(error.value().unbind()))?,
        }),
        NativeType::I32 => Ok(NativeValue {
            i32_value: i32::from_js(agent, value, gc.reborrow())
                .map_err(|error| JsError::value(error.value().unbind()))?,
        }),
        NativeType::U64 => Ok(NativeValue {
            u64_value: u64::from_js(agent, value, gc.reborrow())
                .map_err(|error| JsError::value(error.value().unbind()))?,
        }),
        NativeType::I64 => Ok(NativeValue {
            i64_value: i64::from_js(agent, value, gc.reborrow())
                .map_err(|error| JsError::value(error.value().unbind()))?,
        }),
        NativeType::USize => Ok(NativeValue {
            usize_value: usize::from_js(agent, value, gc.reborrow())
                .map_err(|error| JsError::value(error.value().unbind()))?,
        }),
        NativeType::ISize => Ok(NativeValue {
            isize_value: isize::from_js(agent, value, gc.reborrow())
                .map_err(|error| JsError::value(error.value().unbind()))?,
        }),
        NativeType::F32 => Ok(NativeValue {
            f32_value: f32::from_js(agent, value, gc.reborrow())
                .map_err(|error| JsError::value(error.value().unbind()))?,
        }),
        NativeType::F64 => Ok(NativeValue {
            f64_value: f64::from_js(agent, value, gc.reborrow())
                .map_err(|error| JsError::value(error.value().unbind()))?,
        }),
        NativeType::Pointer | NativeType::Function(_) | NativeType::Struct(_) => {
            let addr = PointerObject::from_value(agent, value)?.unwrap_or(0);
            Ok(NativeValue {
                pointer: addr as *mut c_void,
            })
        }
        NativeType::Buffer => {
            if value.is_null() || value.is_undefined() {
                return Ok(NativeValue {
                    pointer: ptr::null_mut(),
                });
            }
            let (ptr, _len) = extract_buffer_slice(agent, value)?;
            Ok(NativeValue {
                pointer: ptr as *mut c_void,
            })
        }
    }
}

fn invoke_native(fn_ptr: usize, def: &ForeignFunction, native_args: &[NativeValue]) -> NativeValue {
    let ffi_arg_types: Vec<middle::Type> =
        def.parameters.iter().map(NativeType::to_ffi_type).collect();
    let ffi_ret_type = def.result.to_ffi_type();
    let cif = middle::Cif::new(ffi_arg_types, ffi_ret_type);
    let code_ptr = middle::CodePtr::from_ptr(fn_ptr as *const c_void);

    let ffi_args: Vec<middle::Arg> = native_args
        .iter()
        .zip(def.parameters.iter())
        .map(|(val, ty)| unsafe {
            match ty {
                NativeType::Void => middle::Arg::new(&val.void_value),
                NativeType::Bool => middle::Arg::new(&val.bool_value),
                NativeType::U8 => middle::Arg::new(&val.u8_value),
                NativeType::I8 => middle::Arg::new(&val.i8_value),
                NativeType::U16 => middle::Arg::new(&val.u16_value),
                NativeType::I16 => middle::Arg::new(&val.i16_value),
                NativeType::U32 => middle::Arg::new(&val.u32_value),
                NativeType::I32 => middle::Arg::new(&val.i32_value),
                NativeType::U64 => middle::Arg::new(&val.u64_value),
                NativeType::I64 => middle::Arg::new(&val.i64_value),
                NativeType::USize => middle::Arg::new(&val.usize_value),
                NativeType::ISize => middle::Arg::new(&val.isize_value),
                NativeType::F32 => middle::Arg::new(&val.f32_value),
                NativeType::F64 => middle::Arg::new(&val.f64_value),
                NativeType::Pointer
                | NativeType::Buffer
                | NativeType::Function(_)
                | NativeType::Struct(_) => middle::Arg::new(&val.pointer),
            }
        })
        .collect();

    unsafe {
        match def.result {
            NativeType::Void => {
                cif.call::<()>(code_ptr, &ffi_args);
                NativeValue::zero()
            }
            NativeType::Bool => NativeValue {
                u8_value: cif.call::<u8>(code_ptr, &ffi_args),
            },
            NativeType::U8 => NativeValue {
                u8_value: cif.call::<u8>(code_ptr, &ffi_args),
            },
            NativeType::I8 => NativeValue {
                i8_value: cif.call::<i8>(code_ptr, &ffi_args),
            },
            NativeType::U16 => NativeValue {
                u16_value: cif.call::<u16>(code_ptr, &ffi_args),
            },
            NativeType::I16 => NativeValue {
                i16_value: cif.call::<i16>(code_ptr, &ffi_args),
            },
            NativeType::U32 => NativeValue {
                u32_value: cif.call::<u32>(code_ptr, &ffi_args),
            },
            NativeType::I32 => NativeValue {
                i32_value: cif.call::<i32>(code_ptr, &ffi_args),
            },
            NativeType::U64 => NativeValue {
                u64_value: cif.call::<u64>(code_ptr, &ffi_args),
            },
            NativeType::I64 => NativeValue {
                i64_value: cif.call::<i64>(code_ptr, &ffi_args),
            },
            NativeType::USize => NativeValue {
                usize_value: cif.call::<usize>(code_ptr, &ffi_args),
            },
            NativeType::ISize => NativeValue {
                isize_value: cif.call::<isize>(code_ptr, &ffi_args),
            },
            NativeType::F32 => NativeValue {
                f32_value: cif.call::<f32>(code_ptr, &ffi_args),
            },
            NativeType::F64 => NativeValue {
                f64_value: cif.call::<f64>(code_ptr, &ffi_args),
            },
            _ => NativeValue {
                pointer: cif.call::<*mut c_void>(code_ptr, &ffi_args),
            },
        }
    }
}

fn native_to_js(
    agent: &mut Agent,
    value: NativeValue,
    ty: &NativeType,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    Ok(unsafe {
        match ty {
            NativeType::Void => Value::Undefined,
            NativeType::Bool => Value::Boolean(value.u8_value != 0),
            NativeType::U8 => {
                Value::from(Number::from_i64(agent, value.u8_value as i64, gc.nogc())).unbind()
            }
            NativeType::I8 => {
                Value::from(Number::from_i64(agent, value.i8_value as i64, gc.nogc())).unbind()
            }
            NativeType::U16 => {
                Value::from(Number::from_i64(agent, value.u16_value as i64, gc.nogc())).unbind()
            }
            NativeType::I16 => {
                Value::from(Number::from_i64(agent, value.i16_value as i64, gc.nogc())).unbind()
            }
            NativeType::U32 => {
                Value::from(Number::from_i64(agent, value.u32_value as i64, gc.nogc())).unbind()
            }
            NativeType::I32 => {
                Value::from(Number::from_i64(agent, value.i32_value as i64, gc.nogc())).unbind()
            }
            NativeType::U64 => Value::from(BigInt::from_u64(agent, value.u64_value)).unbind(),
            NativeType::I64 => Value::from(BigInt::from_i64(agent, value.i64_value)).unbind(),
            NativeType::USize => {
                Value::from(BigInt::from_u64(agent, value.usize_value as u64)).unbind()
            }
            NativeType::ISize => {
                Value::from(BigInt::from_i64(agent, value.isize_value as i64)).unbind()
            }
            NativeType::F32 => Value::from_f64(agent, value.f32_value as f64, gc.nogc()).unbind(),
            NativeType::F64 => Value::from_f64(agent, value.f64_value, gc.nogc()).unbind(),
            _ => PointerObject::to_js_opt(value.pointer as usize, agent, gc),
        }
    })
}

fn call_ffi_with_js_args(
    agent: &mut Agent,
    fn_ptr: *const c_void,
    def: &ForeignFunction,
    args: ArgumentsList,
    gc: &mut GcScope<'_, '_>,
    library: Option<Arc<LibloadingLibrary>>,
) -> Result<Value<'static>, JsError> {
    if fn_ptr.is_null() {
        return Err(JsError::type_error("Cannot call null function pointer"));
    }
    if args.len() < def.parameters.len() {
        return Err(JsError::type_error(format!(
            "Expected {} arguments, got {}",
            def.parameters.len(),
            args.len()
        )));
    }
    let roots: Vec<_> = (0..args.len())
        .map(|index| Global::new(agent, args.get(index).unbind()))
        .collect();
    let mut native_args = Vec::with_capacity(def.parameters.len());
    for (index, ty) in def.parameters.iter().enumerate() {
        let value = roots[index].get(agent, gc.nogc());
        match marshal_js_arg(agent, value, ty, gc) {
            Ok(value) => native_args.push(value),
            Err(error) => {
                for root in roots {
                    root.take(agent);
                }
                return Err(error);
            }
        }
    }
    for (index, ty) in def.parameters.iter().enumerate() {
        if matches!(ty, NativeType::Buffer) {
            let value = roots[index].get(agent, gc.nogc());
            match marshal_js_arg(agent, value, ty, gc) {
                Ok(value) => native_args[index] = value,
                Err(error) => {
                    for root in roots {
                        root.take(agent);
                    }
                    return Err(error);
                }
            }
        }
    }
    let errors = Arc::new(Mutex::new(Vec::new()));
    let pins = callbacks::pins(agent);
    if def.nonblocking {
        return start_nonblocking(
            agent,
            fn_ptr as usize,
            def.clone(),
            native_args,
            roots,
            pins,
            library,
            errors,
            gc,
        );
    }
    let operation = callbacks::Operation::new(pins, &errors);
    let result = callbacks::with_frame(agent, gc, errors.clone(), || {
        invoke_native(fn_ptr as usize, def, &native_args)
    });
    drop(operation);
    callbacks::collect_retired(agent);
    drop(library);
    for root in roots {
        root.take(agent);
    }
    if let Some(error) = callbacks::take_error(agent, &errors) {
        return Err(error);
    }
    native_to_js(agent, result, &def.result, gc)
}

struct TaskGuard(Arc<std::sync::atomic::AtomicU32>);
impl Drop for TaskGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, std::sync::atomic::Ordering::AcqRel);
    }
}
struct BufferCopy {
    index: usize,
    bytes: Vec<u8>,
}

#[allow(clippy::too_many_arguments)]
fn start_nonblocking(
    agent: &mut Agent,
    address: usize,
    definition: ForeignFunction,
    mut arguments: Vec<NativeValue>,
    roots: Vec<Global<Value<'static>>>,
    pins: Vec<Arc<callbacks::Executable>>,
    library: Option<Arc<LibloadingLibrary>>,
    errors: callbacks::Errors,
    gc: &mut GcScope<'_, '_>,
) -> Result<Value<'static>, JsError> {
    let mut buffers: Vec<BufferCopy> = Vec::new();
    let mut backings = Vec::new();
    for (index, ty) in definition.parameters.iter().enumerate() {
        if !matches!(ty, NativeType::Buffer) {
            continue;
        }
        let value = roots[index].get(agent, gc.nogc());
        if value.is_null() || value.is_undefined() {
            continue;
        }
        let (backing, offset, _) = buffer_bounds(agent, value)?;
        let group = if let Some(group) = backings.iter().position(|previous| *previous == backing) {
            group
        } else {
            backings.push(backing);
            buffers.push(BufferCopy {
                index,
                bytes: backing.as_slice(agent).to_vec(),
            });
            buffers.len() - 1
        };
        arguments[index] = NativeValue {
            pointer: unsafe { buffers[group].bytes.as_mut_ptr().add(offset) }.cast(),
        };
    }
    let capability = PromiseCapability::new(agent, gc.nogc());
    let promise = Global::new(agent, Value::from(capability.promise()).unbind());
    let host = agent
        .get_host_data()
        .downcast_ref::<andromeda_core::ExtensionHostData>()
        .unwrap();
    let proxy = host.event_loop_proxy();
    let counter = host.macro_task_count.clone();
    counter.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
    let guard = TaskGuard(counter);
    let return_value = Value::from(capability.promise()).unbind();
    let operation = callbacks::Operation::new(pins, &errors);
    let retained = Arc::new(Mutex::new(Some((promise, roots))));
    let retained_for_thread = retained.clone();
    let spawned = std::thread::Builder::new()
        .name("andromeda-ffi".into())
        .spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                callbacks::with_background_frame(errors.clone(), || {
                    invoke_native(address, &definition, &arguments)
                })
            }));
            let _ = proxy.post(move |context| {
                let _guard = guard;
                let _library = library;
                let operation = operation;
                let Some((promise, roots)) = retained_for_thread.lock().unwrap().take() else {
                    return;
                };
                context
                    .agent
                    .run_in_realm(context.realm_root, |agent, mut gc| {
                        drop(operation);
                        callbacks::collect_retired(agent);
                        let promise = promise.take(agent);
                        let Value::Promise(promise) = promise else {
                            return;
                        };
                        let capability = PromiseCapability::from_promise(promise, false);
                        let outcome = (|| {
                            let mut result = result;
                            let mut copy_error = None;
                            for buffer in buffers {
                                let target = roots[buffer.index].get(agent, gc.nogc());
                                let target =
                                    buffer_bounds(agent, target).and_then(|(backing, _, _)| {
                                        if backing.byte_length(agent) != buffer.bytes.len() {
                                            Err(JsError::type_error(
                                                "FFI buffer was resized during a native call",
                                            ))
                                        } else {
                                            Ok(backing)
                                        }
                                    });
                                let target = match target {
                                    Ok(backing) => backing.as_mut_slice(agent),
                                    Err(error) => {
                                        copy_error = Some(error);
                                        continue;
                                    }
                                };
                                if matches!(
                                    definition.result,
                                    NativeType::Pointer | NativeType::Buffer
                                ) && let Ok(value) = &mut result
                                {
                                    let pointer = unsafe { value.pointer } as usize;
                                    let start = buffer.bytes.as_ptr() as usize;
                                    if pointer != 0
                                        && pointer >= start
                                        && pointer - start <= buffer.bytes.len()
                                    {
                                        value.pointer =
                                            unsafe { target.as_mut_ptr().add(pointer - start) }
                                                .cast();
                                    }
                                }
                                target.copy_from_slice(&buffer.bytes);
                            }
                            if let Some(error) = callbacks::take_error(agent, &errors) {
                                return Err(error);
                            }
                            if let Some(error) = copy_error {
                                return Err(error);
                            }
                            match result {
                                Ok(value) => {
                                    native_to_js(agent, value, &definition.result, &mut gc)
                                }
                                Err(_) => Err(JsError::error("Native FFI call panicked")),
                            }
                        })();
                        for root in roots {
                            root.take(agent);
                        }
                        match outcome {
                            Ok(value) => capability.resolve(agent, value, gc),
                            Err(error) => {
                                let error = error.throw(agent, gc.reborrow()).value().unbind();
                                capability.reject(agent, error, gc.nogc());
                            }
                        }
                    });
            });
        });
    if let Err(error) = spawned
        && let Some((promise, roots)) = retained.lock().unwrap().take()
    {
        for root in roots {
            root.take(agent);
        }
        let Value::Promise(promise) = promise.take(agent) else {
            unreachable!()
        };
        let error = JsError::error(format!("Could not start native call {error}"))
            .throw(agent, gc.reborrow())
            .value()
            .unbind();
        PromiseCapability::from_promise(promise, false).reject(agent, error, gc.nogc());
    }
    Ok(return_value)
}

#[native_module("andromeda:ffi")]
pub mod ffi_module {
    use super::*;

    #[native_class]
    impl PointerObject {}

    #[native_class]
    impl UnsafePointer {
        pub fn create(agent: &mut Agent, gc: &mut GcScope<'_, '_>, value: u64) -> Value<'static> {
            PointerObject::to_js_opt(value as usize, agent, gc)
        }

        pub fn equals(
            agent: &Agent,
            a: Value<'static>,
            b: Value<'static>,
        ) -> Result<bool, JsError> {
            let addr_a = PointerObject::from_value(agent, a)?;
            let addr_b = PointerObject::from_value(agent, b)?;
            Ok(addr_a == addr_b)
        }

        pub fn of(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            value: Value<'static>,
        ) -> Result<Value<'static>, JsError> {
            let (ptr, _len) = extract_buffer_slice(agent, value)?;
            Ok(PointerObject::to_js_opt(ptr as usize, agent, gc))
        }

        pub fn offset(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            pointer: Value<'static>,
            offset: i64,
        ) -> Result<Value<'static>, JsError> {
            let Some(addr) = PointerObject::from_value(agent, pointer)? else {
                return Ok(Value::Null);
            };
            let next = (addr as isize).wrapping_add(offset as isize) as usize;
            Ok(PointerObject::to_js_opt(next, agent, gc))
        }

        pub fn value(agent: &Agent, pointer: Value<'static>) -> Result<u64, JsError> {
            Ok(PointerObject::from_value(agent, pointer)?.unwrap_or(0) as u64)
        }
    }

    #[native_class]
    impl UnsafePointerView {
        #[constructor]
        pub fn new(agent: &Agent, pointer: Value<'static>) -> Result<Self, JsError> {
            let addr = PointerObject::require_addr(agent, pointer)?;
            Ok(Self { addr })
        }

        #[getter]
        pub fn pointer(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            PointerObject::to_js_opt(self.addr, agent, gc)
        }

        #[js(name = "getBool")]
        pub fn get_bool(&self, offset: Option<i64>) -> bool {
            let ptr = (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const u8;
            unsafe { ptr.read_unaligned() != 0 }
        }

        #[js(name = "getInt8")]
        pub fn get_int8(&self, offset: Option<i64>) -> i8 {
            let ptr = (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const i8;
            unsafe { ptr.read_unaligned() }
        }

        #[js(name = "getUint8")]
        pub fn get_uint8(&self, offset: Option<i64>) -> u8 {
            let ptr = (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const u8;
            unsafe { ptr.read_unaligned() }
        }

        #[js(name = "getInt16")]
        pub fn get_int16(&self, offset: Option<i64>) -> i16 {
            let ptr = (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const i16;
            unsafe { ptr.read_unaligned() }
        }

        #[js(name = "getUint16")]
        pub fn get_uint16(&self, offset: Option<i64>) -> u16 {
            let ptr = (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const u16;
            unsafe { ptr.read_unaligned() }
        }

        #[js(name = "getInt32")]
        pub fn get_int32(&self, offset: Option<i64>) -> i32 {
            let ptr = (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const i32;
            unsafe { ptr.read_unaligned() }
        }

        #[js(name = "getUint32")]
        pub fn get_uint32(&self, offset: Option<i64>) -> u32 {
            let ptr = (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const u32;
            unsafe { ptr.read_unaligned() }
        }

        #[js(name = "getBigInt64")]
        pub fn get_big_int64(&self, offset: Option<i64>) -> i64 {
            let ptr = (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const i64;
            unsafe { ptr.read_unaligned() }
        }

        #[js(name = "getBigUint64")]
        pub fn get_big_uint64(&self, offset: Option<i64>) -> u64 {
            let ptr = (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const u64;
            unsafe { ptr.read_unaligned() }
        }

        #[js(name = "getFloat32")]
        pub fn get_float32(&self, offset: Option<i64>) -> f32 {
            let ptr = (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const f32;
            unsafe { ptr.read_unaligned() }
        }

        #[js(name = "getFloat64")]
        pub fn get_float64(&self, offset: Option<i64>) -> f64 {
            let ptr = (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const f64;
            unsafe { ptr.read_unaligned() }
        }

        #[js(name = "getCString")]
        pub fn get_c_string(&self, offset: Option<i64>) -> Result<String, JsError> {
            let ptr = (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize)
                as *const std::os::raw::c_char;
            if ptr.is_null() {
                return Err(JsError::type_error(
                    "Cannot read C string from null pointer",
                ));
            }
            let cstr = unsafe { CStr::from_ptr(ptr) };
            Ok(cstr.to_string_lossy().into_owned())
        }

        #[js(name = "getPointer")]
        pub fn get_pointer(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            offset: Option<i64>,
        ) -> Value<'static> {
            let ptr =
                (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const usize;
            let val = unsafe { ptr.read_unaligned() };
            PointerObject::to_js_opt(val, agent, gc)
        }

        #[js(name = "getArrayBuffer")]
        pub fn get_array_buffer(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            byte_length: usize,
            offset: Option<i64>,
        ) -> Result<Value<'static>, JsError> {
            let ptr = (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const u8;
            let bytes = unsafe { std::slice::from_raw_parts(ptr, byte_length) };
            let ta = uint8_array_from_slice(agent, bytes, gc.nogc())
                .map_err(|_| JsError::error("Failed to create ArrayBuffer"))?
                .unbind();
            Ok(Value::from(TypedArray::from(ta).get_viewed_array_buffer(agent)).unbind())
        }

        #[js(name = "copyInto")]
        pub fn copy_into(
            self,
            agent: &mut Agent,
            destination: Value<'static>,
            offset: Option<i64>,
        ) -> Result<(), JsError> {
            let dest = extract_buffer_mut_slice(agent, destination)?;
            let ptr = (self.addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const u8;
            unsafe {
                ptr::copy_nonoverlapping(ptr, dest.as_mut_ptr(), dest.len());
            }
            Ok(())
        }

        #[js(name = "getCString")]
        pub fn static_get_c_string(
            agent: &Agent,
            pointer: Value<'static>,
            offset: Option<i64>,
        ) -> Result<String, JsError> {
            let addr = PointerObject::require_addr(agent, pointer)?;
            let ptr = (addr as isize).wrapping_add(offset.unwrap_or(0) as isize)
                as *const std::os::raw::c_char;
            let cstr = unsafe { CStr::from_ptr(ptr) };
            Ok(cstr.to_string_lossy().into_owned())
        }

        #[js(name = "getArrayBuffer")]
        pub fn static_get_array_buffer(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            pointer: Value<'static>,
            byte_length: usize,
            offset: Option<i64>,
        ) -> Result<Value<'static>, JsError> {
            let addr = PointerObject::require_addr(agent, pointer)?;
            let ptr = (addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const u8;
            let bytes = unsafe { std::slice::from_raw_parts(ptr, byte_length) };
            let ta = uint8_array_from_slice(agent, bytes, gc.nogc())
                .map_err(|_| JsError::error("Failed to create ArrayBuffer"))?
                .unbind();
            Ok(Value::from(TypedArray::from(ta).get_viewed_array_buffer(agent)).unbind())
        }

        #[js(name = "copyInto")]
        pub fn static_copy_into(
            agent: &mut Agent,
            pointer: Value<'static>,
            destination: Value<'static>,
            offset: Option<i64>,
        ) -> Result<(), JsError> {
            let addr = PointerObject::require_addr(agent, pointer)?;
            let dest = extract_buffer_mut_slice(agent, destination)?;
            let ptr = (addr as isize).wrapping_add(offset.unwrap_or(0) as isize) as *const u8;
            unsafe {
                ptr::copy_nonoverlapping(ptr, dest.as_mut_ptr(), dest.len());
            }
            Ok(())
        }
    }

    #[native_class]
    impl UnsafeFnPointer {
        #[constructor]
        pub fn new(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            pointer: Value<'static>,
            definition: Object<'static>,
        ) -> Result<Self, JsError> {
            let addr = PointerObject::require_addr(agent, pointer)?;
            let def = parse_foreign_function_obj(agent, definition, gc)?;
            Ok(Self {
                addr,
                definition: def,
            })
        }

        #[getter]
        pub fn pointer(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            PointerObject::to_js_opt(self.addr, agent, gc)
        }

        pub fn call(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            args: ArgumentsList,
        ) -> Result<Value<'static>, JsError> {
            call_ffi_with_js_args(
                agent,
                self.addr as *const c_void,
                &self.definition,
                args,
                gc,
                None,
            )
        }
    }

    #[native_class]
    impl UnsafeCallback {
        #[constructor]
        pub fn new(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            definition: Object<'static>,
            callback: Value<'static>,
        ) -> Result<Self, JsError> {
            let callback = callback.scope(agent, gc.nogc());
            let original = definition.scope(agent, gc.nogc());
            let definition = parse_foreign_function_obj(agent, original.get(agent), gc)?;
            callbacks::create(
                agent,
                definition,
                Value::from(original.get(agent)).unbind(),
                callback.get(agent),
                gc,
            )
        }
        #[js(name = "threadSafe")]
        pub fn thread_safe(
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            definition: Object<'static>,
            callback: Value<'static>,
        ) -> Result<JsClassInstance<Self>, JsError> {
            let instance = Self::new(agent, gc, definition, callback)?;
            callbacks::reference(agent, instance.id, true)?;
            Ok(JsClassInstance(instance))
        }
        #[getter]
        pub fn definition(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Value<'static> {
            callbacks::retain_metadata(agent, self.id, this, gc);
            let Value::EmbedderObject(object) = this else {
                unreachable!()
            };
            object.get_internal_value(agent, 0)
        }
        #[getter]
        pub fn callback(
            self,
            agent: &mut Agent,
            gc: &mut GcScope<'_, '_>,
            this: Value<'static>,
        ) -> Value<'static> {
            callbacks::retain_metadata(agent, self.id, this, gc);
            let Value::EmbedderObject(object) = this else {
                unreachable!()
            };
            object.get_internal_value(agent, 1)
        }
        #[getter]
        pub fn pointer(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>) -> Value<'static> {
            if callbacks::is_open(agent, self.id) {
                PointerObject::to_js_opt(self.addr, agent, gc)
            } else {
                Value::Null
            }
        }
        #[js(name = "ref")]
        pub fn ref_cb(self, agent: &Agent) -> Result<u32, JsError> {
            callbacks::reference(agent, self.id, true)
        }
        #[js(name = "unref")]
        pub fn unref_cb(self, agent: &Agent) -> Result<u32, JsError> {
            callbacks::reference(agent, self.id, false)
        }
        pub fn close(self, agent: &mut Agent, gc: &mut GcScope<'_, '_>, this: Value<'static>) {
            callbacks::retain_metadata(agent, self.id, this, gc);
            callbacks::close(agent, self.id);
        }
    }

    #[native_class]
    impl DynamicLibrary {
        pub fn close(&mut self) {
            if let Ok(mut guard) = self.library.lock() {
                *guard = None;
            }
        }
    }

    #[native_fn]
    pub fn dlopen(
        agent: &mut Agent,
        gc: &mut GcScope<'_, '_>,
        filename: String,
        symbols_def: Object<'static>,
    ) -> Result<Value<'static>, JsError> {
        let lib = unsafe { LibloadingLibrary::new(&filename) }
            .map_err(|e| JsError::error(format!("Failed to open library '{filename}': {e}")))?;
        let library = Arc::new(Mutex::new(Some(Arc::new(lib))));

        let scoped_def = symbols_def.scope(agent, gc.nogc());
        let keys = scoped_def
            .get(agent)
            .internal_own_property_keys(agent, gc.reborrow())
            .unbind()
            .map_err(|_| JsError::type_error("Failed to read symbols keys"))?;

        let symbols_obj: Object<'static> = OrdinaryObject::create_empty_object(agent, gc.nogc())
            .unbind()
            .into();
        let scoped_symbols = symbols_obj.scope(agent, gc.nogc());

        for key in keys {
            let sym_name = match key {
                PropertyKey::SmallString(s) => s.to_string_lossy().into_owned(),
                PropertyKey::String(s) => nova_vm::ecmascript::String::from(s)
                    .to_string_lossy(agent)
                    .into_owned(),
                _ => continue,
            };
            let val = scoped_def
                .get(agent)
                .internal_get(
                    agent,
                    key,
                    Value::from(scoped_def.get(agent)),
                    gc.reborrow(),
                )
                .unbind()
                .map_err(|_| JsError::type_error("Failed to read symbol definition"))?;
            let def_obj = Object::try_from(val)
                .map_err(|_| JsError::type_error("Symbol definition must be an object"))?
                .unbind();

            let ff = parse_foreign_function_obj(agent, def_obj, gc)?;
            let lookup_name = ff.name.as_deref().unwrap_or(&sym_name);
            let c_name = CString::new(lookup_name)
                .map_err(|_| JsError::type_error("Symbol name contains interior NUL byte"))?;

            let ptr_opt = {
                let guard = library.lock().unwrap();
                let lib_ref = guard.as_ref().unwrap();
                unsafe {
                    lib_ref
                        .get::<*const c_void>(c_name.as_bytes_with_nul())
                        .ok()
                        .map(|sym| *sym as usize)
                }
            };

            let Some(ptr_addr) = ptr_opt else {
                if ff.optional {
                    let prop_key =
                        PropertyKey::from_string(agent, sym_name.to_owned(), gc.nogc()).unbind();
                    let _ = scoped_symbols
                        .get(agent)
                        .internal_define_own_property(
                            agent,
                            prop_key,
                            nova_vm::ecmascript::PropertyDescriptor {
                                value: Some(Value::Null),
                                writable: Some(false),
                                enumerable: Some(true),
                                configurable: Some(true),
                                ..Default::default()
                            },
                            gc.reborrow(),
                        )
                        .unbind();
                    continue;
                }
                return Err(JsError::error(format!(
                    "Failed to register symbol '{lookup_name}' in '{filename}'"
                )));
            };

            let arity = ff.parameters.len() as u32;
            let invoker = SymbolInvoker {
                library: Arc::clone(&library),
                ptr: ptr_addr,
                definition: ff,
            };
            let callable = create_closure(
                agent,
                "ffi_symbol",
                arity,
                invoke_symbol_closure,
                invoker,
                gc,
            )
            .map_err(|e| JsError::error(e.to_string()))?;

            let prop_key = PropertyKey::from_string(agent, sym_name.to_owned(), gc.nogc()).unbind();
            let _ = scoped_symbols
                .get(agent)
                .internal_define_own_property(
                    agent,
                    prop_key,
                    nova_vm::ecmascript::PropertyDescriptor {
                        value: Some(callable),
                        writable: Some(false),
                        enumerable: Some(true),
                        configurable: Some(true),
                        ..Default::default()
                    },
                    gc.reborrow(),
                )
                .unbind();
        }

        let lib_obj = DynamicLibrary { library }.into_embedder_object(agent, gc);
        let symbols_val = Value::from(scoped_symbols.get(agent)).unbind();
        define_value_property(agent, lib_obj.into(), "symbols", symbols_val, true, gc)
            .map_err(|e| JsError::error(e.to_string()))?;
        Ok(Value::from(lib_obj))
    }
}

#[derive(Default)]
pub struct FfiExt;

impl FfiExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        ffi_module::new_extension()
    }
}
