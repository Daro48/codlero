//! Source control for a checked workspace root. No shell or caller-provided Git arguments.
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{path::Path, process::Stdio};
use tokio::{io::AsyncWriteExt, process::Command};

type Reply = Result<Value, String>;
const LIMIT: usize = 8 * 1024 * 1024;

#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Request {
    op: String,
    path: String,
    name: String,
    text: String,
    offset: u32,
    confirmed: Option<String>,
}

#[tauri::command]
pub(crate) async fn git_control(
    app: tauri::AppHandle,
    project_path: String,
    request: Request,
) -> Reply {
    let dir = crate::project_dir(&app, &project_path)?;
    let _guard = super::lock(&dir).await;
    execute(&dir, request).await
}

async fn run(dir: &Path, args: &[&str], input: Option<&str>) -> Result<String, String> {
    let mut cmd = Command::new("git");
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("GIT_")
        {
            cmd.env_remove(key);
        }
    }
    cmd.current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .args([
            "--literal-pathspecs",
            "--no-optional-locks",
            "-c",
            "core.longpaths=true",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "color.ui=false",
        ])
        .args(args)
        .kill_on_drop(true)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(crate::CREATE_NO_WINDOW);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Git konnte nicht gestartet werden. {e}"))?;
    if let Some(data) = input {
        child
            .stdin
            .take()
            .ok_or("Git-Eingabe fehlt")?
            .write_all(data.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
    }
    let out = child.wait_with_output().await.map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(format!(
            "Git meldet {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    if out.stdout.len() > LIMIT {
        return Err("Diese Ansicht überschreitet 8 MiB.".into());
    }
    String::from_utf8(out.stdout)
        .map_err(|_| "Git-Ausgabe enthält nicht lesbare UTF-8-Daten.".into())
}

async fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    run(dir, args, None).await
}

fn valid(path: &str) -> bool {
    !path.contains(['\\', '\0'])
        && !(cfg!(windows) && path.contains(':'))
        && path
            .split('/')
            .all(|s| !matches!(s, "" | "." | "..") && !s.eq_ignore_ascii_case(".git"))
}

fn entries(status: &str) -> Reply {
    let mut rows = vec![];
    let mut parts = status.split_terminator('\0');
    while let Some(record) = parts.next() {
        let code = record.get(..2).ok_or("Ungültiger Git-Status")?;
        let path = record.get(3..).ok_or("Fehlender Pfad")?;
        let old = if code.contains(['R', 'C']) {
            parts.next().ok_or("Alter Pfad fehlt")?
        } else {
            ""
        };
        rows.push(json!({"code":code,"path":path,"old":old}));
    }
    Ok(json!(rows))
}

fn read_text(dir: &Path, path: &str) -> Result<String, String> {
    let file = dir.join(path);
    let meta = file.symlink_metadata().map_err(|e| e.to_string())?;
    if !meta.is_file()
        || meta.len() > LIMIT as u64
        || file.canonicalize().map_err(|e| e.to_string())?
            != dir.canonicalize().map_err(|e| e.to_string())?.join(path)
    {
        return Err("Nur reguläre Dateien bis 8 MiB ohne Verknüpfungen.".into());
    }
    std::fs::read_to_string(file)
        .ok()
        .filter(|s| !s.contains('\0'))
        .ok_or_else(|| "Binärdatei oder kein UTF-8-Text.".into())
}

async fn execute(d: &Path, req: Request) -> Reply {
    let top = git(d, &["rev-parse", "--show-toplevel"]).await?;
    let root = Path::new(top.trim_end_matches(['\r', '\n']));
    if root.canonicalize().map_err(|e| e.to_string())?
        != d.canonicalize().map_err(|e| e.to_string())?
    {
        return Err(format!(
            "Bitte öffne das Repository unter {}",
            root.display()
        ));
    }
    let op = req.op.as_str();
    if req.confirmed.is_some() && req.text.len() > LIMIT {
        return Err("Eingabe zu groß.".into());
    }
    let p = req.path.as_str();
    if !p.is_empty() && !valid(p) {
        return Err("Unsicherer Dateipfad".into());
    }
    let head = git(
        d,
        &[
            "status",
            "--porcelain=v2",
            "--branch",
            "-uno",
            "--no-ahead-behind",
        ],
    )
    .await?;
    let identity: Vec<_> = head
        .split('\0')
        .next()
        .unwrap_or("")
        .lines()
        .take(2)
        .collect();
    let unborn = head.starts_with("# branch.oid (initial)");
    match op {
        "history" => {
            return if unborn {
                Ok(json!(""))
            } else {
                git(
                    d,
                    &[
                        "log",
                        "-z",
                        "--format=%H%x00%as%x00%an%x00%s",
                        "-n30",
                        &format!("--skip={}", req.offset),
                        "HEAD",
                        "--",
                    ],
                )
                .await
                .map(Value::String)
            };
        }
        "branches" => {
            return git(
                d,
                &["for-each-ref", "--format=%(refname:strip=2)", "refs/heads/"],
            )
            .await
            .map(Value::String);
        }
        "blame" if !p.is_empty() => {
            return git(d, &["blame", "--line-porcelain", "--", p])
                .await
                .map(Value::String);
        }
        _ => {}
    }
    let status = git(d, &["status", "--porcelain=v1", "-z", "-uall", "--renames"]).await?;
    let rows = entries(&status)?;
    if op == "status" {
        return Ok(json!({"rows":rows,"head":identity,"root":root}));
    }
    let initial_index = git(d, &["ls-files", "--stage", "-z"]).await?;
    let mut preview = json!({});
    let mut args: Vec<&str>;
    let mut patch = None;

    let name = req.name.as_str();
    let message = req.text.trim();
    match op {
        "create" | "switch" => {
            if name.starts_with('-') || name == "HEAD" || name == "@" || name.contains("@{") {
                return Err("Ungültiger Branchname".into());
            }
            git(d, &["check-ref-format", &format!("refs/heads/{name}")]).await?;
            if unborn {
                return Err("Noch keine Commits vorhanden.".into());
            }
            if op == "create" {
                args = vec!["branch", "--", name, "HEAD"];
            } else {
                if !status.is_empty() || git(d, &["ls-files", "-v", "-z"]).await?
                    .split_terminator('\0').any(|line| !line.starts_with("H ")) {
                    return Err("Branchwechsel nur bei sauberem Arbeitsbaum und Index.".into());
                }
                let target = git(d, &["rev-parse", "--verify", &format!("refs/heads/{name}")])
                    .await?
                    .trim()
                    .to_owned();
                let changes = git(
                    d,
                    &[
                        "diff",
                        "--name-status",
                        "--no-renames",
                        "-z",
                        "HEAD",
                        &target,
                        "--",
                    ],
                )
                .await?;
                let mut files = vec![];
                let mut fields = changes.split_terminator('\0');
                while let Some(code) = fields.next() {
                    let path = fields.next().ok_or("Pfad fehlt")?;
                    if !valid(path) {
                        return Err("Unsicherer Pfad".into());
                    }
                    let kind = match code {
                        "A" => "created",
                        "D" => "deleted",
                        _ => "modified",
                    };
                    files.push(json!({"kind":kind,"path":path}));
                }
                preview = json!({"changes":files,"target":target});
                args = vec!["switch", "--no-recurse-submodules", "--no-guess", "--no-overwrite-ignore", "--", name];
            }
        }
        "commit" => {
            if message.is_empty() {
                return Err("Commit-Nachricht fehlt.".into());
            }
            if !git(d, &["ls-files", "-u", "-z"]).await?.is_empty() {
                return Err("Bitte zuerst alle Konflikte lösen.".into());
            }
            let diff = git(
                d,
                &[
                    "diff",
                    "--cached",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--full-index",
                    "--",
                ],
            )
            .await?;
            if diff.is_empty() {
                return Err("Der Index enthält keine Änderungen.".into());
            }
            preview = json!({"diff":diff});
            args = vec!["commit", "--cleanup=verbatim", "-F", "-"];
            patch = Some(message.to_owned());
        }
        _ => {
            let row = rows
                .as_array()
                .and_then(|r| r.iter().find(|v| v["path"] == p))
                .ok_or("Dateistatus geändert. Bitte aktualisieren.")?;
            let code = row["code"].as_str().ok_or("Status fehlt")?;
            let old = row["old"].as_str().unwrap_or("");
            let conflict = code.contains('U') || matches!(code, "AA" | "DD");
            if !valid(p) || d.join(p).is_dir() {
                return Err("Keine einzelne Datei.".into());
            }
            let mut paths = vec![p];
            if code.starts_with('R') && matches!(op, "unstage" | "index") {
                if !valid(old) {
                    return Err("Ungültiger Ursprungspfad".into());
                }
                paths.push(old);
            }
            if conflict {
                if op != "resolve" {
                    return Err("Bitte den Konflikteditor verwenden.".into());
                }
                let stages = git(d, &["ls-files", "-u", "-z", "--", p]).await?;
                let mut sides = [None, None, None];
                for record in stages.split_terminator('\0') {
                    let meta = record.split_once('\t').ok_or("Indexfehler")?.0;
                    let mut fields = meta.split_whitespace();
                    if !matches!(fields.next(), Some("100644" | "100755")) {
                        return Err("Kein Textkonflikt.".into());
                    }
                    let oid = fields.next().ok_or("Objekt fehlt")?;
                    let n = match fields.next() {
                        Some("1") => 0,
                        Some("2") => 1,
                        Some("3") => 2,
                        _ => return Err("Indexfehler".into()),
                    };
                    let blob = git(d, &["cat-file", "blob", oid]).await?;
                    if blob.contains('\0') {
                        return Err("Binärkonflikt bitte extern lösen.".into());
                    }
                    sides[n] = Some(blob);
                }
                preview = json!({"sides":sides,"work":read_text(d,p)?,"changes":[{"kind":"modified","path":p}]});
                args = vec!["add", "--", p];
            } else if code == "??" {
                if op == "work" {
                    return Ok(
                        json!({"diff":read_text(d,p)?.lines().map(|l| format!("+{l}\n")).collect::<String>()}),
                    );
                }
                if op != "stage" {
                    return Err("Unbekannte Datei".into());
                }
                if !d.join(p).symlink_metadata().is_ok_and(|m| m.is_file()) {
                    return Err("Keine reguläre Datei.".into());
                }
                preview = json!({"oid":git(d,&["hash-object","--no-filters","--",p]).await?});
                args = vec!["add", "--", p];
            } else {
                let cached = matches!(op, "index" | "unstage" | "reverse");
                let mut diff_args = vec![
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--full-index",
                    "--no-color",
                ];
                if cached {
                    diff_args.push("--cached");
                }
                diff_args.push("--");
                diff_args.extend(&paths);
                let diff = git(d, &diff_args).await?;
                preview = json!({"diff":diff});
                match op {
                    "index" | "work" => return Ok(preview),
                    "stage" => args = vec!["add", "--", p],
                    "unstage" => {
                        args = if unborn {
                            vec!["rm", "--cached", "-f", "--"]
                        } else {
                            vec!["restore", "--staged", "--"]
                        };
                        args.extend(paths);
                    }
                    "apply" | "reverse" if code.as_bytes()[usize::from(!cached)] == b'M' => {
                        let mut parts = diff.split("\n@@ ");
                        let header = parts.next().ok_or("Patch fehlt")?;
                        if header.contains("mode ") || diff.matches("\ndiff --git ").count() > 0 {
                            return Err("Nur einfache Textänderungen.".into());
                        }
                        let hunk = parts.nth(req.offset as usize).ok_or("Abschnitt fehlt")?;
                        patch = Some(format!("{header}\n@@ {hunk}"));
                        args = vec!["apply", "--cached", "--whitespace=nowarn"];
                        if cached {
                            args.push("--reverse");
                        }
                    }
                    _ => return Err("Ungültige Git-Aktion".into()),
                }
            }
        }
    }
    let index = git(d, &["ls-files", "--stage", "-z"]).await?;
    if index != initial_index || git(d, &["rev-parse", "--show-toplevel"]).await? != top {
        return Err("Repository oder Index wurde geändert.".into());
    }
    let digest = Sha256::digest(
        serde_json::to_vec(&(
            root, identity, op, p, name, req.offset,
            if op == "resolve" { "" } else { message },
            status, index, &preview,
        ))
        .map_err(|e| e.to_string())?,
    );
    let token: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    if let Some(expected) = req.confirmed {
        if token != expected {
            return Err("Git-Stand geändert. Bitte erneut prüfen.".into());
        }
        if op == "resolve" {
            if req.text.contains('\0')
                || req
                    .text
                    .lines()
                    .any(|l| l.starts_with("<<<<<<<") || l.starts_with(">>>>>>>"))
            {
                return Err("Bitte alle Konfliktmarkierungen entfernen.".into());
            }
            let file = d.join(p);
            if req.text.lines().any(|line| line.starts_with("=======") || line.starts_with("|||||||")) {
                return Err("Konfliktmarkierung im Ergebnis.".into());
            }
            let mut tmp = tempfile::NamedTempFile::new_in(file.parent().ok_or("Pfad fehlt")?)
                .map_err(|e| e.to_string())?;
            use std::io::Write;
            tmp.write_all(req.text.as_bytes())
                .map_err(|e| e.to_string())?;
            tmp.as_file()
                .set_permissions(file.metadata().map_err(|e| e.to_string())?.permissions())
                .map_err(|e| e.to_string())?;
            if Some(read_text(d, p)?.as_str()) != preview["work"].as_str() {
                return Err("Datei wurde geändert.".into());
            }
            tmp.persist(file).map_err(|e| e.to_string())?;
        }
        run(d, &args, patch.as_deref()).await?;
        return Ok(Value::Null);
    }
    preview["token"] = json!(token);
    Ok(preview)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn isolated_index() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path();
        git(d, &["init", "-q"]).await.unwrap();
        let path = "-a [1] ü.txt";
        let request = |op: &str| Request {
            op: op.into(),
            path: path.into(),
            ..Default::default()
        };
        std::fs::write(d.join(path), "original\n").unwrap();
        let preview = execute(d, request("stage")).await.unwrap();
        let stage = || Request {
            confirmed: Some(preview["token"].as_str().unwrap().into()),
            ..request("stage")
        };
        std::fs::write(d.join(path), "changed\n").unwrap();
        assert!(execute(d, stage()).await.is_err());
        std::fs::write(d.join(path), "original\n").unwrap();
        execute(d, stage()).await.unwrap();
        std::fs::write(d.join(path), "changed\n").unwrap();
        let diff = execute(d, request("index")).await.unwrap();
        assert!(diff["diff"].as_str().unwrap().contains("+original"));
        let commit = execute(d, Request { text: "Test".into(), ..request("commit") }).await.unwrap();
        assert_eq!(commit["diff"], diff["diff"]);
        assert_eq!(execute(d, request("status")).await.unwrap()["rows"][0]["code"], "AM");
        assert_eq!(execute(d, request("history")).await.unwrap(), "");
        assert_eq!(execute(d, request("branches")).await.unwrap(), "");
        assert!(execute(d, request("switch")).await.is_err());
        assert!(execute(d, request("blame")).await.is_err());
        let work = execute(d, request("work")).await.unwrap();
        assert!(work["diff"].as_str().unwrap().contains("+changed"));
        let undo = execute(d, request("unstage")).await.unwrap();
        execute(d, Request {
            confirmed: Some(undo["token"].as_str().unwrap().into()),
            ..request("unstage")
        }).await.unwrap();
        assert_eq!(read_text(d, path).unwrap(), "changed\n");
        assert!(git(d, &["ls-files"]).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn conflict_stages_and_stale_result() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path();
        git(d, &["init", "-q"]).await.unwrap();
        let mut records = String::new();
        for (stage, text) in [(1, "base"), (2, "ours"), (3, "theirs")] {
            let hash = run(d, &["hash-object", "-w", "--stdin"], Some(text)).await.unwrap();
            records.push_str(&format!("100644 {} {stage}\tf.txt\n", hash.trim()));
        }
        run(d, &["update-index", "--index-info"], Some(&records)).await.unwrap();
        let file = d.join("f.txt");
        std::fs::write(&file, "unresolved").unwrap();
        let request = |confirmed| Request {
            op: "resolve".into(),
            path: "f.txt".into(),
            text: "resolved".into(),
            confirmed,
            ..Default::default()
        };
        let preview = execute(d, request(None)).await.unwrap();
        assert_eq!(preview["sides"], json!(["base", "ours", "theirs"]));
        let confirm = || request(Some(preview["token"].as_str().unwrap().into()));
        std::fs::write(&file, "intervening edit").unwrap();
        assert!(execute(d, confirm()).await.is_err());
        assert_eq!(read_text(d, "f.txt").unwrap(), "intervening edit");
        std::fs::write(&file, "unresolved").unwrap();
        // Eine unabhängige Indexänderung darf die alte Bestätigung nicht übernehmen.
        std::fs::write(d.join("other.txt"), "new").unwrap();
        git(d, &["add", "--", "other.txt"]).await.unwrap();
        assert!(execute(d, confirm()).await.is_err());
        assert_eq!(read_text(d, "f.txt").unwrap(), "unresolved");
        let updated = execute(d, request(None)).await.unwrap();
        execute(d, request(Some(updated["token"].as_str().unwrap().into()))).await.unwrap();
        assert!(git(d, &["ls-files", "-u"]).await.unwrap().is_empty());
        assert_eq!(read_text(d, "f.txt").unwrap(), "resolved");
        std::fs::write(file, b"binary\0").unwrap();
        assert!(read_text(d, "f.txt").is_err());
    }

    #[test]
    fn nul_records() {
        let rows = entries("RM new\0old\0UU 🐈\nfile\0").unwrap();
        assert_eq!(rows[0]["old"], "old");
        assert_eq!(rows[1]["path"], "🐈\nfile");
        assert!(!valid("../outside"));
        assert!(!valid(".Git/config"));
    }
}

