// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Andromeda reference CLI.

pub mod config;
pub mod error;
mod loader;
mod profile;
pub mod repl;
pub mod run;
pub mod styles;

// Re-export error types for convenience
pub use error::{CliError, CliResult, IntoCliResult};

// Keep old names for backwards compatibility
#[doc(hidden)]
#[deprecated(since = "0.2.0", note = "Use CliError instead")]
pub use error::CliError as AndromedaError;

#[doc(hidden)]
#[deprecated(since = "0.2.0", note = "Use CliResult instead")]
pub use error::CliResult as Result;
