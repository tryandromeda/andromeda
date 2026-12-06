// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Error kinds shared by the filesystem and socket modules.

use std::io::{Error, ErrorKind};

use andromeda_core::ExtensionModule;

pub const FILESYSTEM_SOURCE: &str = include_str!("fs.ts");

pub const IO_MODULE: ExtensionModule =
    ExtensionModule::new("andromeda-internal:io", include_str!("./io.ts"));

/// The JavaScript error class name for an I/O error.
pub fn error_kind_name(error: &Error) -> &'static str {
    #[cfg(unix)]
    if let Some(code) = error.raw_os_error() {
        // ErrorKind::FilesystemLoop isn't stable yet.
        if code == libc_codes::ELOOP {
            return "FilesystemLoop";
        }
    }
    match error.kind() {
        ErrorKind::NotFound => "NotFound",
        ErrorKind::PermissionDenied => "PermissionDenied",
        ErrorKind::ConnectionRefused => "ConnectionRefused",
        ErrorKind::ConnectionReset => "ConnectionReset",
        ErrorKind::ConnectionAborted => "ConnectionAborted",
        ErrorKind::NotConnected => "NotConnected",
        ErrorKind::AddrInUse => "AddrInUse",
        ErrorKind::AddrNotAvailable => "AddrNotAvailable",
        ErrorKind::BrokenPipe => "BrokenPipe",
        ErrorKind::AlreadyExists => "AlreadyExists",
        ErrorKind::WouldBlock => "WouldBlock",
        ErrorKind::InvalidData => "InvalidData",
        ErrorKind::TimedOut => "TimedOut",
        ErrorKind::Interrupted => "Interrupted",
        ErrorKind::WriteZero => "WriteZero",
        ErrorKind::UnexpectedEof => "UnexpectedEof",
        ErrorKind::IsADirectory => "IsADirectory",
        ErrorKind::NotADirectory => "NotADirectory",
        ErrorKind::NetworkUnreachable => "NetworkUnreachable",
        ErrorKind::ResourceBusy => "Busy",
        ErrorKind::Unsupported => "NotSupported",
        _ => "Error",
    }
}

/// `"<Kind>: <message>, <context>"`, e.g. `"NotFound: No such file or directory (os error 2), stat '/nope'"`.
pub fn io_error_message(error: &Error, context: &str) -> String {
    format!("{}: {error}, {context}", error_kind_name(error))
}

#[cfg(unix)]
mod libc_codes {
    // Stable POSIX value on Linux and macOS, to avoid a libc dependency
    #[cfg(target_os = "linux")]
    pub const ELOOP: i32 = 40;
    #[cfg(not(target_os = "linux"))]
    pub const ELOOP: i32 = 62;
}
