//! One notebook per user-selected directory. The webview never supplies a file path to write.
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};

const FILE: &str = "Apix.notebook.json";
const LIMIT: usize = 64 * 1024 * 1024;

#[derive(Serialize)]
pub struct Snapshot {
    body: Option<String>,
    revision: Option<String>,
}

fn fingerprint(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn validate(text: &str) -> Result<(), String> {
    if text.len() > LIMIT {
        return Err("notebook_too_large".into());
    }
    let value: Value = serde_json::from_str(text).map_err(|_| "notebook_invalid")?;
    if value["format"] != "apix-notebook-preview-1" || !value["nodes"].is_array() {
        return Err("notebook_invalid".into());
    }
    Ok(())
}

/// Reject a moved root or redirected notebook file rather than following it on the next autosave.
pub fn root(dir: &Path) -> Result<PathBuf, String> {
    if !dir.is_absolute() || !dir.is_dir() {
        return Err("notebook_directory".into());
    }
    fs::canonicalize(dir).map_err(|e| e.to_string())
}

fn current(dir: &Path) -> Result<Option<String>, String> {
    if root(dir)? != dir {
        return Err("notebook_directory".into());
    }
    let path = dir.join(FILE);
    match fs::symlink_metadata(&path) {
        Ok(m) if !m.is_file() || m.is_symlink() => return Err("notebook_invalid".into()),
        Ok(m) if m.len() > LIMIT as u64 => return Err("notebook_too_large".into()),
        Ok(_) => (),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    }
    let mut text = String::new();
    fs::File::open(path)
        .and_then(|file| file.take(LIMIT as u64 + 1).read_to_string(&mut text))
        .map_err(|e| e.to_string())?;
    if text.len() > LIMIT {
        return Err("notebook_too_large".into());
    }
    Ok(Some(text))
}

pub fn load(dir: &Path) -> Result<Snapshot, String> {
    let body = current(dir)?;
    if let Some(s) = &body {
        validate(s)?;
    }
    let revision = body.as_ref().map(|s| fingerprint(s.as_bytes()));
    Ok(Snapshot { body, revision })
}

/// Keep the previous file intact until the replacement is ready. Reject stale window saves.
pub fn save(dir: &Path, body: &str, revision: Option<String>) -> Result<String, String> {
    validate(body)?;
    if root(dir)? != dir {
        return Err("notebook_directory".into());
    }
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    temp.write_all(body.as_bytes())
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    if current(dir)?.map(|s| fingerprint(s.as_bytes())) != revision {
        return Err("notebook_conflict".into());
    }
    let dest = dir.join(FILE);
    if revision.is_some() {
        temp.persist(dest)
    } else {
        temp.persist_noclobber(dest)
    }
    .map_err(|e| e.to_string())?;
    Ok(fingerprint(body.as_bytes()))
}

use crate::ipc::AppState;
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn notebook_choose(state: State<'_, Arc<AppState>>) -> Result<Option<PathBuf>, String> {
    let selected = tokio::task::spawn_blocking(|| {
        let Some(path) = rfd::FileDialog::new()
            .set_title("选择笔记本文件夹")
            .pick_folder()
        else {
            return Ok::<_, String>(None);
        };
        let dir = root(&path)?;
        load(&dir)?;
        // Verify write access without creating a document or touching unrelated files.
        tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
        Ok(Some(dir))
    })
    .await
    .map_err(|e| e.to_string())??;
    if let Some(dir) = selected.as_ref() {
        let _guard = state.notebook_io.lock().await;
        let mut store = state.settings.lock().await;
        let old = store.settings.notebook_dir.replace(dir.clone());
        if let Err(e) = store.save() {
            store.settings.notebook_dir = old;
            return Err(e);
        }
    }
    Ok(selected)
}

async fn checked_dir(state: &AppState, expected: PathBuf) -> Result<PathBuf, String> {
    state
        .settings
        .lock()
        .await
        .settings
        .notebook_dir
        .clone()
        .filter(|dir| *dir == expected)
        .ok_or_else(|| "notebook_directory".into())
}

#[tauri::command]
pub async fn notebook_load(
    state: State<'_, Arc<AppState>>,
    expected: PathBuf,
) -> Result<Snapshot, String> {
    let _guard = state.notebook_io.lock().await;
    let dir = checked_dir(&state, expected).await?;
    tokio::task::spawn_blocking(move || load(&dir))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn notebook_save(
    state: State<'_, Arc<AppState>>,
    expected: PathBuf,
    body: String,
    revision: Option<String>,
) -> Result<String, String> {
    let _guard = state.notebook_io.lock().await;
    let dir = checked_dir(&state, expected).await?;
    tokio::task::spawn_blocking(move || save(&dir, &body, revision))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn notebook_export(
    title: String,
    extension: String,
    body: String,
) -> Result<bool, String> {
    if !matches!(extension.as_str(), "html" | "txt") || body.len() > LIMIT {
        return Err("notebook_invalid".into());
    }
    let name: String = title
        .chars()
        .filter(|c| c.is_alphanumeric() || " -_".contains(*c))
        .take(80)
        .collect();
    tokio::task::spawn_blocking(move || {
        let path = rfd::FileDialog::new()
            .set_file_name(format!(
                "{}.{}",
                if name.trim().is_empty() {
                    "Note"
                } else {
                    &name
                },
                extension
            ))
            .add_filter(&extension, &[&extension])
            .save_file();
        let Some(dest) = path else {
            return Ok(false);
        };
        if dest.extension().and_then(|s| s.to_str()) != Some(extension.as_str()) {
            return Err("notebook_invalid".into());
        }
        fs::write(dest, body).map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    const BOOK: &str = r#"{"format":"apix-notebook-preview-1","nodes":[],"current":null}"#;
    #[test]
    fn first_open_and_switch_between_folders() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let first = root(a.path()).unwrap();
        assert!(load(&first).unwrap().revision.is_none());
        assert!(!first.join(FILE).exists());
        let v = save(&first, BOOK, None).unwrap();
        assert!(load(&root(b.path()).unwrap()).unwrap().body.is_none());
        assert_eq!(load(&first).unwrap().revision, Some(v.clone()));
        save(&first, &format!("{BOOK}\n"), Some(v)).unwrap();
        assert_eq!(fs::read_dir(&first).unwrap().count(), 1);
    }
    #[test]
    fn refuses_unrelated_and_externally_changed_files() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = root(tmp.path()).unwrap();
        assert!(save(&dir, "{}", None).is_err());
        let rev = save(&dir, BOOK, None).unwrap();
        fs::write(dir.join(FILE), "external").unwrap();
        assert!(load(&dir).is_err());
        assert!(save(&dir, BOOK, Some(rev)).is_err());
        assert!(save(&dir, BOOK, None).is_err());
        assert_eq!(fs::read_to_string(dir.join(FILE)).unwrap(), "external");
        assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
    }
    #[test]
    fn missing_folder_is_not_silently_recreated() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = root(tmp.path()).unwrap();
        drop(tmp);
        assert!(save(&dir, BOOK, None).is_err());
        assert!(!dir.exists());
    }
}
