// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::error::{CliError, CliResult, read_file_with_context};
use andromeda_core::{EmbeddedProgram, collect_modules};
use libsui::{Elf, Macho, PortableExecutable};
use serde::{Deserialize, Serialize};
use std::{env::current_exe, fs::File, path::Path};

pub static ANDROMEDA_JS_CODE_SECTION: &str = "ANDROMEDABINCODE";
pub static ANDROMEDA_CONFIG_SECTION: &str = "ANDROMEDACONFIG";

/// Configuration embedded in compiled binaries
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmbeddedConfig {
    pub verbose: bool,
    pub no_strict: bool,
    /// The project's import map, with paths made absolute (the embedded
    /// modules are keyed by those paths).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub import_map: Option<andromeda_core::ImportMap>,
    /// The project's `jsx_import_source`, so the binary compiles JSX against
    /// the same runtime that was bundled.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jsx_import_source: Option<String>,
}

#[allow(clippy::result_large_err)]
#[hotpath::measure]
pub fn compile(
    result_name: &Path,
    input_file: &Path,
    verbose: bool,
    no_strict: bool,
) -> CliResult<()> {
    // Validate input file exists and is readable
    if !input_file.exists() {
        return Err(CliError::file_not_found(
            input_file.to_path_buf(),
            std::io::Error::new(std::io::ErrorKind::NotFound, "Input file not found"),
        ));
    }

    // Validate we can read the input file
    let js_content = read_file_with_context(input_file)?;

    // Validate JS content is not empty
    if js_content.trim().is_empty() {
        return Err(CliError::invalid_argument(
            "input_file".to_string(),
            "non-empty JavaScript/TypeScript file".to_string(),
            "empty file".to_string(),
        ));
    }

    // Get current executable
    let exe_path = current_exe().map_err(|e| {
        CliError::config_error(
            "Failed to get current executable path".to_string(),
            None,
            Some(Box::new(e)),
        )
    })?;

    let exe =
        std::fs::read(&exe_path).map_err(|e| CliError::file_read_error(exe_path.clone(), e))?;

    // The project's import map (from the andromeda.json nearest the entry),
    // used to find the modules and carried along for the runtime.
    let start_dir = input_file.parent();
    let found_config = crate::config::ConfigManager::find_config_file(start_dir).map(|(p, _)| p);
    let (import_map, jsx_import_source) = match &found_config {
        Some(path) => {
            let project = crate::config::ConfigManager::load_config(path)?;
            let dir = path.parent().unwrap_or(Path::new("."));
            (
                crate::run::build_import_map(&project, dir)?,
                project.runtime.jsx_import_source,
            )
        }
        None => (None, None),
    };

    // Create embedded config
    let config = EmbeddedConfig {
        verbose,
        no_strict,
        import_map: import_map.clone(),
        jsx_import_source: jsx_import_source.clone(),
    };
    let config_json = serde_json::to_vec(&config).map_err(|e| {
        CliError::config_error(
            "Failed to serialize embedded config".to_string(),
            None,
            Some(Box::new(e)),
        )
    })?;

    // Every module the program imports (local files and URLs) goes in, so
    // the binary runs without its sources or a network.
    let (entry, modules) = collect_modules(
        input_file,
        import_map.as_ref(),
        jsx_import_source.as_deref(),
    )
    .map_err(|message| {
        CliError::compile_error(
            format!("Failed to collect the program's modules: {message}"),
            input_file.to_path_buf(),
            result_name.to_path_buf(),
            None::<std::io::Error>,
        )
    })?;
    let module_count = modules.len();
    // One section only: a second would add another `__SUI` segment, which dyld refuses.
    let payload = EmbeddedProgram {
        config: config_json,
        entry,
        modules,
    }
    .pack();

    // Validate output directory exists or can be created
    if let Some(parent) = result_name.parent()
        && !parent.as_os_str().is_empty()
        && !parent.exists()
    {
        std::fs::create_dir_all(parent).map_err(|e| {
            CliError::permission_denied(
                format!("creating output directory {}", parent.display()),
                Some(parent.to_path_buf()),
                e,
            )
        })?;
    }

    let mut out = File::create(result_name).map_err(|e| {
        CliError::permission_denied(
            format!("creating output file {}", result_name.display()),
            Some(result_name.to_path_buf()),
            e,
        )
    })?;

    let os = std::env::consts::OS;
    let failed = |what: &str| {
        let what = what.to_string();
        let input = input_file.to_path_buf();
        let output = result_name.to_path_buf();
        move |e: libsui::Error| {
            CliError::compile_error(
                what.clone(),
                input.clone(),
                output.clone(),
                Some(Box::new(e)),
            )
        }
    };

    match os {
        "macos" => {
            Macho::from(exe)
                .map_err(failed("Failed to parse macOS executable"))?
                .write_section(ANDROMEDA_JS_CODE_SECTION, payload)
                .map_err(failed(
                    "Failed to write the program into the macOS executable",
                ))?
                .build_and_sign(&mut out)
                .map_err(failed("Failed to build and sign macOS executable"))?;
        }
        "linux" => {
            Elf::new(&exe)
                .append(ANDROMEDA_JS_CODE_SECTION, &payload, &mut out)
                .map_err(failed(
                    "Failed to append the program to the Linux executable",
                ))?;
        }
        "windows" => {
            PortableExecutable::from(&exe)
                .map_err(failed("Failed to parse Windows executable"))?
                .write_resource(ANDROMEDA_JS_CODE_SECTION, payload)
                .map_err(failed(
                    "Failed to write the program into the Windows executable",
                ))?
                .build(&mut out)
                .map_err(failed("Failed to build Windows executable"))?;
        }
        _ => {
            return Err(CliError::unsupported_platform(os.to_string()));
        }
    }
    drop(out);
    println!(
        "Embedded {module_count} module{}",
        if module_count == 1 { "" } else { "s" }
    );

    // Make the binary executable on Unix-like systems
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        use std::fs::{metadata, set_permissions};
        use std::os::unix::fs::PermissionsExt;

        if matches!(os, "macos" | "linux") {
            let metadata = metadata(result_name).map_err(|e| {
                CliError::permission_denied(
                    format!("reading permissions for {}", result_name.display()),
                    Some(result_name.to_path_buf()),
                    e,
                )
            })?;
            let mut perms = metadata.permissions();
            perms.set_mode(0o755); // rwxr-xr-x permissions
            set_permissions(result_name, perms).map_err(|e| {
                CliError::permission_denied(
                    format!(
                        "setting executable permissions for {}",
                        result_name.display()
                    ),
                    Some(result_name.to_path_buf()),
                    e,
                )
            })?;
        }
    }

    Ok(())
}
