// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use nova_vm::{
    ecmascript::{
        Agent, Array, BigInt, EmbedderObject, ExceptionType, InternalMethods,
        JsError as NovaJsError, JsResult, Number, Object, PropertyDescriptor, PropertyKey, Value,
    },
    engine::{Bindable, GcScope, Scopable},
};

/// Error returned by native Rust functions and mapped to a JS exception.
#[derive(Debug, Clone)]
pub struct JsError {
    pub kind: ExceptionType,
    pub message: String,
    pub value: Option<Value<'static>>,
}

impl JsError {
    pub fn error(message: impl Into<String>) -> Self {
        Self {
            kind: ExceptionType::Error,
            message: message.into(),
            value: None,
        }
    }

    pub fn type_error(message: impl Into<String>) -> Self {
        Self {
            kind: ExceptionType::TypeError,
            message: message.into(),
            value: None,
        }
    }

    pub fn range_error(message: impl Into<String>) -> Self {
        Self {
            kind: ExceptionType::RangeError,
            message: message.into(),
            value: None,
        }
    }

    pub fn syntax_error(message: impl Into<String>) -> Self {
        Self {
            kind: ExceptionType::SyntaxError,
            message: message.into(),
            value: None,
        }
    }

    pub fn value(val: Value<'static>) -> Self {
        Self {
            kind: ExceptionType::Error,
            message: String::new(),
            value: Some(val),
        }
    }

    pub fn throw<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> NovaJsError<'gc> {
        if let Some(val) = self.value {
            return NovaJsError::new(val.bind(gc.into_nogc()));
        }
        agent.throw_exception(self.kind, self.message, gc.into_nogc())
    }
}

impl From<String> for JsError {
    fn from(message: String) -> Self {
        Self::error(message)
    }
}

impl From<&str> for JsError {
    fn from(message: &str) -> Self {
        Self::error(message)
    }
}

/// Wrapper for converting between Rust integers and JavaScript BigInt values.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct JsBigInt(pub u64);

/// Wrapper for converting between Rust signed 64-bit integers and JavaScript BigInt values.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct JsSignedBigInt(pub i64);

/// Extract a Rust value from a Nova VM Value.
pub trait FromJsValue: Sized {
    fn from_js<'gc>(agent: &mut Agent, value: Value, gc: GcScope<'gc, '_>) -> JsResult<'gc, Self>;
}

/// Convert a Rust value into a Nova VM Value.
pub trait ToJsValue {
    fn to_js<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>>;
}

pub fn from_webidl_optional<'gc, T: FromJsValue>(
    agent: &mut Agent,
    value: Value,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Option<T>> {
    if value.is_undefined() {
        Ok(None)
    } else {
        T::from_js(agent, value, gc).map(Some)
    }
}

pub fn from_webidl_u32<'gc>(
    agent: &mut Agent,
    value: Value,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, u32> {
    let number = f64::from_js(agent, value, gc)?;
    Ok(if number.is_finite() {
        number.trunc().rem_euclid(4294967296.0) as u32
    } else {
        0
    })
}

pub fn from_webidl_i32<'gc>(
    agent: &mut Agent,
    value: Value,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, i32> {
    from_webidl_u32(agent, value, gc).map(|value| value as i32)
}

pub fn from_webidl_optional_u32<'gc>(
    agent: &mut Agent,
    value: Value,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Option<u32>> {
    if value.is_undefined() {
        Ok(None)
    } else {
        from_webidl_u32(agent, value, gc).map(Some)
    }
}

pub fn from_webidl_optional_i32<'gc>(
    agent: &mut Agent,
    value: Value,
    gc: GcScope<'gc, '_>,
) -> JsResult<'gc, Option<i32>> {
    if value.is_undefined() {
        Ok(None)
    } else {
        from_webidl_i32(agent, value, gc).map(Some)
    }
}

impl FromJsValue for Value<'static> {
    fn from_js<'gc>(
        _agent: &mut Agent,
        value: Value,
        _gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Self> {
        Ok(value.unbind())
    }
}

impl ToJsValue for Value<'static> {
    fn to_js<'gc>(self, _agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        Ok(self.bind(gc.into_nogc()))
    }
}

impl FromJsValue for Object<'static> {
    fn from_js<'gc>(agent: &mut Agent, value: Value, gc: GcScope<'gc, '_>) -> JsResult<'gc, Self> {
        match Object::try_from(value) {
            Ok(obj) => Ok(obj.unbind()),
            Err(_) => Err(agent.throw_exception_with_static_message(
                ExceptionType::TypeError,
                "Expected an object",
                gc.into_nogc(),
            )),
        }
    }
}

impl ToJsValue for Object<'static> {
    fn to_js<'gc>(self, _agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        Ok(Value::from(self).bind(gc.into_nogc()))
    }
}

impl ToJsValue for EmbedderObject<'static> {
    fn to_js<'gc>(self, _agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        Ok(Value::from(self).bind(gc.into_nogc()))
    }
}

impl ToJsValue for () {
    fn to_js<'gc>(self, _agent: &mut Agent, _gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        Ok(Value::Undefined)
    }
}

impl FromJsValue for bool {
    fn from_js<'gc>(agent: &mut Agent, value: Value, _gc: GcScope<'gc, '_>) -> JsResult<'gc, Self> {
        let truthy = match value {
            Value::Undefined | Value::Null => false,
            Value::Boolean(b) => b,
            Value::Integer(n) => n.into_i64() != 0,
            Value::SmallF64(n) => {
                let f = n.into_f64();
                f != 0.0 && !f.is_nan()
            }
            Value::Number(n) => {
                let f = Number::from(n).into_f64(agent);
                f != 0.0 && !f.is_nan()
            }
            Value::SmallString(s) => !s.is_empty(),
            Value::String(s) => !nova_vm::ecmascript::String::from(s)
                .to_string_lossy(agent)
                .is_empty(),
            Value::SmallBigInt(b) => b.into_i64() != 0,
            _ => true,
        };
        Ok(truthy)
    }
}

impl ToJsValue for bool {
    fn to_js<'gc>(self, _agent: &mut Agent, _gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        Ok(Value::Boolean(self))
    }
}

impl FromJsValue for String {
    fn from_js<'gc>(
        agent: &mut Agent,
        value: Value,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Self> {
        let s = value.to_string(agent, gc.reborrow()).unbind()?;
        Ok(s.to_string_lossy(agent).into_owned())
    }
}

impl ToJsValue for String {
    fn to_js<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        Ok(Value::from_string(agent, self, gc.into_nogc()))
    }
}

impl ToJsValue for &'static str {
    fn to_js<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        Ok(Value::from_static_str(agent, self, gc.into_nogc()))
    }
}

impl FromJsValue for f64 {
    fn from_js<'gc>(
        agent: &mut Agent,
        value: Value,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Self> {
        value
            .to_number(agent, gc.reborrow())
            .unbind()
            .map(|n| n.into_f64(agent))
    }
}

impl ToJsValue for f64 {
    fn to_js<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        Ok(Value::from_f64(agent, self, gc.into_nogc()))
    }
}

impl FromJsValue for f32 {
    fn from_js<'gc>(agent: &mut Agent, value: Value, gc: GcScope<'gc, '_>) -> JsResult<'gc, Self> {
        Ok(f64::from_js(agent, value, gc)? as f32)
    }
}

impl ToJsValue for f32 {
    fn to_js<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        Ok(Value::from_f64(agent, self as f64, gc.into_nogc()))
    }
}

macro_rules! impl_small_int {
    ($($ty:ty),*) => {
        $(
            impl FromJsValue for $ty {
                fn from_js<'gc>(
                    agent: &mut Agent,
                    value: Value,
                    gc: GcScope<'gc, '_>,
                ) -> JsResult<'gc, Self> {
                    Ok(f64::from_js(agent, value, gc)? as $ty)
                }
            }

            impl ToJsValue for $ty {
                fn to_js<'gc>(
                    self,
                    agent: &mut Agent,
                    gc: GcScope<'gc, '_>,
                ) -> JsResult<'gc, Value<'gc>> {
                    Ok(Value::from(Number::from_i64(agent, self as i64, gc.into_nogc())))
                }
            }
        )*
    };
}

impl_small_int!(i8, i16, i32, u8, u16, u32);

impl FromJsValue for u64 {
    fn from_js<'gc>(
        agent: &mut Agent,
        value: Value,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Self> {
        match value {
            Value::SmallBigInt(b) => Ok(b.into_i64() as u64),
            Value::BigInt(_) => {
                let s = value.to_string(agent, gc.reborrow()).unbind()?;
                let text = s.to_string_lossy(agent);
                text.parse::<u64>()
                    .or_else(|_| text.parse::<i64>().map(|v| v as u64))
                    .map_err(|_| {
                        agent.throw_exception_with_static_message(
                            ExceptionType::RangeError,
                            "BigInt value out of u64 range",
                            gc.into_nogc(),
                        )
                    })
            }
            other => Ok(f64::from_js(agent, other, gc)? as u64),
        }
    }
}

impl ToJsValue for u64 {
    fn to_js<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        Ok(Value::from(BigInt::from_u64(agent, self)).bind(gc.into_nogc()))
    }
}

impl FromJsValue for i64 {
    fn from_js<'gc>(
        agent: &mut Agent,
        value: Value,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Self> {
        match value {
            Value::SmallBigInt(b) => Ok(b.into_i64()),
            Value::BigInt(_) => {
                let s = value.to_string(agent, gc.reborrow()).unbind()?;
                let text = s.to_string_lossy(agent);
                text.parse::<i64>().map_err(|_| {
                    agent.throw_exception_with_static_message(
                        ExceptionType::RangeError,
                        "BigInt value out of i64 range",
                        gc.into_nogc(),
                    )
                })
            }
            other => Ok(f64::from_js(agent, other, gc)? as i64),
        }
    }
}

impl ToJsValue for i64 {
    fn to_js<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        Ok(Value::from(BigInt::from_i64(agent, self)).bind(gc.into_nogc()))
    }
}

impl FromJsValue for usize {
    fn from_js<'gc>(agent: &mut Agent, value: Value, gc: GcScope<'gc, '_>) -> JsResult<'gc, Self> {
        Ok(u64::from_js(agent, value, gc)? as usize)
    }
}

impl ToJsValue for usize {
    fn to_js<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        (self as u64).to_js(agent, gc)
    }
}

impl FromJsValue for isize {
    fn from_js<'gc>(agent: &mut Agent, value: Value, gc: GcScope<'gc, '_>) -> JsResult<'gc, Self> {
        Ok(i64::from_js(agent, value, gc)? as isize)
    }
}

impl ToJsValue for isize {
    fn to_js<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        (self as i64).to_js(agent, gc)
    }
}

impl FromJsValue for JsBigInt {
    fn from_js<'gc>(agent: &mut Agent, value: Value, gc: GcScope<'gc, '_>) -> JsResult<'gc, Self> {
        Ok(Self(u64::from_js(agent, value, gc)?))
    }
}

impl ToJsValue for JsBigInt {
    fn to_js<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        self.0.to_js(agent, gc)
    }
}

impl FromJsValue for JsSignedBigInt {
    fn from_js<'gc>(agent: &mut Agent, value: Value, gc: GcScope<'gc, '_>) -> JsResult<'gc, Self> {
        Ok(Self(i64::from_js(agent, value, gc)?))
    }
}

impl ToJsValue for JsSignedBigInt {
    fn to_js<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        self.0.to_js(agent, gc)
    }
}

impl<T: FromJsValue> FromJsValue for Option<T> {
    fn from_js<'gc>(agent: &mut Agent, value: Value, gc: GcScope<'gc, '_>) -> JsResult<'gc, Self> {
        if value.is_undefined() || value.is_null() {
            Ok(None)
        } else {
            Ok(Some(T::from_js(agent, value, gc)?))
        }
    }
}

impl<T: ToJsValue> ToJsValue for Option<T> {
    fn to_js<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        match self {
            Some(value) => value.to_js(agent, gc),
            None => Ok(Value::Null),
        }
    }
}

impl<T: ToJsValue> ToJsValue for Result<T, JsError> {
    fn to_js<'gc>(self, agent: &mut Agent, gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        match self {
            Ok(value) => value.to_js(agent, gc),
            Err(error) => Err(error.throw(agent, gc)),
        }
    }
}

impl<T: ToJsValue> ToJsValue for Vec<T> {
    fn to_js<'gc>(self, agent: &mut Agent, mut gc: GcScope<'gc, '_>) -> JsResult<'gc, Value<'gc>> {
        let array = Array::from_slice(agent, &[], gc.nogc()).scope(agent, gc.nogc());
        for (idx, item) in self.into_iter().enumerate() {
            let value = item.to_js(agent, gc.reborrow()).unbind()?;
            let key = PropertyKey::Integer((idx as u32).into());
            let obj: Object = array.get(agent).into();
            obj.internal_define_own_property(
                agent,
                key,
                PropertyDescriptor {
                    value: Some(value),
                    writable: Some(true),
                    enumerable: Some(true),
                    configurable: Some(true),
                    ..Default::default()
                },
                gc.reborrow(),
            )
            .unbind()?;
        }
        Ok(Value::from(array.get(agent)).bind(gc.into_nogc()))
    }
}
