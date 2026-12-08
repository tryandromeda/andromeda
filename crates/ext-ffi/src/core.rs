// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use libffi::middle;
use std::os::raw::c_void;

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub enum NativeType {
    Void,
    Bool,
    U8,
    I8,
    U16,
    I16,
    U32,
    I32,
    U64,
    I64,
    USize,
    ISize,
    F32,
    F64,
    Pointer,
    Buffer,
    Function(Box<CallbackDefinition>),
    Struct(Box<StructDefinition>),
}

impl NativeType {
    pub fn from_string(s: &str) -> Option<Self> {
        match s {
            "void" => Some(NativeType::Void),
            "bool" => Some(NativeType::Bool),
            "u8" => Some(NativeType::U8),
            "i8" => Some(NativeType::I8),
            "u16" => Some(NativeType::U16),
            "i16" => Some(NativeType::I16),
            "u32" => Some(NativeType::U32),
            "i32" => Some(NativeType::I32),
            "u64" => Some(NativeType::U64),
            "i64" => Some(NativeType::I64),
            "usize" => Some(NativeType::USize),
            "isize" => Some(NativeType::ISize),
            "f32" => Some(NativeType::F32),
            "f64" => Some(NativeType::F64),
            "pointer" => Some(NativeType::Pointer),
            "buffer" => Some(NativeType::Buffer),
            _ => None,
        }
    }

    pub fn to_ffi_type(&self) -> middle::Type {
        match self {
            NativeType::Void => middle::Type::void(),
            NativeType::Bool => middle::Type::u8(),
            NativeType::U8 => middle::Type::u8(),
            NativeType::I8 => middle::Type::i8(),
            NativeType::U16 => middle::Type::u16(),
            NativeType::I16 => middle::Type::i16(),
            NativeType::U32 => middle::Type::u32(),
            NativeType::I32 => middle::Type::i32(),
            NativeType::U64 => middle::Type::u64(),
            NativeType::I64 => middle::Type::i64(),
            NativeType::USize => middle::Type::usize(),
            NativeType::ISize => middle::Type::isize(),
            NativeType::F32 => middle::Type::f32(),
            NativeType::F64 => middle::Type::f64(),
            NativeType::Pointer => middle::Type::pointer(),
            NativeType::Buffer => middle::Type::pointer(),
            NativeType::Function(_) => middle::Type::pointer(),
            NativeType::Struct(_) => middle::Type::pointer(),
        }
    }
}

/// Intermediate format for translating between NativeType and Nova VM values.
#[repr(C)]
#[derive(Clone, Copy)]
pub union NativeValue {
    pub void_value: (),
    pub bool_value: bool,
    pub u8_value: u8,
    pub i8_value: i8,
    pub u16_value: u16,
    pub i16_value: i16,
    pub u32_value: u32,
    pub i32_value: i32,
    pub u64_value: u64,
    pub i64_value: i64,
    pub usize_value: usize,
    pub isize_value: isize,
    pub f32_value: f32,
    pub f64_value: f64,
    pub pointer: *mut c_void,
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct CallbackDefinition {
    pub parameters: Vec<NativeType>,
    pub result: Box<NativeType>,
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct StructDefinition {
    pub fields: Vec<NativeType>,
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct ForeignFunction {
    pub name: Option<String>,
    pub parameters: Vec<NativeType>,
    pub result: NativeType,
    pub nonblocking: bool,
    pub optional: bool,
}

// Native values contain only ABI scalars and unowned addresses.
unsafe impl Send for NativeValue {}

impl NativeValue {
    pub fn zero() -> Self {
        unsafe { std::mem::zeroed() }
    }
}
