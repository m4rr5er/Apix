//! A supported scene contains the complete set of tracked regular text files.
//! Reject unsupported entries up front instead of restoring a partial scene.
use super::*;

async fn common(root: &Path) -> Result<PathBuf, String> {
    let out = run_git(&["rev-parse", "--path-format=absolute", "--git-common-dir"], root).await?;
    fs::canonicalize(out.stdout.trim_end()).map_err(err)
}
pub(super) async fn same_repository(project: &Path, root: &Path) -> Result<(), String> {
    if !project.join(".git").exists() || common(project).await? != common(root).await? {
        return Err("Project repository changed".into());
    }
    Ok(())
}
fn supported(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    !lower.split('/').any(|s| {
        s.starts_with('.')
            || matches!(
                s,
                "auth.json" | "hr-endpoint.json" | "credentials" | "credentials.json" | "node_modules" | "id_rsa" | "id_ed25519"
            )
            || s.ends_with(".pem")
            || s.ends_with(".key")
            || s.ends_with(".p12")
            || s.ends_with(".pfx")
            || s.contains("secret")
    })
}
async fn paths(root: &Path) -> Result<Vec<String>, String> {
    let raw = run_git(&["--no-optional-locks", "ls-files", "-v", "--stage", "-z"], root)
        .await?
        .stdout;
    if raw.len() > 512 * 1024 || raw.contains('\u{fffd}') {
        return Err("Unsupported index".into());
    }
    let mut names = Vec::new();
    for row in raw.split_terminator('\0') {
        let (meta, file) = row.split_once('\t').ok_or("Malformed index")?;
        if !meta.starts_with("H 100644 ") || !meta.ends_with(" 0") || !supported(file) || names.len() >= 512 {
            return Err("Unsupported file, mode or index".into());
        }
        location(root, file)?;
        names.push(file.to_owned());
    }
    if names.is_empty() {
        return Err("No supported tracked files".into());
    }
    run_git(
        &[
            "--no-optional-locks",
            "diff",
            "--cached",
            "--no-ext-diff",
            "--quiet",
            "HEAD",
            "--",
        ],
        root,
    )
    .await
    .map_err(|_| "Staged changes require review")?;
    if !run_git(&["ls-files", "--others", "--exclude-standard", "-z"], root)
        .await?
        .stdout
        .is_empty()
    {
        return Err("Untracked files require review".into());
    }
    for chunk in names.chunks(32) {
        let mut args = vec!["check-attr", "-z", "filter", "--"];
        args.extend(chunk.iter().map(String::as_str));
        let attrs = run_git(&args, root).await?.stdout;
        let mut fields = attrs.split_terminator('\0');
        for name in chunk {
            if fields.next() != Some(name.as_str()) || fields.next() != Some("filter") || fields.next() != Some("unspecified") {
                return Err("Filter-managed file".into());
            }
        }
    }
    Ok(names)
}
pub(super) fn read_files(root: &Path, names: &[String]) -> Result<Files, String> {
    let mut files = Files::new();
    let mut total = 0;
    for file in names {
        let body = read(root, file)?;
        total += body.len();
        if total > 16 * 1024 * 1024 {
            return Err("Scene exceeds 16 MiB".into());
        }
        files.insert(file.clone(), body);
    }
    Ok(files)
}
pub(super) async fn inventory(root: &Path) -> Result<Files, String> {
    let names = paths(root).await?;
    let first = read_files(root, &names)?;
    if paths(root).await? != names || read_files(root, &names)? != first {
        return Err("Workspace changed while reading".into());
    }
    Ok(first)
}
/// A single-file replacement is durable before the corresponding receipt is written.
pub(super) fn replace(root: &Path, file: &str, expected: &str, body: &str) -> Result<(), String> {
    let path = location(root, file)?;
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing parent")?).map_err(err)?;
    temp.write_all(body.as_bytes()).map_err(err)?;
    temp.as_file()
        .set_permissions(fs::metadata(&path).map_err(err)?.permissions())
        .map_err(err)?;
    temp.as_file().sync_all().map_err(err)?;
    if read(root, file)? != expected {
        return Err("Workspace changed before replacement".into());
    }
    temp.persist(&path).map_err(err)?;
    if read(root, file)? != body {
        return Err("Replacement not verified".into());
    }
    Ok(())
}
