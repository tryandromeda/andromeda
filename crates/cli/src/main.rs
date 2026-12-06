// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use andromeda_core::RuntimeFile;
use clap::{CommandFactory, Parser as ClapParser, Subcommand};
use clap_complete::{Shell, generate};
use std::io;
use std::path::PathBuf;

use andromeda::{
    config::{AndromedaConfig, ConfigFormat, ConfigManager},
    error::{self, CliResult, init_error_reporting, print_error},
    repl::run_repl_with_config,
    run, styles,
};

mod upgrade;

/// A JavaScript runtime
#[derive(Debug, ClapParser)]
#[command(name = "andromeda")]
#[command(
    about = "Andromeda reference CLI",
    long_about = "Run JavaScript and TypeScript with a reference profile of Andromeda extensions.",
    version = env!("CARGO_PKG_VERSION"),
    author = "Andromeda Team",
)]
#[clap(styles = styles::ANDROMEDA_STYLING)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Runs a single file
    Run {
        #[arg(short, long)]
        verbose: bool,

        #[arg(short, long)]
        no_strict: bool,

        /// Download remote (http/https) modules again instead of using the
        /// cached copies.
        #[arg(long)]
        reload: bool,

        /// The file to run
        #[arg(required = true)]
        path: String,

        /// Additional arguments (ignored by CLI, passed to Andromeda runtime)
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },

    /// Start an interactive REPL (Read-Eval-Print Loop)
    Repl {
        /// Expose Nova internal APIs for debugging
        #[arg(long)]
        expose_internals: bool,

        /// Print internal debugging information
        #[arg(long)]
        print_internals: bool,

        /// Disable garbage collection
        #[arg(long)]
        disable_gc: bool,
    },
    /// Generate shell completion scripts
    Completions {
        /// The shell to generate completions for
        #[arg(value_enum)]
        shell: Option<Shell>,
    },
    /// Upgrade Andromeda to the latest version
    Upgrade {
        /// Force upgrade even if already on latest version
        #[arg(short, long)]
        force: bool,

        /// Upgrade to a specific version instead of latest
        #[arg(short, long)]
        version: Option<String>,

        /// Show what would be upgraded without actually upgrading
        #[arg(long)]
        dry_run: bool,
    },
    /// Configuration file management
    Config {
        #[command(subcommand)]
        action: ConfigAction,
    },
}

#[derive(Debug, Subcommand)]
enum ConfigAction {
    /// Initialize a new config file
    Init {
        /// Config file format
        #[arg(value_enum, default_value = "json")]
        format: ConfigFileFormat,

        /// Output path for config file
        #[arg(short, long)]
        output: Option<PathBuf>,

        /// Force overwrite existing config file
        #[arg(short, long)]
        force: bool,
    },

    /// Show current configuration
    Show {
        /// Show configuration from specific file
        #[arg(short, long)]
        file: Option<PathBuf>,
    },

    /// Validate configuration file
    Validate {
        /// Config file to validate
        #[arg(short, long)]
        file: Option<PathBuf>,
    },
}

#[derive(Debug, Clone, clap::ValueEnum)]
enum ConfigFileFormat {
    Json,
    Toml,
    Yaml,
}

#[hotpath::main(percentiles = [50, 95, 99], limit = 10)]
fn main() {
    // Initialize beautiful error reporting from CLI
    init_error_reporting();
    // Also initialize the enhanced error reporting from core
    andromeda_core::ErrorReporter::init();

    rustls::crypto::aws_lc_rs::default_provider()
        .install_default()
        .expect("failed to install default rustls CryptoProvider");

    if let Err(error) = run_main() {
        print_error(error);
        std::process::exit(1);
    }
}

#[allow(clippy::result_large_err)]
#[hotpath::measure]
fn run_main() -> CliResult<()> {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_time()
        .enable_io()
        .build()
        .map_err(|e| {
            error::CliError::config_error(
                "Failed to initialize async runtime".to_string(),
                None,
                Some(Box::new(e)),
            )
        })?;
    let _tokio_guard = rt.enter();

    use std::env;
    let mut raw_args: Vec<String> = env::args().collect();

    if !raw_args.is_empty() {
        raw_args.remove(0);
    }

    // If no arguments, alias to `repl`
    let args = if raw_args.is_empty() {
        Cli {
            command: Command::Repl {
                expose_internals: false,
                print_internals: false,
                disable_gc: false,
            },
        }
    } else if is_script_path(&raw_args[0]) {
        let path = raw_args[0].clone();
        let args = raw_args[1..].to_vec();
        Cli {
            command: Command::Run {
                verbose: false,
                no_strict: false,
                reload: false,
                path,
                args,
            },
        }
    } else {
        Cli::parse()
    };

    let nova_result: CliResult<()> = (move || -> CliResult<()> {
        match args.command {
            Command::Run {
                verbose,
                no_strict,
                reload,
                path,
                args,
            } => {
                andromeda_runtime::set_script_args(args);
                let runtime_file = RuntimeFile::Local { path };
                run::run_with_reload(verbose, no_strict, vec![runtime_file], reload)
            }
            Command::Repl {
                expose_internals,
                print_internals,
                disable_gc,
            } => {
                // Load configuration
                let config = ConfigManager::load_or_default(None);
                run_repl_with_config(expose_internals, print_internals, disable_gc, Some(config))
                    .map_err(|e| error::CliError::repl_error(format!("REPL failed: {e}"), Some(e)))
            }
            Command::Completions { shell } => {
                generate_completions(shell);
                Ok(())
            }
            Command::Upgrade {
                force,
                version,
                dry_run,
            } => upgrade::run_upgrade(force, version, dry_run),
            Command::Config { action } => handle_config_command(action),
        }
    })();
    nova_result
}

/// A script `andromeda <file>` runs without the `run` subcommand.
fn is_script_path(arg: &str) -> bool {
    std::path::Path::new(arg)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| matches!(extension, "ts" | "tsx" | "mts" | "js" | "jsx" | "mjs"))
}

fn generate_completions(shell: Option<Shell>) {
    let mut cmd = Cli::command();
    let bin_name = "andromeda";

    match shell {
        Some(shell) => {
            let mut out = io::stdout();
            generate(shell, &mut cmd, bin_name, &mut out as &mut dyn io::Write);
        }
        None => {
            if let Some(detected_shell) = detect_shell() {
                let mut out = io::stdout();
                generate(
                    detected_shell,
                    &mut cmd,
                    bin_name,
                    &mut out as &mut dyn io::Write,
                );
            } else {
                eprintln!(
                    "Error: Could not detect shell. Please specify one of: bash, zsh, fish, powershell"
                );
                std::process::exit(1);
            }
        }
    }
}

fn detect_shell() -> Option<Shell> {
    // Try to detect shell from environment variables
    if let Ok(shell) = std::env::var("SHELL") {
        if shell.contains("bash") {
            return Some(Shell::Bash);
        } else if shell.contains("zsh") {
            return Some(Shell::Zsh);
        } else if shell.contains("fish") {
            return Some(Shell::Fish);
        }
    }

    // On Windows, check for PowerShell
    if cfg!(windows) && std::env::var("PSModulePath").is_ok() {
        return Some(Shell::PowerShell);
    }

    None
}

impl From<ConfigFileFormat> for ConfigFormat {
    fn from(format: ConfigFileFormat) -> Self {
        match format {
            ConfigFileFormat::Json => ConfigFormat::Json,
            ConfigFileFormat::Toml => ConfigFormat::Toml,
            ConfigFileFormat::Yaml => ConfigFormat::Yaml,
        }
    }
}

#[allow(clippy::result_large_err)]
fn handle_config_command(action: ConfigAction) -> CliResult<()> {
    match action {
        ConfigAction::Init {
            format,
            output,
            force,
        } => {
            let config_format = ConfigFormat::from(format);
            let config_path = output.unwrap_or_else(|| {
                PathBuf::from(format!("andromeda.{}", config_format.extension()))
            });

            // Check if file exists and force is not set
            if config_path.exists() && !force {
                return Err(error::CliError::config_error(
                    format!(
                        "Config file already exists: {}. Use --force to overwrite.",
                        config_path.display()
                    ),
                    Some(config_path),
                    None::<std::io::Error>,
                ));
            }

            ConfigManager::create_default_config(&config_path, config_format).map_err(|e| {
                error::CliError::config_error(
                    format!("Failed to create config file: {e}"),
                    Some(config_path.clone()),
                    None::<std::io::Error>,
                )
            })?;

            println!("Created config file: {}", config_path.display());
            Ok(())
        }
        ConfigAction::Show { file } => {
            let config = if let Some(path) = file {
                ConfigManager::load_config(&path).map_err(|e| {
                    error::CliError::config_error(
                        format!("Failed to load config: {e}"),
                        Some(path),
                        None::<std::io::Error>,
                    )
                })?
            } else {
                ConfigManager::load_or_default(None)
            };

            println!("Current Andromeda Configuration:");
            println!("{}", serde_json::to_string_pretty(&config).unwrap());
            Ok(())
        }
        ConfigAction::Validate { file } => {
            let config = if let Some(path) = file {
                ConfigManager::load_config(&path).map_err(|e| {
                    error::CliError::config_error(
                        format!("Failed to load config: {e}"),
                        Some(path),
                        None::<std::io::Error>,
                    )
                })?
            } else if let Some((config_path, _)) = ConfigManager::find_config_file(None) {
                ConfigManager::load_config(&config_path).map_err(|e| {
                    error::CliError::config_error(
                        format!("Failed to load config: {e}"),
                        Some(config_path),
                        None::<std::io::Error>,
                    )
                })?
            } else {
                println!("No config file found. Using default configuration.");
                AndromedaConfig::default()
            };

            ConfigManager::validate_config(&config).map_err(|e| {
                error::CliError::config_error(
                    format!("Config validation failed: {e}"),
                    None,
                    None::<std::io::Error>,
                )
            })?;

            println!("Configuration is valid.");
            Ok(())
        }
    }
}
