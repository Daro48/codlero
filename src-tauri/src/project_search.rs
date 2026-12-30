use ignore::{
    WalkBuilder,
    gitignore::{Gitignore, GitignoreBuilder},
};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};
use tauri::{AppHandle, ipc::Channel};

const LIMIT: usize = 5000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRequest {
    project_path: String,
    request_id: String,
    query: String,
    regex: bool,
    case_sensitive: bool,
    whole_word: bool,
    include: Vec<String>,
    exclude: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceRequest {
    project_path: String,
    request_id: String,
    replacement: String,
    files: Vec<Selection>,
    #[serde(default)]
    preview: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Selection {
    path: String,
    version: String,
    match_ids: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Hit {
    id: String,
    line: usize,
    column: usize,
    end_line: usize,
    end_column: usize,
    preview: String,
    offset: usize,
    length: usize,
    replacement: Option<String>,
}

#[derive(Serialize)]
struct Group {
    path: String,
    version: String,
    matches: Vec<Hit>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    project_path: String,
    request_id: String,
    kind: &'static str,
    files: Vec<Group>,
    skipped: usize,
    message: Option<String>,
}

#[derive(Serialize, Default)]
pub struct Report {
    files: Vec<Group>,
    changed: Vec<String>,
    errors: Vec<String>,
}

struct Session {
    request: SearchRequest,
    cancelled: AtomicBool,
    // Only permit paths, revisions and match ranges actually returned by this search.
    results: Mutex<HashMap<String, (String, HashSet<String>)>>,
}

static ACTIVE: Mutex<Option<Arc<Session>>> = Mutex::new(None);

impl Session {
    fn is(&self, project: &str, id: &str) -> bool {
        self.request.project_path == project && self.request.request_id == id
    }

    fn stopped(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }

    fn pattern(&self) -> Result<Regex, String> {
        let q = &self.request;
        if q.query.is_empty() || q.query.len() > 4096 {
            return Err("Bitte einen Suchtext mit 1 bis 4096 Bytes eingeben.".into());
        }
        let mut source = if q.regex {
            q.query.clone()
        } else {
            regex::escape(&q.query)
        };
        if q.whole_word {
            source = format!(r"\b{{start-half}}(?:{source})\b{{end-half}}");
        }
        RegexBuilder::new(&source)
            .case_insensitive(!q.case_sensitive)
            .multi_line(true)
            .crlf(true)
            .size_limit(2_000_000)
            .build()
            .map_err(|e| format!("Ungültiger Suchausdruck: {e}"))
    }

    fn send(
        &self,
        channel: &Channel<Event>,
        kind: &'static str,
        files: Vec<Group>,
        skipped: usize,
        message: Option<String>,
    ) -> Result<(), String> {
        channel
            .send(Event {
                project_path: self.request.project_path.clone(),
                request_id: self.request.request_id.clone(),
                kind,
                files,
                skipped,
                message,
            })
            .map_err(|e| e.to_string())
    }
}

fn filter(root: &Path, patterns: &[String]) -> Result<Gitignore, String> {
    let mut builder = GitignoreBuilder::new(root);
    for pattern in patterns {
        let line = pattern.trim().trim_start_matches("./");
        if line.is_empty() || line.starts_with('!') || line.starts_with('#') {
            return Err(format!("Ungültiges Dateimuster: {pattern}"));
        }
        builder
            .add_line(None, line)
            .map_err(|e| format!("Dateimuster: {e}"))?;
    }
    builder.build().map_err(|e| e.to_string())
}

fn read(root: &Path, path: &str) -> Result<(String, String, bool), String> {
    let file = crate::files::read(root, path)?;
    file.text
        .zip(file.revision)
        .filter(|(s, _)| !s.contains('\0'))
        .map(|(text, version)| (text, version, file.bom))
        .ok_or_else(|| "Binärdatei, ungeeignete Kodierung oder Datei zu groß".into())
}

fn shorten(s: &str) -> String {
    let mut chars = s.chars();
    let mut part: String = chars.by_ref().take(180).collect();
    if chars.next().is_some() {
        part.push('…');
    }
    part
}

// Track the previous byte position so long lines with many matches stay linear.
fn advance(s: &str, line: &mut usize, column: &mut usize) {
    for ch in s.chars() {
        if ch == '\n' {
            *line += 1;
            *column = 1;
        } else {
            *column += ch.len_utf16();
        }
    }
}

fn evaluate(
    session: &Session,
    re: &Regex,
    original: &str,
    limit: usize,
    change: Option<(&HashSet<String>, &str)>,
) -> Result<(Vec<Hit>, String), String> {
    // files::read and file_ops::save handle the UTF-8 BOM.
    let text = original;
    let mut output = String::new();
    let mut hits = vec![];
    let (mut cursor, mut line, mut column) = (0, 1, 1);
    for cap in re.captures_iter(text) {
        if session.stopped() {
            return Err("Abgebrochen".into());
        }
        let m = cap.get(0).unwrap();
        if m.is_empty() {
            continue;
        }
        let (start, end) = (m.start(), m.end());
        let id = format!("{start}-{end}");
        if change.is_some_and(|(ids, _)| !ids.contains(&id)) {
            continue;
        }
        let gap = &text[cursor..start];
        advance(gap, &mut line, &mut column);
        let (begin, col) = (line, column);
        advance(m.as_str(), &mut line, &mut column);
        let mut prefix: Vec<_> = text[..start]
            .chars()
            .rev()
            .take_while(|c| *c != '\n')
            .take(60)
            .collect();
        prefix.reverse();
        let mut preview: String = prefix.into_iter().collect();
        let offset = preview.encode_utf16().count();
        let value = shorten(m.as_str());
        preview.push_str(&value);
        preview.extend(
            text[end..]
                .chars()
                .take_while(|c| !matches!(c, '\n' | '\r'))
                .take(90),
        );
        let mut replacement = None;
        if let Some((_, template)) = change {
            output.push_str(gap);
            let pos = output.len();
            if session.request.regex {
                // Bound expansion even for repeated references to very large captures.
                if template.matches('$').count().saturating_mul(m.len()) > 16 * 1024 * 1024 {
                    return Err("Zu viele Gruppenverweise für diesen Treffer".into());
                }
                cap.expand(template, &mut output);
            } else {
                output.push_str(template);
            }
            if output.len() > crate::files::MAX_SIZE as usize {
                return Err("Ergebnis größer als 1 MiB".into());
            }
            replacement = Some(shorten(&output[pos..]));
        }
        hits.push(Hit {
            id,
            line: begin,
            column: col,
            end_line: line,
            end_column: column,
            preview,
            offset,
            length: value.encode_utf16().count(),
            replacement,
        });
        cursor = end;
        if hits.len() == limit {
            break;
        }
    }
    if let Some((ids, _)) = change {
        if hits.len() != ids.len() {
            return Err("Treffer veraltet".into());
        }
        output.push_str(&text[cursor..]);
    }
    Ok((hits, output))
}

fn walk(root: &Path, exclude: Gitignore) -> ignore::Walk {
    WalkBuilder::new(root)
        .hidden(false)
        .follow_links(false)
        .parents(false)
        .git_global(false)
        .require_git(false)
        .filter_entry(move |e| {
            e.depth() == 0
                || (!e
                    .file_name()
                    .eq_ignore_ascii_case(std::ffi::OsStr::new(".git"))
                    && !exclude
                        .matched(e.path(), e.file_type().is_some_and(|t| t.is_dir()))
                        .is_ignore())
        })
        .build()
}

fn scan(s: &Session, dir: &Path, channel: &Channel<Event>) -> Result<(), String> {
    let root = dir.canonicalize().map_err(|e| e.to_string())?;
    let re = s.pattern()?;
    let include = filter(&root, &s.request.include)?;
    let walk = walk(&root, filter(&root, &s.request.exclude)?);
    let (mut batch, mut count, mut skipped) = (vec![], 0, 0);
    let mut last = Instant::now();
    for entry in walk {
        if s.stopped() {
            break;
        }
        let Ok(entry) = entry else {
            skipped += 1;
            continue;
        };
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        if !s.request.include.is_empty()
            && !include
                .matched_path_or_any_parents(entry.path(), false)
                .is_ignore()
        {
            continue;
        }
        let Some(rel) = entry.path().strip_prefix(&root).ok().and_then(Path::to_str) else {
            skipped += 1;
            continue;
        };
        let path = if cfg!(windows) {
            rel.replace('\\', "/")
        } else {
            rel.to_owned()
        };
        let Ok((text, version, _)) = read(&root, &path) else {
            skipped += 1;
            continue;
        };
        let (matches, _) = evaluate(s, &re, &text, LIMIT - count, None)?;
        if matches.is_empty() {
            continue;
        }
        count += matches.len();
        s.results.lock().unwrap().insert(
            path.clone(),
            (
                version.clone(),
                matches.iter().map(|m| m.id.clone()).collect(),
            ),
        );
        batch.push(Group {
            path,
            version,
            matches,
        });
        if count == LIMIT {
            break;
        }
        if batch.len() >= 32 || last.elapsed().as_millis() >= 60 {
            s.send(
                channel,
                "results",
                std::mem::take(&mut batch),
                skipped,
                None,
            )?;
            last = Instant::now();
        }
    }
    let kind = if s.stopped() {
        "cancelled"
    } else if count == LIMIT {
        "limited"
    } else {
        "done"
    };
    s.send(channel, kind, batch, skipped, None)
}

#[tauri::command]
pub async fn project_search_start(
    app: AppHandle,
    request: SearchRequest,
    on_event: Channel<Event>,
) -> Result<(), String> {
    let dir = crate::files::registered_project(&app, &request.project_path)?;
    let s = Arc::new(Session {
        request,
        cancelled: AtomicBool::new(false),
        results: Mutex::default(),
    });
    if let Some(old) = ACTIVE.lock().unwrap().replace(s.clone()) {
        old.cancelled.store(true, Ordering::Release);
    }
    tauri::async_runtime::spawn_blocking(move || {
        scan(&s, &dir, &on_event).or_else(|e| {
            s.send(
                &on_event,
                if s.stopped() { "cancelled" } else { "error" },
                vec![],
                0,
                Some(e),
            )
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn project_search_cancel(project_path: String, request_id: String) {
    let mut active = ACTIVE.lock().unwrap();
    if active
        .as_ref()
        .is_some_and(|s| s.is(&project_path, &request_id))
    {
        if let Some(s) = active.take() {
            s.cancelled.store(true, Ordering::Release);
        }
    }
}

fn replace_file(
    s: &Session,
    dir: &Path,
    re: &Regex,
    file: Selection,
    template: &str,
    preview: bool,
) -> Result<Group, String> {
    let Selection {
        path,
        version,
        match_ids,
    } = file;
    let ids: HashSet<_> = match_ids.into_iter().collect();
    if ids.is_empty()
        || !s
            .results
            .lock()
            .unwrap()
            .get(&path)
            .is_some_and(|(v, known)| v == &version && ids.is_subset(known))
    {
        return Err("Unbekannte Auswahl".into());
    }
    let (text, current, bom) = read(dir, &path)?;
    if current != version {
        return Err("Datei wurde inzwischen geändert".into());
    }
    let (matches, output) = evaluate(s, re, &text, ids.len(), Some((&ids, template)))?;
    if output.len() + if bom { 3 } else { 0 } > crate::files::MAX_SIZE as usize {
        return Err("Ergebnis größer als 1 MiB".into());
    }
    if s.stopped() {
        return Err("Abgebrochen".into());
    }
    if !preview {
        crate::file_ops::save(dir, &path, &output, &version)?;
    }
    Ok(Group {
        path,
        version,
        matches,
    })
}

#[tauri::command]
pub async fn project_search_replace(
    app: AppHandle,
    request: ReplaceRequest,
) -> Result<Report, String> {
    let dir = crate::files::registered_project(&app, &request.project_path)?;
    let s = ACTIVE
        .lock()
        .unwrap()
        .clone()
        .filter(|s| s.is(&request.project_path, &request.request_id))
        .ok_or("Suche ist nicht mehr aktuell")?;
    tauri::async_runtime::spawn_blocking(move || {
        if request.files.len() > LIMIT
            || request.replacement.len() > 4096
            || request.replacement.contains('\0')
        {
            return Err("Auswahl oder Ersatztext ungültig bzw. zu groß".to_string());
        }
        let re = s.pattern()?;
        let mut report = Report::default();
        let mut seen = HashSet::new();
        for file in request.files {
            if s.stopped() {
                report.errors.push("Vorgang abgebrochen".into());
                break;
            }
            let name = file.path.clone();
            if !seen.insert(name.clone()) {
                continue;
            }
            match replace_file(&s, &dir, &re, file, &request.replacement, request.preview) {
                Ok(group) if request.preview => report.files.push(group),
                Ok(_) => report.changed.push(name),
                Err(e) => report.errors.push(format!("{name}: {e}")),
            }
        }
        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(query: &str) -> Session {
        Session {
            request: SearchRequest {
                project_path: "p".into(),
                request_id: "r".into(),
                query: query.into(),
                regex: true,
                whole_word: false,
                case_sensitive: false,
                include: vec![],
                exclude: vec![],
            },
            cancelled: AtomicBool::new(false),
            results: Mutex::default(),
        }
    }

    #[test]
    fn utf16_regex_groups_and_crlf() {
        let s = session(r"(?P<name>ä)(\d)");
        let re = s.pattern().unwrap();
        let text = "😀Ä1\r\nä2\r\n";
        let (hits, _) = evaluate(&s, &re, text, 10, None).unwrap();
        assert_eq!(
            (hits[0].column, hits[0].end_column, hits[0].offset),
            (3, 5, 2)
        );
        assert_eq!((hits[1].line, hits[1].column), (2, 1));
        let ids = HashSet::from([hits[1].id.clone()]);
        let (selected, result) = evaluate(&s, &re, text, 1, Some((&ids, "$2-$name"))).unwrap();
        assert_eq!(selected[0].replacement.as_deref(), Some("2-ä"));
        assert_eq!(result, "😀Ä1\r\n2-ä\r\n");
    }

    #[test]
    fn words_limits_and_cancellation() {
        let mut s = session("a.");
        s.request.regex = false;
        s.request.case_sensitive = true;
        s.request.whole_word = true;
        let re = s.pattern().unwrap();
        let text = "A. ba. a.x a. a.";
        assert_eq!(evaluate(&s, &re, text, 10, None).unwrap().0.len(), 2);
        assert_eq!(evaluate(&s, &re, text, 1, None).unwrap().0.len(), 1);
        s.cancelled.store(true, Ordering::Release);
        assert!(evaluate(&s, &re, text, 10, None).is_err());
        assert!(session("(").pattern().is_err());
        let zero = session("^");
        assert!(
            evaluate(&zero, &zero.pattern().unwrap(), text, 10, None)
                .unwrap()
                .0
                .is_empty()
        );
    }

    #[test]
    fn filters_and_boundaries() {
        let root = std::env::current_dir().unwrap();
        let f = filter(&root, &["src/".into(), "*.py".into()]).unwrap();
        for path in ["src/a/main.ts", "tools/main.py"] {
            assert!(
                f.matched_path_or_any_parents(root.join(path), false)
                    .is_ignore()
            );
        }
        assert!(
            !f.matched_path_or_any_parents(root.join("main.ts"), false)
                .is_ignore()
        );
        for forbidden in [
            "../secret",
            "/file",
            "a//b",
            "C:relative",
            "a\\b",
            "x/.GIT/config",
            "./x",
        ] {
            assert!(crate::files::validate(forbidden).is_err());
        }
    }

    #[test]
    fn walk_obeys_gitignore_and_exclusions_without_git_repository() {
        let dir = tempfile::tempdir_in(std::env::current_dir().unwrap()).unwrap();
        let root = dir.path();
        std::fs::write(root.join(".gitignore"), "*.log\n!keep.log\n").unwrap();
        for name in ["skip.log", "keep.log", "exclude.txt", ".visible"] {
            std::fs::write(root.join(name), "x").unwrap();
        }
        let names: HashSet<_> = walk(root, filter(root, &["*.txt".into()]).unwrap())
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert!(names.contains("keep.log") && names.contains(".visible"));
        assert!(!names.contains("skip.log") && !names.contains("exclude.txt"));
    }

    #[test]
    fn preview_counts_bom_and_unmatched_tail_toward_limit() {
        let dir = tempfile::tempdir_in(std::env::current_dir().unwrap()).unwrap();
        let root = dir.path();
        let text = format!(
            "\u{feff}a{}",
            "x".repeat(crate::files::MAX_SIZE as usize - 4)
        );
        std::fs::write(root.join("a.txt"), text).unwrap();
        let (_, version, _) = read(root, "a.txt").unwrap();
        let s = session("a");
        let re = s.pattern().unwrap();
        s.results.lock().unwrap().insert(
            "a.txt".into(),
            (version.clone(), HashSet::from(["0-1".into()])),
        );
        let selection = || Selection {
            path: "a.txt".into(),
            version: version.clone(),
            match_ids: vec!["0-1".into()],
        };
        assert!(replace_file(&s, root, &re, selection(), "b", true).is_ok());
        assert!(replace_file(&s, root, &re, selection(), "bb", true).is_err());
    }

    #[test]
    fn preview_save_and_revision_conflict_with_bom() {
        let dir = tempfile::tempdir_in(std::env::current_dir().unwrap()).unwrap();
        let root = dir.path();
        let path = root.join("a.txt");
        let original = "\u{feff}a a\r\n";
        std::fs::write(&path, original).unwrap();
        let s = session("a");
        let re = s.pattern().unwrap();
        let (text, version, bom) = read(root, "a.txt").unwrap();
        assert!(bom);
        assert_eq!(text, "a a\r\n");
        let ids = vec!["0-1".to_string(), "2-3".to_string()];
        s.results.lock().unwrap().insert(
            "a.txt".into(),
            (version.clone(), ids.iter().cloned().collect()),
        );
        let selection = || Selection {
            path: "a.txt".into(),
            version: version.clone(),
            match_ids: ids.clone(),
        };
        let run = |preview| replace_file(&s, root, &re, selection(), "b", preview);
        assert_eq!(run(true).unwrap().matches.len(), 2);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        std::fs::write(&path, "extern").unwrap();
        assert!(run(false).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "extern");
        std::fs::write(&path, original).unwrap();
        run(false).unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), "\u{feff}b b\r\n");
    }

    #[test]
    fn reject_unknown_ranges_and_conflicting_revisions() {
        let s = session("a");
        let re = s.pattern().unwrap();
        let ids = HashSet::from(["2-3".to_string()]);
        assert!(evaluate(&s, &re, "abc", 1, Some((&ids, "x"))).is_err());
        s.results
            .lock()
            .unwrap()
            .insert("src/a".into(), ("old".into(), ids));
        let selection = Selection {
            path: "src/a".into(),
            version: "new".into(),
            match_ids: vec!["2-3".into()],
        };
        assert!(
            matches!(replace_file(&s,Path::new("."),&re,selection,"x",false),Err(e) if e=="Unbekannte Auswahl")
        );
    }
}
