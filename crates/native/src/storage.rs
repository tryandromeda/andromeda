use std::{io, path::PathBuf};

use sha2::{Digest, Sha256};

pub fn storage_directory() -> io::Result<PathBuf> {
    if let Some(directory) = std::env::var_os("ANDROMEDA_STORAGE_DIR") {
        return Ok(PathBuf::from(directory));
    }
    let cwd = std::env::current_dir()?.canonicalize()?;
    let digest = Sha256::digest(cwd.as_os_str().as_encoded_bytes());
    let partition = digest
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    #[cfg(target_os = "windows")]
    let root = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .map(|path| path.join("Andromeda"));
    #[cfg(target_os = "macos")]
    let root = std::env::var_os("HOME")
        .map(PathBuf::from)
        .map(|path| path.join("Library/Application Support/Andromeda"));
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let root = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))
        .map(|path| path.join("andromeda"));
    let root = root.ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::NotFound,
            "No user data directory; set ANDROMEDA_STORAGE_DIR",
        )
    })?;
    Ok(root.join("storage").join(partition))
}
