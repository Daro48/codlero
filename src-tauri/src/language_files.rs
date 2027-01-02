use serde::Serialize;
use std::{fs, io::Read, path::Path};

#[derive(Serialize)]
pub struct Entry {
    path: String,
    version: String,
    text: Option<String>,
}

fn allowed(name: &str) -> bool {
    let file = name.rsplit('/').next().unwrap_or("");
    !name.is_empty()
        && name.len() <= 2048
        && !name.contains([':', '\\', '\0'])
        && name.split('/').all(|p| {
            !matches!(p, "" | "." | "..")
                && !p.eq_ignore_ascii_case(".git")
                && !p.ends_with([' ', '.'])
        })
        && (matches!(file, "package.json" | "jsconfig.json" | "tsconfig.json")
            || (file.starts_with("tsconfig.") && file.ends_with(".json"))
            || matches!(
                file.rsplit_once('.').map(|x| x.1),
                Some("ts" | "tsx" | "js" | "jsx" | "mts" | "cts" | "cjs" | "mjs")
            ))
}

fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

fn entry(root: &Path, path: String, read: bool) -> Option<Entry> {
    if !allowed(&path) {
        return None;
    }
    let mut target = root.to_owned();
    for part in path.split('/') {
        target.push(part);
        if read && linked(&fs::symlink_metadata(&target).ok()?) {
            return None;
        }
    }
    let meta = fs::symlink_metadata(&target).ok()?;
    if linked(&meta) || !meta.is_file() || meta.len() > 4_194_304 {
        return None;
    }
    let version = format!("{}:{:?}", meta.len(), meta.modified().ok()?);
    let text = if read {
        let real = target.canonicalize().ok()?;
        if !real.starts_with(root) {
            return None;
        }
        let mut data = String::new();
        fs::File::open(real)
            .ok()?
            .take(4_194_305)
            .read_to_string(&mut data)
            .ok()?;
        if data.len() as u64 != meta.len() || data.contains('\0') {
            return None;
        }
        Some(data)
    } else {
        None
    };
    Some(Entry {
        path,
        version,
        text,
    })
}

#[tauri::command]
pub async fn language_files(
    app: tauri::AppHandle,
    project_path: String,
    paths: Option<Vec<String>>,
) -> Result<Vec<Entry>, String> {
    let root = crate::files::registered_project(&app, &project_path)?;
    tauri::async_runtime::spawn_blocking(move || collect_files(&root, paths))
        .await
        .map_err(|e| e.to_string())?
}

fn collect_files(root: &Path, paths: Option<Vec<String>>) -> Result<Vec<Entry>, String> {
    if let Some(paths) = paths {
        if paths.len() > 12 {
            return Err("Zu viele Dateien".into());
        }
        return Ok(paths
            .into_iter()
            .filter_map(|p| entry(root, p, true))
            .collect());
    }
    let mut entries = Vec::new();
    let walker = ignore::WalkBuilder::new(root)
        .standard_filters(false)
        .follow_links(false)
        .max_depth(Some(48))
        .filter_entry(|e| {
            e.depth() == 0
                || (!matches!(
                    e.file_name().to_str(),
                    Some(
                        ".git"
                            | "node_modules"
                            | "target"
                            | "dist"
                            | ".next"
                            | ".venv"
                            | "coverage"
                    )
                ) && fs::symlink_metadata(e.path()).is_ok_and(|m| !linked(&m)))
        })
        .build();
    for (index, item) in walker.enumerate() {
        if index >= 200_000 {
            return Err("Zu viele Projektelemente".into());
        }
        let item = item.map_err(|e| e.to_string())?;
        if !item.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let Ok(path) = item.path().strip_prefix(root) else {
            continue;
        };
        let Some(name) = path.to_str() else { continue };
        if let Some(file) = entry(root, name.replace(std::path::MAIN_SEPARATOR, "/"), false) {
            entries.push(file);
            if entries.len() > 20_000 {
                return Err("Zu viele Projektdateien".into());
            }
        }
    }
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lazy_dependencies_and_limits() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let dep = "node_modules/@types/react/index.d.ts";
        fs::create_dir_all(root.join("node_modules/@types/react")).unwrap();
        fs::write(root.join(dep), "export {}").unwrap();
        fs::write(root.join("main.ts"), "import 'react'").unwrap();
        fs::File::create(root.join("huge.ts"))
            .unwrap()
            .set_len(4_194_305)
            .unwrap();
        let list = collect_files(&root, None).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].path, "main.ts");
        assert!(list[0].text.is_none());
        let files = collect_files(
            &root,
            Some(vec![dep.into(), "../main.ts".into(), "huge.ts".into()]),
        )
        .unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].text.as_deref(), Some("export {}"));
        assert!(collect_files(&root, Some(vec![dep.into(); 13])).is_err());
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("node_modules"), root.join("alias")).unwrap();
        #[cfg(windows)]
        let _ = std::os::windows::fs::symlink_dir(root.join("node_modules"), root.join("alias"));
        assert!(entry(&root, "alias/@types/react/index.d.ts".into(), true).is_none());
    }
    #[test]
    fn restrict_analysis_paths() {
        for p in [
            "../a.ts",
            "/a.ts",
            "C:/a.ts",
            ".git/a.ts",
            ".GIT/a.ts",
            "a\\b.ts",
            "a.exe",
            "a.ts:stream.js",
        ] {
            assert!(!allowed(p));
        }
        for p in [
            "src/a.tsx",
            "node_modules/@types/react/index.d.ts",
            "tsconfig.build.json",
        ] {
            assert!(allowed(p));
        }
    }
}
