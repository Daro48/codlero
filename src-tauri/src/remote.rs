//! Git-Panel: Stand anzeigen, committen und zu GitHub, GitLab oder einem anderen Server pushen.
//! Um die Anmeldung kümmert sich Git selbst, unter Windows über den Git Credential Manager.

use std::path::Path;

use serde::Serialize;

use crate::git::{check_top, commit_all, git, is_repo, lines, lock};

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    is_repo: bool,
    /// Fehlt, wenn kein Branch ausgecheckt ist.
    branch: Option<String>,
    changes: Vec<Change>,
    remote: Option<String>,
    /// Commits, die noch nicht hochgeladen sind. Fehlt vor dem ersten Push.
    ahead: Option<usize>,
    log: Vec<Commit>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    kind: &'static str,
    path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Commit {
    hash: String,
    date: String,
    subject: String,
}

fn parse_status(text: &str) -> Vec<Change> {
    let mut changes = Vec::new();
    let mut parts = text.split('\0').filter(|part| part.len() > 3);
    while let Some(part) = parts.next() {
        let (code, path) = part.split_at(3);
        let kind = match code.trim() {
            "??" | "A" | "AM" => "neu",
            code if code.contains('U') || code == "AA" || code == "DD" => "Konflikt",
            code if code.contains('R') || code.contains('C') => {
                // Bei Umbenennungen folgt der alte Name als eigener Eintrag.
                parts.next();
                "umbenannt"
            }
            code if code.contains('D') => "gelöscht",
            _ => "geändert",
        };
        changes.push(Change { kind, path: path.to_string() });
    }
    changes
}

pub async fn overview(project: &Path) -> Result<Overview, String> {
    if !is_repo(project).await {
        return Ok(Overview::default());
    }
    check_top(project).await?;

    let status = git(project, &["status", "--porcelain", "-z", "--untracked-files=all"]).await?;
    let ahead = git(project, &["rev-list", "--count", "@{u}..HEAD"]).await.ok();
    // Ohne Commit schlägt `log` fehl, dann ist der Verlauf einfach leer.
    let log = git(project, &["log", "-n", "20", "--format=%h%x09%cs%x09%s"]).await.unwrap_or_default();

    Ok(Overview {
        is_repo: true,
        branch: git(project, &["symbolic-ref", "--short", "-q", "HEAD"]).await.ok(),
        changes: parse_status(&status),
        remote: git(project, &["remote", "get-url", "origin"]).await.ok().map(|url| without_login(&url)),
        ahead: ahead.and_then(|count| count.parse().ok()),
        log: lines(&log)
            .iter()
            .filter_map(|line| {
                let mut parts = line.splitn(3, '\t').map(str::to_string);
                Some(Commit { hash: parts.next()?, date: parts.next()?, subject: parts.next()? })
            })
            .collect(),
    })
}

pub async fn commit(project: &Path, message: &str) -> Result<(), String> {
    let message = message.trim();
    if message.is_empty() {
        return Err("Bitte schreib eine kurze Nachricht zum Commit.".into());
    }
    let _guard = lock(project).await;
    check_top(project).await?;
    if git(project, &["status", "--porcelain"]).await?.is_empty() {
        return Err("Es gibt nichts zu committen.".into());
    }
    if !git(project, &["ls-files", "-u"]).await?.is_empty() {
        return Err("Es gibt noch ungelöste Konflikte. Bitte löse sie zuerst.".into());
    }
    commit_all(project, message).await
}

/// Lässt nur Adressen ohne eingebettete Zugangsdaten zu, denn Git speichert sie im Klartext.
pub fn check_url(url: &str) -> Result<&str, String> {
    let url = url.trim();
    let clean = !url.contains(['?', '#', '\\']) && !url.chars().any(|c| c.is_whitespace() || c.is_control());
    let has_path = |rest: &str, separator: char| {
        rest.split_once(separator)
            .is_some_and(|(host, path)| !host.is_empty() && !host.starts_with('-') && path.len() > 2)
    };
    if let Some(rest) = url.strip_prefix("https://") {
        if rest.contains('@') {
            return Err("Bitte gib die Adresse ohne Benutzername und Token an.".into());
        }
        if clean && has_path(rest, '/') {
            return Ok(url);
        }
    } else if let Some(rest) = url.strip_prefix("git@")
        && clean
        && has_path(rest, ':')
    {
        return Ok(url);
    }
    Err("Die Adresse sollte so aussehen: https://github.com/name/projekt.git".into())
}

pub async fn set_remote(project: &Path, url: &str) -> Result<(), String> {
    let _guard = lock(project).await;
    check_top(project).await?;
    // Entfernen statt ändern, damit der Stand des alten Servers nicht für den neuen gilt.
    let _ = git(project, &["remote", "remove", "origin"]).await;
    git(project, &["remote", "add", "origin", url]).await.map(drop)
}

/// Läuft ohne Sperre: Push ändert den Arbeitsstand nicht, und beim Anmelden kann er lange dauern.
pub async fn push(project: &Path) -> Result<(), String> {
    check_top(project).await?;
    if git(project, &["symbolic-ref", "-q", "HEAD"]).await.is_err() {
        return Err("Es ist kein Branch ausgecheckt, deshalb kann nichts gepusht werden.".into());
    }
    git(project, &["push", "-u", "origin", "HEAD"])
        .await
        .map(drop)
        .map_err(|err| explain(&err))
}

fn explain(err: &str) -> String {
    let has = |needles: &[&str]| needles.iter().any(|needle| err.contains(needle));
    if has(&["fetch first", "non-fast-forward"]) {
        return "Auf dem Server liegen Commits, die du hier nicht hast. Bei einem neuen Projekt hilft es, das Repository dort ganz leer anzulegen, ohne README. Sonst hol sie zuerst mit `git pull`.".into();
    }
    if has(&["Authentication failed", "could not read Username", "Permission denied", "403"]) {
        return "Die Anmeldung hat nicht geklappt, oder du darfst in dieses Repository nicht schreiben.".into();
    }
    if has(&["not found", "does not exist", "could not be found"]) {
        return "Das Repository wurde nicht gefunden. Prüfe die Adresse und ob du es schon angelegt hast.".into();
    }
    if has(&["Could not resolve host", "Failed to connect"]) {
        return "Der Server ist nicht erreichbar. Prüfe deine Internetverbindung.".into();
    }
    "Push fehlgeschlagen. Prüfe den Branch, die Serveradresse und die Zugriffsrechte.".into()
}

/// Entfernt Zugangsdaten aus Adressen wie `https://name:token@host/…`.
fn without_login(text: &str) -> String {
    let text = text.split(['?', '#']).next().unwrap_or_default();
    if let Some((scheme, rest)) = text.split_once("://") {
        let end = rest.find('/').unwrap_or(rest.len());
        if let Some((_, host)) = rest[..end].rsplit_once('@') {
            return format!("{scheme}://{host}{}", &rest[end..]);
        }
    }
    text.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    fn temp(name: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!("codlero-{}-remote-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        base
    }

    async fn server(base: &Path) -> String {
        git(base, &["init", "--bare", "server.git"]).await.unwrap();
        base.join("server.git").to_str().unwrap().to_string()
    }

    async fn project(base: &Path, name: &str) -> PathBuf {
        let dir = base.join(name);
        fs::create_dir_all(&dir).unwrap();
        crate::git::init(&dir).await.unwrap();
        dir
    }

    #[tokio::test]
    async fn committet_und_pusht() {
        let base = temp("push");
        let url = server(&base).await;
        let dir = base.join("projekt");
        fs::create_dir_all(&dir).unwrap();
        assert!(!overview(&dir).await.unwrap().is_repo);

        crate::git::init(&dir).await.unwrap();
        fs::write(dir.join("Über uns.txt"), "x").unwrap();
        let before = overview(&dir).await.unwrap();
        assert!(before.changes.contains(&Change { kind: "neu", path: "Über uns.txt".into() }));
        assert!(before.log.is_empty() && before.remote.is_none() && before.ahead.is_none());

        assert!(commit(&dir, "  ").await.is_err());
        commit(&dir, "Erster Stand").await.unwrap();
        assert!(commit(&dir, "Noch einmal").await.is_err());
        set_remote(&dir, &url).await.unwrap();
        push(&dir).await.unwrap();
        assert_eq!(overview(&dir).await.unwrap().ahead, Some(0));

        fs::write(dir.join("Über uns.txt"), "y").unwrap();
        assert_eq!(
            overview(&dir).await.unwrap().changes,
            [Change { kind: "geändert", path: "Über uns.txt".into() }]
        );
        commit(&dir, "Zweiter Stand").await.unwrap();
        let after = overview(&dir).await.unwrap();
        assert_eq!(after.ahead, Some(1));
        assert_eq!(after.log[0].subject, "Zweiter Stand");

        set_remote(&dir, "https://example.com/a/b.git").await.unwrap();
        assert_eq!(overview(&dir).await.unwrap().ahead, None);
    }

    #[tokio::test]
    async fn wartet_auf_andere_git_schritte_im_projekt() {
        use std::time::Duration;
        use tokio::time::timeout;
        let short = Duration::from_millis(200);

        let base = temp("lock");
        let dir = project(&base, "projekt").await;
        let guard = lock(&dir).await;
        assert!(timeout(short, commit(&dir, "Stand")).await.is_err());
        assert!(timeout(short, set_remote(&dir, "https://example.com/a/b.git")).await.is_err());
        assert!(timeout(Duration::from_secs(30), overview(&dir)).await.unwrap().is_ok());

        drop(guard);
        commit(&dir, "Stand").await.unwrap();
        set_remote(&dir, "https://example.com/a/b.git").await.unwrap();
    }

    #[tokio::test]
    async fn ueberschreibt_keine_fremden_commits() {
        let base = temp("reject");
        let url = server(&base).await;
        for (name, works) in [("eins", true), ("zwei", false)] {
            let dir = project(&base, name).await;
            fs::write(dir.join("a.txt"), name).unwrap();
            commit(&dir, name).await.unwrap();
            set_remote(&dir, &url).await.unwrap();
            let result = push(&dir).await;
            assert_eq!(result.is_ok(), works, "{result:?}");
            if let Err(err) = result {
                assert!(err.contains("Auf dem Server liegen Commits"), "{err}");
            }
        }
    }

    #[test]
    fn prueft_adressen() {
        for url in ["https://github.com/a/b.git", " https://gitlab.com/g/u/b ", "git@github.com:a/b.git"] {
            assert_eq!(check_url(url), Ok(url.trim()));
        }
        for url in [
            "",
            "https://github.com",
            "http://github.com/a/b",
            "https://ich:token@github.com/a/b",
            "https://github.com/a b",
            "--upload-pack=x",
            "git@-oProxyCommand=x:a/b",
            "C:\\repo",
            "ext::sh -c x",
        ] {
            assert!(check_url(url).is_err(), "{url}");
        }
    }

    #[test]
    fn zeigt_keine_zugangsdaten() {
        assert_eq!(without_login("https://ich:geheim@github.com/a/b"), "https://github.com/a/b");
        for suffix in ["?token=secret", "#secret"] {
            let url = format!("https://a:b@c@host/repo{suffix}");
            assert_eq!(without_login(&url), "https://host/repo");
            assert!(check_url(&format!("https://host/repo{suffix}")).is_err());
        }
        assert!(!explain("remote: Bearer secret").contains("secret"));
        assert_eq!(without_login("git@github.com:a/b"), "git@github.com:a/b");
        assert!(!explain("fatal: 'https://ich:geheim@x.de/a' kaputt").contains("geheim"));
    }

    #[test]
    fn liest_umbenennungen_als_einen_eintrag() {
        let changes = parse_status(" M a b.txt\0R  neu.txt\0alt.txt\0 D weg.txt\0UU streit.txt\0");
        let kinds: Vec<_> = changes.iter().map(|change| (change.kind, change.path.as_str())).collect();
        assert_eq!(
            kinds,
            [("geändert", "a b.txt"), ("umbenannt", "neu.txt"), ("gelöscht", "weg.txt"), ("Konflikt", "streit.txt")]
        );
    }
}
