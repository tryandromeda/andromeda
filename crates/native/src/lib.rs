// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

pub mod class;
pub mod convert;
pub mod module;
pub mod object;
mod storage;
pub use storage::storage_directory;

pub use andromeda_native_macros::{native_class, native_fn, native_interface, native_module};
pub use class::{JsClassInstance, NativeClass, PrototypeSlot};
pub use convert::{
    FromJsValue, JsBigInt, JsError, JsSignedBigInt, ToJsValue, from_webidl_i32,
    from_webidl_optional, from_webidl_optional_i32, from_webidl_optional_u32, from_webidl_u32,
};
pub use module::NativeModuleBuilder;
pub use object::{
    create_class_objects, create_closure, define_accessor, define_method, define_symbol_method,
    define_value_property, finish_webidl_class,
};

pub mod prelude {
    pub use crate::{
        FromJsValue, JsBigInt, JsClassInstance, JsError, JsSignedBigInt, NativeClass,
        NativeModuleBuilder, ToJsValue, native_class, native_fn, native_interface, native_module,
    };
}
