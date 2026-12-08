use std::{
    ffi::c_void,
    sync::atomic::{AtomicI32, Ordering},
    time::Duration,
};

macro_rules! scalar {
    ($name:ident, $kind:ty) => {
        #[no_mangle]
        pub extern "C" fn $name(callback: extern "C" fn($kind) -> $kind, value: $kind) -> $kind {
            callback(value)
        }
    };
}

scalar!(call_bool, bool);
scalar!(call_u8, u8);
scalar!(call_i8, i8);
scalar!(call_u16, u16);
scalar!(call_i16, i16);
scalar!(call_u32, u32);
scalar!(call_i32, i32);
scalar!(call_u64, u64);
scalar!(call_i64, i64);
scalar!(call_usize, usize);
scalar!(call_isize, isize);
scalar!(call_f32, f32);
scalar!(call_f64, f64);
scalar!(call_pointer, *mut c_void);

static LAST_RESULT: AtomicI32 = AtomicI32::new(0);

#[no_mangle]
pub extern "C" fn add_i32(left: i32, right: i32) -> i32 {
    left + right
}

#[no_mangle]
pub extern "C" fn call_i32_record(callback: extern "C" fn(i32) -> i32, value: i32) -> i32 {
    let result = callback(value);
    LAST_RESULT.store(result, Ordering::SeqCst);
    result
}

#[no_mangle]
pub extern "C" fn get_last_result() -> i32 {
    LAST_RESULT.load(Ordering::SeqCst)
}

#[no_mangle]
pub extern "C" fn call_void(callback: extern "C" fn(*mut c_void), data: *mut c_void) {
    callback(data);
}

#[no_mangle]
pub extern "C" fn call_i32_delayed(callback: extern "C" fn(i32) -> i32, value: i32) -> i32 {
    std::thread::sleep(Duration::from_millis(40));
    callback(value)
}

#[no_mangle]
pub unsafe extern "C" fn increment_buffer(
    bytes: *mut u8,
    length: usize,
    callback: extern "C" fn(u32) -> u32,
) {
    let increment = callback(7) as u8;
    for index in 0..length {
        *bytes.add(index) = (*bytes.add(index)).wrapping_add(increment);
    }
}

#[no_mangle]
pub extern "C" fn call_i32_thread(callback: extern "C" fn(i32) -> i32, value: i32) -> i32 {
    std::thread::spawn(move || callback(value)).join().unwrap()
}

#[no_mangle]
pub unsafe extern "C" fn alias_buffers(left: *mut u8, right: *mut u8) -> bool {
    *left.add(1) = 77;
    *right == 77
}

#[no_mangle]
pub unsafe extern "C" fn interior_pointer(bytes: *mut u8) -> *mut u8 {
    bytes.add(1)
}

#[no_mangle]
pub extern "C" fn threaded_record(callback: extern "C" fn(i32) -> i32, value: i32) -> i32 {
    let result = std::thread::spawn(move || callback(value)).join().unwrap();
    LAST_RESULT.store(result, Ordering::SeqCst);
    result
}
