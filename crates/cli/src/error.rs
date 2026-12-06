// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#![allow(clippy::result_large_err)]
#![allow(unused_assignments)]

use andromeda_core::RuntimeError;
use miette::{Diagnostic, NamedSource, SourceSpan};
use oxc_diagnostics::OxcDiagnostic;
use std::path::PathBuf;
use thiserror::Error;

/// Comprehensive error types for the Andromeda CLI.
///
/// These errors are designed for user-facing CLI interactions and provide
/// helpful messages and diagnostics for common CLI operations.
#[derive(Error, Diagnostic, Debug)]
#[allow(clippy::result_large_err)]
pub enum CliError {
    #[error(transparent)]
    #[diagnostic(transparent)]
    Core(#[from] Box<RuntimeError>),

    #[error("File not found: {}", path.display())]
    #[diagnostic(
        code(andromeda::cli::file_not_found),
        help("Make sure the file exists and you have permission to read it.")
    )]
    FileNotFound {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("Failed to read file: {}", path.display())]
    #[diagnostic(
        code(andromeda::cli::file_read_error),
        help("Check file permissions and ensure the file is not corrupted.")
    )]
    FileReadError {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("Parsing failed in {file_path}")]
    #[diagnostic(
        code(andromeda::cli::parse_error),
        help("Check for missing semicolons, brackets, or quotes.")
    )]
    ParseError {
        diagnostics: Vec<OxcDiagnostic>,
        file_path: String,
        #[source_code]
        source_code: NamedSource<String>,
        error_spans: Vec<miette::SourceSpan>,
    },

    #[error("{message}")]
    #[diagnostic(code(andromeda::cli::runtime_error))]
    RuntimeError {
        message: String,
        file_path: Option<String>,
        line: Option<u32>,
        column: Option<u32>,
        #[source_code]
        source_code: Option<NamedSource<String>>,
        #[label("error occurred here")]
        error_span: Option<SourceSpan>,
    },

    #[error("REPL error: {message}")]
    #[diagnostic(
        code(andromeda::cli::repl_error),
        help("Try typing 'help' for available commands")
    )]
    ReplError {
        message: String,
        #[source]
        source: Option<Box<dyn std::error::Error + Send + Sync>>,
    },

    #[error("Unsupported platform: {platform}")]
    #[diagnostic(
        code(andromeda::cli::unsupported_platform),
        help("Andromeda currently supports Windows, macOS, and Linux")
    )]
    UnsupportedPlatform { platform: String },

    #[error("Permission denied: {operation}")]
    #[diagnostic(
        code(andromeda::cli::permission_denied),
        help("Try running with appropriate permissions or check file ownership")
    )]
    PermissionDenied {
        operation: String,
        path: Option<PathBuf>,
        #[source]
        source: std::io::Error,
    },

    #[error("Invalid argument: {argument}")]
    #[diagnostic(
        code(andromeda::cli::invalid_argument),
        help("Use --help to see valid arguments and their formats")
    )]
    InvalidArgument {
        argument: String,
        expected: String,
        received: String,
    },

    #[error("Configuration error: {message}")]
    #[diagnostic(
        code(andromeda::cli::config_error),
        help("Check your configuration file format and values")
    )]
    ConfigError {
        message: String,
        config_path: Option<PathBuf>,
        #[source]
        source: Option<Box<dyn std::error::Error + Send + Sync>>,
    },

    #[error("Upgrade failed during {operation}: {message}")]
    #[diagnostic(
        code(andromeda::cli::upgrade_failed),
        help("Check network connectivity to github.com and that the release exists.")
    )]
    UpgradeError {
        operation: String,
        message: String,
        #[source]
        source: Option<Box<dyn std::error::Error + Send + Sync>>,
    },
}

impl CliError {
    /// Create a file not found error with context
    pub fn file_not_found(path: PathBuf, source: std::io::Error) -> Self {
        Self::FileNotFound { path, source }
    }

    /// Create a file read error with context
    pub fn file_read_error(path: PathBuf, source: std::io::Error) -> Self {
        Self::FileReadError { path, source }
    }

    /// Create a parse error from OXC diagnostics with enhanced styling
    pub fn parse_error(
        diagnostics: Vec<OxcDiagnostic>,
        file_path: String,
        source_content: String,
    ) -> Self {
        let source_code = NamedSource::new(file_path.clone(), source_content);
        let error_spans: Vec<miette::SourceSpan> = diagnostics
            .iter()
            .filter_map(|diagnostic| {
                diagnostic.labels.as_ref().and_then(|labels| {
                    labels
                        .first()
                        .map(|label| miette::SourceSpan::new(label.offset().into(), label.len()))
                })
            })
            .collect();

        Self::ParseError {
            diagnostics,
            file_path,
            source_code,
            error_spans,
        }
    }

    /// Create a runtime error with optional source location
    pub fn runtime_error(
        message: String,
        file_path: Option<String>,
        line: Option<u32>,
        column: Option<u32>,
        source_content: Option<String>,
    ) -> Self {
        let (source_code, error_span) = if let (Some(path), Some(content), Some(line), Some(col)) =
            (&file_path, source_content, line, column)
        {
            let source = NamedSource::new(path.clone(), content.clone());
            // Calculate the actual byte offset by scanning newlines in the source
            let span_start = content
                .lines()
                .take(line.saturating_sub(1) as usize)
                .map(|l| l.len() + 1) // +1 for the newline character
                .sum::<usize>()
                + col.saturating_sub(1) as usize;
            let span_start = span_start.min(content.len().saturating_sub(1));
            let span = SourceSpan::new(span_start.into(), 1);
            (Some(source), Some(span))
        } else {
            (None, None)
        };

        Self::RuntimeError {
            message,
            file_path,
            line,
            column,
            source_code,
            error_span,
        }
    }

    /// Create a simple runtime error with just a message. (used in the satellites)
    #[allow(dead_code)]
    pub fn runtime_error_simple(message: impl Into<String>) -> Self {
        Self::RuntimeError {
            message: message.into(),
            file_path: None,
            line: None,
            column: None,
            source_code: None,
            error_span: None,
        }
    }

    /// Create a REPL error
    pub fn repl_error(
        message: String,
        source: Option<impl std::error::Error + Send + Sync + 'static>,
    ) -> Self {
        Self::ReplError {
            message,
            source: source.map(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>),
        }
    }

    /// Create an unsupported platform error
    pub fn unsupported_platform(platform: String) -> Self {
        Self::UnsupportedPlatform { platform }
    }

    /// Create a permission denied error
    pub fn permission_denied(
        operation: String,
        path: Option<PathBuf>,
        source: std::io::Error,
    ) -> Self {
        Self::PermissionDenied {
            operation,
            path,
            source,
        }
    }

    /// Create an invalid argument error
    pub fn invalid_argument(argument: String, expected: String, received: String) -> Self {
        Self::InvalidArgument {
            argument,
            expected,
            received,
        }
    }

    /// Create a configuration error
    pub fn config_error(
        message: String,
        config_path: Option<PathBuf>,
        source: Option<impl std::error::Error + Send + Sync + 'static>,
    ) -> Self {
        Self::ConfigError {
            message,
            config_path,
            source: source.map(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>),
        }
    }

    /// Create an upgrade error
    pub fn upgrade_error(
        operation: impl Into<String>,
        message: impl Into<String>,
        source: Option<impl std::error::Error + Send + Sync + 'static>,
    ) -> Self {
        Self::UpgradeError {
            operation: operation.into(),
            message: message.into(),
            source: source.map(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>),
        }
    }
}

impl From<RuntimeError> for CliError {
    fn from(error: RuntimeError) -> Self {
        Self::Core(Box::new(error))
    }
}

/// Result type alias for CLI operations
pub type CliResult<T> = std::result::Result<T, CliError>;

/// Extension trait for converting `RuntimeResult` to `CliResult`.
///
/// This allows seamless conversion of core runtime errors to CLI errors.
///
/// # Example
///
/// ```
/// use andromeda::error::{CliResult, IntoCliResult};
/// use andromeda_core::RuntimeResult;
///
/// fn run_something() -> RuntimeResult<()> {
///     Ok(())
/// }
///
/// fn cli_command() -> CliResult<()> {
///     run_something().into_cli_result()
/// }
/// ```
#[allow(dead_code)]
pub trait IntoCliResult<T> {
    fn into_cli_result(self) -> CliResult<T>;
}

impl<T> IntoCliResult<T> for andromeda_core::RuntimeResult<T> {
    fn into_cli_result(self) -> CliResult<T> {
        self.map_err(CliError::from)
    }
}

pub fn init_error_reporting() {
    let _ = miette::set_hook(Box::new(|_| {
        Box::new(
            miette::MietteHandlerOpts::new()
                .terminal_links(true)
                .unicode(true)
                .color(true)
                .context_lines(5)
                .tab_width(4)
                .force_graphical(true)
                .width(120)
                .build(),
        )
    }));
}

/// Print a CLI error to stderr with miette formatting.
pub fn print_error(error: CliError) {
    eprintln!("{:?}", miette::Report::new(error));
}

/// Handle file reading with proper error context.
///
/// This function reads a file and converts I/O errors to appropriate
/// `CliError` variants based on the error kind.
#[allow(clippy::result_large_err)]
pub fn read_file_with_context(path: &std::path::Path) -> CliResult<String> {
    std::fs::read_to_string(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => CliError::file_not_found(path.to_path_buf(), e),
        std::io::ErrorKind::PermissionDenied => CliError::permission_denied(
            format!("reading file {}", path.display()),
            Some(path.to_path_buf()),
            e,
        ),
        _ => CliError::file_read_error(path.to_path_buf(), e),
    })
}
