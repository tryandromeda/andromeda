// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use andromeda_core::{Extension, ExtensionOp};
use nova_vm::{
    ecmascript::{Agent, ArgumentsList, ExceptionType, JsResult, SharedArrayBuffer, Value},
    engine::{Bindable, GcScope, NoGcScope},
};

#[cfg(target_os = "linux")]
use std::fs;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

// TODO Get the time origin from when the runtime starts
static TIME_ORIGIN: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();

#[derive(Default)]
pub struct WebExt;

impl WebExt {
    #[hotpath::measure]
    pub fn new_extension() -> Extension {
        Extension {
            name: "web",
            ops: vec![
                ExtensionOp::new("internal_btoa", Self::internal_btoa, 1, false),
                ExtensionOp::new("internal_atob", Self::internal_atob, 1, false),
                ExtensionOp::new("internal_text_encode", Self::internal_text_encode, 1, false),
                ExtensionOp::new("internal_text_decode", Self::internal_text_decode, 3, false),
                ExtensionOp::new(
                    "internal_text_encode_into",
                    Self::internal_text_encode_into,
                    2,
                    false,
                ),
                ExtensionOp::new(
                    "internal_performance_now",
                    Self::internal_performance_now,
                    0,
                    false,
                ),
                ExtensionOp::new(
                    "internal_performance_time_origin",
                    Self::internal_performance_time_origin,
                    0,
                    false,
                ),
                ExtensionOp::new(
                    "internal_navigator_user_agent",
                    Self::internal_navigator_user_agent,
                    0,
                    false,
                ),
                ExtensionOp::new(
                    "internal_battery_info",
                    Self::internal_battery_info,
                    0,
                    false,
                ),
                ExtensionOp::new(
                    "op_structured_clone_new_sab",
                    Self::op_structured_clone_new_sab,
                    1,
                    false,
                ),
            ],
            storage: None,
            files: vec![
                include_str!("./event.ts"),
                include_str!("./dom_exception.ts"),
                include_str!("./text_encoding.ts"),
                include_str!("./performance.ts"),
                include_str!("./queue_microtask.ts"),
                include_str!("./structured_clone.ts"),
                include_str!("./navigator.ts"),
                include_str!("./battery.ts"),
            ],
        }
    }

    /// Mint a new SharedArrayBuffer object sharing the data block of the
    /// SharedArrayBuffer passed as the first argument.
    pub fn op_structured_clone_new_sab<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let gc = gc.into_nogc();
        match args.get(0) {
            Value::SharedArrayBuffer(sab) => {
                let block = sab.get_data_block(agent).clone();
                let new_sab = SharedArrayBuffer::new_from_data_block(agent, block, gc);
                Ok(Value::SharedArrayBuffer(new_sab).unbind())
            }
            _ => Err(agent
                .throw_exception(
                    ExceptionType::TypeError,
                    "op_structured_clone_new_sab expects a SharedArrayBuffer".to_string(),
                    gc,
                )
                .unbind()),
        }
    }

    pub fn internal_btoa<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let input = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
        let rust_string = input
            .as_str(agent)
            .expect("String is not valid UTF-8")
            .to_string();
        let gc = gc.into_nogc();
        let mut bytes = Vec::with_capacity(rust_string.chars().count());
        for c in rust_string.chars() {
            let cp = c as u32;
            if cp > 0xFF {
                // TODO Use InvalidCharacterError for compatibility with the HTML atob algorithm.
                return Err(agent.throw_exception(ExceptionType::Error, format!(
                    "InvalidCharacterError: The string to be encoded contains characters outside of the Latin1 range. Found: '{c}'"
                ), gc).unbind());
            }
            bytes.push(cp as u8);
        }
        Ok(Self::forgiving_base64_encode(agent, &bytes, gc))
    }

    pub fn internal_atob<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let input = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
        let rust_string = input
            .as_str(agent)
            .expect("String is not valid UTF-8")
            .to_string();
        let gc = gc.into_nogc();
        for c in rust_string.chars() {
            if c as u32 > 0xFF {
                // TODO Use InvalidCharacterError for compatibility with the HTML atob algorithm.
                return Err(agent.throw_exception(ExceptionType::Error, format!(
                    "InvalidCharacterError: The string to be encoded contains characters outside of the Latin1 range. Found: '{c}'"
                ), gc).unbind());
            }
        }
        let mut bytes = rust_string.into_bytes();
        let decoded_len_value = Self::forgiving_base64_decode_inplace(agent, &mut bytes, gc)?;
        Ok(decoded_len_value)
    }

    /// See <https://infra.spec.whatwg.org/#forgiving-base64>
    pub fn forgiving_base64_encode(
        agent: &mut Agent,
        s: &[u8],
        gc: NoGcScope<'_, '_>,
    ) -> Value<'static> {
        let encoded_str = base64_simd::STANDARD.encode_to_string(s);
        Value::from_string(agent, encoded_str, gc).unbind()
    }

    /// See <https://infra.spec.whatwg.org/#forgiving-base64>
    fn forgiving_base64_decode_inplace(
        agent: &mut Agent,
        input: &mut [u8],
        gc: NoGcScope<'_, '_>,
    ) -> JsResult<'static, Value<'static>> {
        let decoded_bytes =
            match base64_simd::forgiving_decode_inplace(input) {
                Ok(decoded) => decoded,
                Err(_) => {
                    return Err(agent.throw_exception_with_static_message(
                    ExceptionType::Error,
                    "InvalidCharacterError: The string to be decoded is not correctly encoded.",
                    gc,
                ).unbind());
                }
            };
        let decoded_string: String = decoded_bytes.iter().map(|&b| b as char).collect();
        Ok(Value::from_string(agent, decoded_string, gc).unbind())
    }

    pub fn internal_text_encode<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let input = args.get(0).to_string(agent, gc.reborrow()).unbind()?;
        let rust_string = input
            .as_str(agent)
            .expect("String is not valid UTF-8")
            .to_string();
        let gc = gc.into_nogc();

        // TextEncoder always uses UTF-8 encoding
        let bytes = rust_string.as_bytes();

        let bytes_str = bytes
            .iter()
            .map(|b| b.to_string())
            .collect::<Vec<_>>()
            .join(",");

        Ok(Value::from_string(agent, bytes_str, gc).unbind())
    }
    pub fn internal_text_decode<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let bytes_arg = args.get(0);
        let encoding_arg = args.get(1);
        let fatal_arg = args.get(2);

        // Get encoding (default to "utf-8")
        let encoding = if encoding_arg.is_undefined() {
            "utf-8".to_string()
        } else {
            let enc_str = encoding_arg.to_string(agent, gc.reborrow()).unbind()?;
            enc_str
                .as_str(agent)
                .expect("String is not valid UTF-8")
                .to_string()
        };

        // Parse bytes from comma-separated string format
        let bytes_str = bytes_arg.to_string(agent, gc.reborrow()).unbind()?;
        let bytes_string = bytes_str
            .as_str(agent)
            .expect("String is not valid UTF-8")
            .to_string();

        let gc_no = gc.into_nogc();

        // Normalize encoding name
        let encoding = encoding.to_lowercase().replace('_', "-");

        let fatal = !fatal_arg.is_undefined() && !fatal_arg.is_null();

        let bytes: Vec<u8> = if bytes_string.is_empty() {
            Vec::new()
        } else {
            bytes_string
                .split(',')
                .filter_map(|s| s.trim().parse::<u8>().ok())
                .collect()
        };

        // Decode based on encoding
        let result_string = match encoding.as_str() {
            "utf-8" | "utf8" => {
                if fatal {
                    match std::str::from_utf8(&bytes) {
                        Ok(s) => s.to_string(),
                        Err(_) => {
                            return Err(agent
                                .throw_exception(
                                    ExceptionType::TypeError,
                                    "The encoded data was not valid UTF-8".to_string(),
                                    gc_no,
                                )
                                .unbind());
                        }
                    }
                } else {
                    String::from_utf8_lossy(&bytes).to_string()
                }
            }
            "utf-16le" | "utf-16" => {
                if !bytes.len().is_multiple_of(2) {
                    if fatal {
                        return Err(agent
                            .throw_exception(
                                ExceptionType::TypeError,
                                "The encoded data was not valid UTF-16LE".to_string(),
                                gc_no,
                            )
                            .unbind());
                    } else {
                        String::from_utf8_lossy(&bytes).to_string()
                    }
                } else {
                    let utf16_pairs: Vec<u16> = bytes
                        .as_chunks::<2>()
                        .0
                        .iter()
                        .map(|chunk| u16::from_le_bytes(*chunk))
                        .collect();

                    if fatal {
                        match String::from_utf16(&utf16_pairs) {
                            Ok(s) => s,
                            Err(_) => {
                                return Err(agent
                                    .throw_exception(
                                        ExceptionType::TypeError,
                                        "The encoded data was not valid UTF-16LE".to_string(),
                                        gc_no,
                                    )
                                    .unbind());
                            }
                        }
                    } else {
                        String::from_utf16_lossy(&utf16_pairs)
                    }
                }
            }
            "utf-16be" => {
                if !bytes.len().is_multiple_of(2) {
                    if fatal {
                        return Err(agent
                            .throw_exception(
                                ExceptionType::TypeError,
                                "The encoded data was not valid UTF-16BE".to_string(),
                                gc_no,
                            )
                            .unbind());
                    } else {
                        String::from_utf8_lossy(&bytes).to_string()
                    }
                } else {
                    let utf16_pairs: Vec<u16> = bytes
                        .as_chunks::<2>()
                        .0
                        .iter()
                        .map(|chunk| u16::from_be_bytes(*chunk))
                        .collect();

                    if fatal {
                        match String::from_utf16(&utf16_pairs) {
                            Ok(s) => s,
                            Err(_) => {
                                return Err(agent
                                    .throw_exception(
                                        ExceptionType::TypeError,
                                        "The encoded data was not valid UTF-16BE".to_string(),
                                        gc_no,
                                    )
                                    .unbind());
                            }
                        }
                    } else {
                        String::from_utf16_lossy(&utf16_pairs)
                    }
                }
            }
            "iso-8859-1" | "latin1" | "windows-1252" => bytes.iter().map(|&b| b as char).collect(),
            _ => {
                if fatal {
                    return Err(agent
                        .throw_exception(
                            ExceptionType::RangeError,
                            format!("The encoding '{encoding}' is not supported"),
                            gc_no,
                        )
                        .unbind());
                } else {
                    String::from_utf8_lossy(&bytes).to_string()
                }
            }
        };

        Ok(Value::from_string(agent, result_string, gc_no).unbind())
    }

    pub fn internal_text_encode_into<'gc>(
        agent: &mut Agent,
        _this: Value,
        args: ArgumentsList,
        mut gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let source_arg = args.get(0);
        let dest_arg = args.get(1);
        let dest_len_arg = args.get(2);

        let source_str = source_arg.to_string(agent, gc.reborrow()).unbind()?;
        let source_string = source_str
            .as_str(agent)
            .expect("String is not valid UTF-8")
            .to_string();

        let dest_str = dest_arg.to_string(agent, gc.reborrow()).unbind()?;
        let dest_string = dest_str
            .as_str(agent)
            .expect("String is not valid UTF-8")
            .to_string();

        let dest_len_number = dest_len_arg.to_number(agent, gc.reborrow()).unbind()?;
        let dest_len = dest_len_number.into_f64(agent) as usize;

        let gc_no = gc.into_nogc();

        // Parse existing destination bytes
        let mut dest_bytes: Vec<u8> = if dest_string.is_empty() {
            vec![0; dest_len]
        } else {
            let mut bytes: Vec<u8> = dest_string
                .split(',')
                .filter_map(|s| s.trim().parse::<u8>().ok())
                .collect();
            bytes.resize(dest_len, 0);
            bytes
        };
        let source_bytes = source_string.as_bytes();

        // Copy as much as fits
        let copy_len = std::cmp::min(source_bytes.len(), dest_bytes.len());
        dest_bytes[..copy_len].copy_from_slice(&source_bytes[..copy_len]);

        // Calculate how many characters were read (not bytes)
        // We need to find the boundary of complete UTF-8 characters that fit
        let mut chars_read = 0;
        let mut bytes_processed = 0;

        for ch in source_string.chars() {
            let char_bytes = ch.len_utf8();
            if bytes_processed + char_bytes <= copy_len {
                chars_read += 1;
                bytes_processed += char_bytes;
            } else {
                break;
            }
        }

        let result_bytes_str = dest_bytes
            .iter()
            .map(|b| b.to_string())
            .collect::<Vec<_>>()
            .join(",");

        let result = format!("{result_bytes_str}:{chars_read}:{bytes_processed}");

        Ok(Value::from_string(agent, result, gc_no).unbind())
    }

    pub fn internal_performance_now<'gc>(
        agent: &mut Agent,
        _this: Value,
        _args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let gc = gc.into_nogc();
        let origin = TIME_ORIGIN.get_or_init(Instant::now);

        let elapsed_ms = Self::elapsed_milliseconds(origin.elapsed());

        Ok(Value::from_f64(agent, elapsed_ms, gc).unbind())
    }

    fn elapsed_milliseconds(elapsed: Duration) -> f64 {
        elapsed.as_secs_f64() * 1000.0
    }

    pub fn internal_performance_time_origin<'gc>(
        agent: &mut Agent,
        _this: Value,
        _args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let gc = gc.into_nogc();
        static TIME_ORIGIN_UNIX: std::sync::OnceLock<f64> = std::sync::OnceLock::new();
        let origin_ms = *TIME_ORIGIN_UNIX.get_or_init(|| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs_f64()
                * 1000.0
        });
        Ok(Value::from_f64(agent, origin_ms, gc).unbind())
    }

    pub fn internal_navigator_user_agent<'gc>(
        agent: &mut Agent,
        _this: Value,
        _args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let gc = gc.into_nogc();
        let user_agent = format!(
            "Mozilla/5.0 ({}) AppleWebKit/537.36 (KHTML, like Gecko) Andromeda/1.0.0",
            Self::get_platform_string()
        );
        Ok(Value::from_string(agent, user_agent, gc).unbind())
    }

    pub fn internal_battery_info<'gc>(
        agent: &mut Agent,
        _this: Value,
        _args: ArgumentsList,
        gc: GcScope<'gc, '_>,
    ) -> JsResult<'gc, Value<'gc>> {
        let gc = gc.into_nogc();

        let battery_info = Self::get_battery_info();

        Ok(Value::from_string(agent, battery_info, gc).unbind())
    }

    fn get_battery_info() -> String {
        #[cfg(target_os = "macos")]
        {
            if let Ok(output) = std::process::Command::new("pmset")
                .args(["-g", "batt"])
                .output()
                && let Ok(output_str) = String::from_utf8(output.stdout)
            {
                return Self::parse_macos_battery_info(&output_str);
            }
        }

        #[cfg(target_os = "linux")]
        {
            if let Ok(battery_info) = Self::get_linux_battery_info() {
                return battery_info;
            }
        }

        #[cfg(target_os = "windows")]
        {
            // TODO Implement Windows battery info retrieval using WMI or Win32_Battery
        }

        r#"{"charging":false,"level":1.0,"chargingTime":null,"dischargingTime":null}"#.to_string()
    }

    #[cfg(target_os = "macos")]
    fn parse_macos_battery_info(output: &str) -> String {
        let mut charging = false;
        let mut level = 1.0;
        let mut charging_time: Option<f64> = None;
        let mut discharging_time: Option<f64> = None;

        for line in output.lines() {
            let line = line.trim();

            if line.contains("AC Power") {
                charging = true;
            } else if line.contains("Battery Power") {
                charging = false;
            }

            if let Some(percent_start) = line.find('%')
                && let Some(number_start) = line[..percent_start].rfind(char::is_numeric)
            {
                let mut start = number_start;
                while start > 0
                    && (line.chars().nth(start - 1).unwrap().is_numeric()
                        || line.chars().nth(start - 1).unwrap() == '.')
                {
                    start -= 1;
                }
                if let Ok(percent) = line[start..percent_start].parse::<f64>() {
                    level = percent / 100.0;
                }
            }

            if line.contains("remaining")
                && let Some(time_info) = Self::parse_time_remaining(line)
            {
                if charging {
                    charging_time = Some(time_info);
                } else {
                    discharging_time = Some(time_info);
                }
            }
        }

        format!(
            r#"{{"charging":{},"level":{},"chargingTime":{},"dischargingTime":{}}}"#,
            charging,
            level,
            charging_time.map_or("null".to_string(), |t| t.to_string()),
            discharging_time.map_or("null".to_string(), |t| t.to_string())
        )
    }

    #[cfg(target_os = "linux")]
    fn get_linux_battery_info() -> Result<String, std::io::Error> {
        let power_supply_path = "/sys/class/power_supply";
        let entries = fs::read_dir(power_supply_path)?;

        for entry in entries {
            let entry = entry?;
            let path = entry.path();

            if let Some(name) = path.file_name().and_then(|n| n.to_str())
                && name.starts_with("BAT")
            {
                return Self::read_linux_battery_info(&path);
            }
        }

        Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "No battery found",
        ))
    }

    #[cfg(target_os = "linux")]
    fn read_linux_battery_info(battery_path: &std::path::Path) -> Result<String, std::io::Error> {
        use std::fs;

        let status = fs::read_to_string(battery_path.join("status"))
            .unwrap_or_default()
            .trim()
            .to_string();
        let charging = status == "Charging";

        let capacity = fs::read_to_string(battery_path.join("capacity"))
            .unwrap_or_else(|_| "100".to_string())
            .trim()
            .parse::<f64>()
            .unwrap_or(100.0)
            / 100.0;

        let charging_time = if charging {
            fs::read_to_string(battery_path.join("time_to_full_now"))
                .ok()
                .and_then(|s| s.trim().parse::<f64>().ok())
                .map(|seconds| seconds / 3600.0)
        } else {
            None
        };

        let discharging_time = if !charging {
            fs::read_to_string(battery_path.join("time_to_empty_now"))
                .ok()
                .and_then(|s| s.trim().parse::<f64>().ok())
                .map(|seconds| seconds / 3600.0)
        } else {
            None
        };

        Ok(format!(
            r#"{{"charging":{},"level":{},"chargingTime":{},"dischargingTime":{}}}"#,
            charging,
            capacity,
            charging_time.map_or("null".to_string(), |t| t.to_string()),
            discharging_time.map_or("null".to_string(), |t| t.to_string())
        ))
    }

    #[cfg(target_os = "macos")]
    fn parse_time_remaining(line: &str) -> Option<f64> {
        if let Some(remaining_pos) = line.find("remaining") {
            let time_part = line[..remaining_pos].trim();

            if let Some(colon_pos) = time_part.rfind(':') {
                let _hours_part = &time_part[..colon_pos];
                let minutes_part = &time_part[colon_pos + 1..];

                let mut start = colon_pos;
                while start > 0 && time_part.chars().nth(start - 1).unwrap().is_numeric() {
                    start -= 1;
                }

                if let (Ok(hours), Ok(minutes)) = (
                    time_part[start..colon_pos].parse::<f64>(),
                    minutes_part.trim().parse::<f64>(),
                ) {
                    return Some(hours * 3600.0 + minutes * 60.0);
                }
            }
        }
        None
    }

    fn get_platform_string() -> &'static str {
        #[cfg(target_os = "windows")]
        {
            if cfg!(target_arch = "x86_64") {
                "Windows NT 10.0; Win64; x64"
            } else if cfg!(target_arch = "aarch64") {
                "Windows NT 10.0; ARM64"
            } else {
                "Windows NT 10.0"
            }
        }
        #[cfg(target_os = "macos")]
        {
            // For web compatibility, we always report as Intel Mac regardless of actual architecture
            "Macintosh; Intel Mac OS X 10_15_7"
        }
        #[cfg(target_os = "linux")]
        {
            if cfg!(target_arch = "x86_64") {
                "X11; Linux x86_64"
            } else if cfg!(target_arch = "aarch64") {
                "X11; Linux aarch64"
            } else {
                "X11; Linux"
            }
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
        {
            "Unknown"
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::ext::web::WebExt;
    use std::time::Duration;

    #[test]
    fn performance_clock_counts_subseconds_once() {
        assert_eq!(WebExt::elapsed_milliseconds(Duration::ZERO), 0.0);
        assert_eq!(
            WebExt::elapsed_milliseconds(Duration::from_millis(125)),
            125.0
        );
        assert_eq!(
            WebExt::elapsed_milliseconds(Duration::from_millis(1250)),
            1250.0
        );
    }

    #[test]
    fn performance_clock_is_monotonic_across_second_boundaries() {
        for seconds in 1..=3 {
            let boundary = Duration::from_secs(seconds);
            let before = boundary - Duration::from_nanos(1);
            let after = boundary + Duration::from_nanos(1);
            assert!(WebExt::elapsed_milliseconds(before) < WebExt::elapsed_milliseconds(boundary));
            assert!(WebExt::elapsed_milliseconds(boundary) < WebExt::elapsed_milliseconds(after));
        }
    }
}
