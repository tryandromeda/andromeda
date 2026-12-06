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
    /// Module prefix for automatic JSX imports, such as `react` for `react/jsx-runtime`.
    pub jsx_import_source: Option<String>,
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
