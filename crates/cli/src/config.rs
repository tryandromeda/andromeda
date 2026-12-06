// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::error::{CliError, CliResult};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Andromeda configuration structure
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct AndromedaConfig {
    /// Runtime configuration
    pub runtime: RuntimeConfig,
    /// Default formatting configuration
    pub format: FormatConfig,
    /// Linting configuration
    pub lint: LintConfig,
    /// Task definitions
    #[serde(skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub tasks: std::collections::HashMap<String, TaskDefinition>,
    /// Direct module specifier mappings (Web Import Maps spec)
    #[serde(skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub imports: std::collections::HashMap<String, String>,
    /// Scope-specific mappings (Web Import Maps spec)
    #[serde(skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub scopes: std::collections::HashMap<String, std::collections::HashMap<String, String>>,
    /// Integrity metadata mappings (Web Import Maps spec)
    #[serde(skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub integrity: std::collections::HashMap<String, String>,
    /// Additional import map files to load (Andromeda extension)
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub import_map_files: Vec<String>,
    /// Project name
    pub name: Option<String>,
    /// Project version
    pub version: Option<String>,
    /// Project description
    pub description: Option<String>,
    /// Project author(s)
    pub author: Option<String>,
    /// License
    pub license: Option<String>,
}

/// Runtime execution configuration
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct RuntimeConfig {
    /// Disable strict mode
    pub no_strict: bool,
    /// Enable verbose output
    pub verbose: bool,
    /// Disable garbage collection (for debugging)
    pub disable_gc: bool,
    /// Print internal debugging information
    pub print_internals: bool,
    /// Expose Nova internal APIs
    pub expose_internals: bool,
    /// List of files to include in runtime
    pub include: Vec<String>,
    /// List of files to exclude from runtime
    pub exclude: Vec<String>,
    /// Runtime timeout in milliseconds
    pub timeout: Option<u64>,
    /// Module the automatic JSX runtime imports from (`"react"` means `react/jsx-runtime`).
    /// Defaults to a built-in runtime; pair it with an `imports` entry for a real package.
    pub jsx_import_source: Option<String>,
}

/// Code formatting configuration
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct FormatConfig {
    /// Line width for formatting
    pub line_width: u32,
    /// Use tabs instead of spaces
    pub use_tabs: bool,
    /// Tab width
    pub tab_width: u32,
    /// Trailing commas
    pub trailing_comma: bool,
    /// Semicolons preference
    pub semicolons: bool,
    /// Single quotes preference
    pub single_quotes: bool,
    /// Files or directories to include
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub include: Vec<String>,
    /// Files or directories to exclude
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub exclude: Vec<String>,
}

/// Linting configuration
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct LintConfig {
    /// Enable linting
    pub enabled: bool,
    /// Lint rules to enable
    pub rules: Vec<String>,
    /// Lint rules to disable
    pub disabled_rules: Vec<String>,
    /// Maximum number of warnings before error
    pub max_warnings: Option<u32>,
    /// Files or directories to include
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub include: Vec<String>,
    /// Files or directories to exclude
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub exclude: Vec<String>,
}

/// Task definition configuration
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum TaskDefinition {
    /// Simple string command
    Simple(String),
    /// Complex task definition
    Complex {
        /// Description of the task
        description: Option<String>,
        /// Command to execute
        command: String,
        /// Dependencies that must run before this task
        #[serde(default)]
        dependencies: Vec<String>,
        /// Working directory for the task
        cwd: Option<String>,
        /// Environment variables for the task
        #[serde(default)]
        env: std::collections::HashMap<String, String>,
    },
}

impl TaskDefinition {
    /// Get the command string for this task
    pub fn command(&self) -> &str {
        match self {
            TaskDefinition::Simple(cmd) => cmd,
            TaskDefinition::Complex { command, .. } => command,
        }
    }

    /// Get the description for this task
    pub fn description(&self) -> Option<&str> {
        match self {
            TaskDefinition::Simple(_) => None,
            TaskDefinition::Complex { description, .. } => description.as_deref(),
        }
    }

    /// Get the dependencies for this task
    pub fn dependencies(&self) -> &[String] {
        match self {
            TaskDefinition::Simple(_) => &[],
            TaskDefinition::Complex { dependencies, .. } => dependencies,
        }
    }

    /// Get the working directory for this task
    pub fn cwd(&self) -> Option<&str> {
        match self {
            TaskDefinition::Simple(_) => None,
            TaskDefinition::Complex { cwd, .. } => cwd.as_deref(),
        }
    }

    /// Get the environment variables for this task
    pub fn env(&self) -> std::collections::HashMap<String, String> {
        match self {
            TaskDefinition::Simple(_) => std::collections::HashMap::new(),
            TaskDefinition::Complex { env, .. } => env.clone(),
        }
    }
}

impl Default for FormatConfig {
    fn default() -> Self {
        Self {
            line_width: 80,
            use_tabs: false,
            tab_width: 2,
            trailing_comma: false,
            semicolons: true,
            single_quotes: false,
            include: Vec::new(),
            exclude: Vec::new(),
        }
    }
}

impl Default for LintConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            rules: Vec::new(),
            disabled_rules: Vec::new(),
            max_warnings: None,
            include: Vec::new(),
            exclude: Vec::new(),
        }
    }
}

/// Configuration file formats
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ConfigFormat {
    Json,
    Toml,
    Yaml,
}

impl ConfigFormat {
    /// Get the file extension for this format
    pub fn extension(&self) -> &'static str {
        match self {
            ConfigFormat::Json => "json",
            ConfigFormat::Toml => "toml",
            ConfigFormat::Yaml => "yaml",
        }
    }

    /// Detect format from file extension
    pub fn from_extension(ext: &str) -> Option<Self> {
        match ext.to_lowercase().as_str() {
            "json" => Some(ConfigFormat::Json),
            "toml" => Some(ConfigFormat::Toml),
            "yaml" | "yml" => Some(ConfigFormat::Yaml),
            _ => None,
        }
    }
}

/// Configuration loader and saver
pub struct ConfigManager;

impl ConfigManager {
    /// Find a configuration file in the current directory or parent directories
    pub fn find_config_file(start_dir: Option<&Path>) -> Option<(PathBuf, ConfigFormat)> {
        // Absolute first: the parent of "." is the empty path, so the walk would never ascend.
        // An empty start (parent of a bare `main.ts`) means the current directory.
        let start: PathBuf = start_dir
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
        let start = std::fs::canonicalize(&start).unwrap_or(start);
        let mut current: &Path = start.as_path();

        // List of config file names to look for, in order of preference
        let config_files = [
            ("andromeda.json", ConfigFormat::Json),
            ("andromeda.toml", ConfigFormat::Toml),
            ("andromeda.yaml", ConfigFormat::Yaml),
            ("andromeda.yml", ConfigFormat::Yaml),
        ];

        loop {
            for (filename, format) in &config_files {
                let config_path = current.join(filename);
                if config_path.exists() && config_path.is_file() {
                    return Some((config_path, *format));
                }
            }

            // Move up to parent directory
            if let Some(parent) = current.parent() {
                current = parent;
            } else {
                break;
            }
        }

        None
    }

    /// Load configuration from a file
    #[allow(clippy::result_large_err)]
    pub fn load_config(path: &Path) -> CliResult<AndromedaConfig> {
        let content = std::fs::read_to_string(path).map_err(|e| {
            CliError::config_error(
                format!("Failed to read config file: {}", path.display()),
                Some(path.to_path_buf()),
                Some(e),
            )
        })?;

        let format = path
            .extension()
            .and_then(|ext| ext.to_str())
            .and_then(ConfigFormat::from_extension)
            .ok_or_else(|| {
                CliError::config_error(
                    format!("Unsupported config file format: {}", path.display()),
                    Some(path.to_path_buf()),
                    None::<std::io::Error>,
                )
            })?;

        Self::parse_config(&content, format, path)
    }

    /// Load configuration from current directory or create default
    pub fn load_or_default(start_dir: Option<&Path>) -> AndromedaConfig {
        if let Some((config_path, _)) = Self::find_config_file(start_dir) {
            match Self::load_config(&config_path) {
                Ok(config) => config,
                Err(err) => {
                    eprintln!("Config file error: {err}");
                    eprintln!("   Using default configuration");
                    AndromedaConfig::default()
                }
            }
        } else {
            AndromedaConfig::default()
        }
    }

    /// Parse configuration from string content
    #[allow(clippy::result_large_err)]
    fn parse_config(
        content: &str,
        format: ConfigFormat,
        path: &Path,
    ) -> CliResult<AndromedaConfig> {
        let config = match format {
            ConfigFormat::Json => serde_json::from_str(content).map_err(|e| {
                CliError::config_error(
                    format!("Invalid JSON in config file: {e}"),
                    Some(path.to_path_buf()),
                    Some(e),
                )
            }),
            ConfigFormat::Toml => toml::from_str(content).map_err(|e| {
                CliError::config_error(
                    format!("Invalid TOML in config file: {e}"),
                    Some(path.to_path_buf()),
                    Some(e),
                )
            }),
            ConfigFormat::Yaml => serde_yaml::from_str(content).map_err(|e| {
                CliError::config_error(
                    format!("Invalid YAML in config file: {e}"),
                    Some(path.to_path_buf()),
                    Some(e),
                )
            }),
        }?;

        Ok(config)
    }

    /// Save configuration to a file
    #[allow(clippy::result_large_err)]
    pub fn save_config(
        config: &AndromedaConfig,
        path: &Path,
        format: ConfigFormat,
    ) -> CliResult<()> {
        let content = match format {
            ConfigFormat::Json => serde_json::to_string_pretty(config).map_err(|e| {
                CliError::config_error(
                    format!("Failed to serialize config as JSON: {e}"),
                    Some(path.to_path_buf()),
                    Some(e),
                )
            }),
            ConfigFormat::Toml => toml::to_string_pretty(config).map_err(|e| {
                CliError::config_error(
                    format!("Failed to serialize config as TOML: {e}"),
                    Some(path.to_path_buf()),
                    Some(e),
                )
            }),
            ConfigFormat::Yaml => serde_yaml::to_string(config).map_err(|e| {
                CliError::config_error(
                    format!("Failed to serialize config as YAML: {e}"),
                    Some(path.to_path_buf()),
                    Some(e),
                )
            }),
        }?;

        // Create parent directory if it doesn't exist
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| {
                CliError::config_error(
                    format!("Failed to create config directory: {}", parent.display()),
                    Some(path.to_path_buf()),
                    Some(e),
                )
            })?;
        }

        std::fs::write(path, content).map_err(|e| {
            CliError::config_error(
                format!("Failed to write config file: {}", path.display()),
                Some(path.to_path_buf()),
                Some(e),
            )
        })?;

        Ok(())
    }

    /// Create a new config file with default values
    #[allow(clippy::result_large_err)]
    pub fn create_default_config(path: &Path, format: ConfigFormat) -> CliResult<()> {
        let config = AndromedaConfig::default();
        Self::save_config(&config, path, format)?;
        println!("Created default config file: {}", path.display());
        Ok(())
    }

    /// Validate configuration
    #[allow(clippy::result_large_err)]
    pub fn validate_config(config: &AndromedaConfig) -> CliResult<()> {
        // Validate runtime configuration
        if let Some(timeout) = config.runtime.timeout
            && timeout == 0
        {
            return Err(CliError::config_error(
                "Runtime timeout cannot be zero".to_string(),
                None,
                None::<std::io::Error>,
            ));
        }

        // Validate format configuration
        if config.format.line_width < 20 || config.format.line_width > 500 {
            return Err(CliError::config_error(
                "Format line width must be between 20 and 500".to_string(),
                None,
                None::<std::io::Error>,
            ));
        }

        if config.format.tab_width == 0 || config.format.tab_width > 16 {
            return Err(CliError::config_error(
                "Tab width must be between 1 and 16".to_string(),
                None,
                None::<std::io::Error>,
            ));
        }

        // Validate lint configuration
        if let Some(max_warnings) = config.lint.max_warnings
            && max_warnings == 0
        {
            return Err(CliError::config_error(
                "Maximum warnings cannot be zero".to_string(),
                None,
                None::<std::io::Error>,
            ));
        }

        // Validate import map configuration
        for config_file in &config.import_map_files {
            let path = Path::new(config_file);
            if !path.exists() {
                return Err(CliError::config_error(
                    format!("Import map config file not found: {config_file}"),
                    Some(path.to_path_buf()),
                    None::<std::io::Error>,
                ));
            }
        }

        Ok(())
    }
}
