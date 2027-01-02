//! Gibt jedem Agenten eine eigene Kopie des Projekts (Git-Worktree) und führt die Ergebnisse zusammen.
//! In den Branch des Nutzers committet dabei nichts, die Ergebnisse landen dort als offene Änderungen.

pub(crate) mod control;

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Output,
    sync::{Arc, LazyLock, PoisonError},
};

use serde::{Deserialize, Serialize};
use tokio::{
    process::Command,
    sync::{Mutex, OwnedMutexGuard},
};

const GITIGNORE: &str = "node_modules/\ndist/\ntarget/\n.venv/\n__pycache__/\n.env\n.env.*\n";

/// Je Projekt eine Sperre, denn mehrere Chats können gleichzeitig im selben Ordner arbeiten.
static LOCKS: LazyLock<std::sync::Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = LazyLock::new(Default::default);

/// Wartet, bis kein anderer Ablauf das Git-Projekt ändert. Wer die Sperre schon hält, darf sie
/// nicht noch einmal holen. Deshalb sperren nur die öffentlichen Abläufe, nie ihre Hilfsfunktionen.
pub(crate) async fn lock(project: &Path) -> OwnedMutexGuard<()> {
    let key = project.canonicalize().unwrap_or_else(|_| project.to_path_buf());
    let lock = LOCKS.lock().unwrap_or_else(PoisonError::into_inner).entry(key).or_default().clone();
    lock.lock_owned().await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoState {
    is_repo: bool,
    changes: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Work {
    pub agent_id: String,
    /// Landet in der Commit-Nachricht.
    pub label: String,
    /// `false` hebt die Arbeit nur auf ihrem Branch auf.
    pub merge: bool,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Merged,
    Unchanged,
    Conflict,
    Kept,
    Failed,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    agent_id: String,
    status: Status,
    /// Leer, wenn die Arbeit nicht auf ihrem Branch gesichert werden konnte.
    branch: String,
    files: Vec<String>,
    message: Option<String>,
}

/// Eine Runde Teamarbeit: ein Projekt, ein Plan und je Agent ein Worktree unter `root`.
pub struct Round {
    pub project: PathBuf,
    pub root: PathBuf,
    /// Kennung aus Chat und Plan, macht Branch-Namen eindeutig.
    pub id: String,
}

pub(crate) async fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    stdout_of(run(dir, None, args).await?)
}

/// Führt Git aus. Mit `index` arbeitet es dort statt im Index des Nutzers.
async fn run(dir: &Path, index: Option<&Path>, args: &[&str]) -> Result<Output, String> {
    let mut command = Command::new("git");
    if let Some(index) = index {
        command.env("GIT_INDEX_FILE", index);
    }
    command
        .args(["-c", "core.longpaths=true", "-c", "core.quotepath=false"])
        .args(args)
        .current_dir(dir)
        .stdin(std::process::Stdio::null())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(crate::CREATE_NO_WINDOW);

    command.output().await.map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            "Git wurde nicht gefunden. Bitte installiere Git.".to_string()
        } else {
            format!("Git startet nicht: {err}")
        }
    })
}

fn stdout_of(output: Output) -> Result<String, String> {
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).trim_end().to_string());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let detail = if stderr.trim().is_empty() { stdout } else { stderr };
    Err(format!("Git meldet: {}", detail.trim()))
}

pub(crate) fn lines(text: &str) -> Vec<String> {
    text.lines().filter(|line| !line.is_empty()).map(Into::into).collect()
}

pub(crate) async fn is_repo(project: &Path) -> bool {
    git(project, &["rev-parse", "--is-inside-work-tree"]).await.is_ok()
}

/// Ersatz für Name und E-Mail, falls der Nutzer in Git keine eingetragen hat.
async fn identity(dir: &Path) -> Vec<&'static str> {
    if git(dir, &["config", "user.email"]).await.is_ok() {
        return Vec::new();
    }
    vec!["-c", "user.name=codlero", "-c", "user.email=codlero@localhost"]
}

/// Committet in den Branch des Nutzers. Nur für den Knopf im Git-Panel, nie für die Arbeit der Agenten.
pub(crate) async fn commit_all(dir: &Path, message: &str) -> Result<(), String> {
    git(dir, &["add", "-A"]).await?;
    let mut args = identity(dir).await;
    args.extend(["commit", "--allow-empty", "-m", message]);
    git(dir, &args).await.map(drop)
}

/// Der Stand eines Ordners als internes Commit-Objekt, das zu keinem Branch gehört.
struct Snapshot {
    commit: String,
    /// Eigener Index mit genau diesem Stand, wird am Ende gelöscht.
    index: PathBuf,
}

impl Drop for Snapshot {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.index);
    }
}

/// Hält den Stand fest, ohne Branch, Index oder Dateien des Nutzers zu ändern. Git-Hooks laufen dabei nicht.
async fn snapshot(dir: &Path, parent: Option<&str>, message: &str) -> Result<Snapshot, String> {
    let git_dir = PathBuf::from(git(dir, &["rev-parse", "--absolute-git-dir"]).await?);
    let mut snapshot = Snapshot { commit: String::new(), index: git_dir.join("codlero-index") };
    // Reste eines Absturzes würden Git blockieren.
    let _ = std::fs::remove_file(&snapshot.index);
    let _ = std::fs::remove_file(git_dir.join("codlero-index.lock"));
    // Mit einer Kopie muss Git unveränderte Dateien nicht neu einlesen.
    let own = git_dir.join("index");
    if own.exists() {
        std::fs::copy(own, &snapshot.index).map_err(|err| err.to_string())?;
    }

    stdout_of(run(dir, Some(&snapshot.index), &["add", "-A"]).await?)?;
    let tree = stdout_of(run(dir, Some(&snapshot.index), &["write-tree"]).await?)?;
    let mut args = identity(dir).await;
    args.extend(["commit-tree", &tree, "-m", message]);
    if let Some(parent) = parent {
        args.extend(["-p", parent]);
    }
    snapshot.commit = git(dir, &args).await?;
    Ok(snapshot)
}

/// Richtet Git ein und schließt dabei übliche Build-Ordner und `.env`-Dateien aus.
pub async fn init(project: &Path) -> Result<(), String> {
    let _guard = lock(project).await;
    create_repo(project).await
}

async fn create_repo(project: &Path) -> Result<(), String> {
    git(project, &["init"]).await?;
    let ignore = project.join(".gitignore");
    if !ignore.exists() {
        std::fs::write(ignore, GITIGNORE).map_err(|err| err.to_string())?;
    }
    Ok(())
}

/// Lehnt Unterordner ab: Dort würde Git das ganze umgebende Projekt erfassen.
pub(crate) async fn check_top(project: &Path) -> Result<(), String> {
    let top = PathBuf::from(git(project, &["rev-parse", "--show-toplevel"]).await?);
    if top.canonicalize().ok() == project.canonicalize().ok() {
        return Ok(());
    }
    Err(format!(
        "Der Ordner gehört zu einem größeren Git-Projekt. Bitte wähle dessen Hauptordner: {}",
        top.display()
    ))
}

async fn changes(dir: &Path) -> Result<Vec<String>, String> {
    Ok(lines(&git(dir, &["status", "--porcelain"]).await?))
}

async fn merge_open(project: &Path) -> bool {
    git(project, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).await.is_ok()
}

pub async fn state(project: &Path) -> Result<RepoState, String> {
    if !is_repo(project).await {
        return Ok(RepoState { is_repo: false, changes: 0 });
    }
    Ok(RepoState { is_repo: true, changes: changes(project).await?.len() })
}

impl Round {
    pub fn worktree(&self, agent_id: &str) -> PathBuf {
        self.root.join(&self.id).join(agent_id)
    }

    fn branch(&self, agent_id: &str) -> String {
        format!("codlero/{}-{agent_id}", self.id)
    }

    /// Merkt sich den Stand, mit dem die Agenten begonnen haben.
    fn base_ref(&self) -> String {
        format!("refs/codlero/{}", self.id)
    }

    async fn base(&self, branch: &str) -> Result<String, String> {
        match git(&self.project, &["rev-parse", "-q", "--verify", &self.base_ref()]).await {
            Ok(base) => Ok(base),
            // Runden aus älteren Versionen haben sich den Stand noch nicht gemerkt.
            Err(_) => git(&self.project, &["merge-base", "HEAD", branch]).await,
        }
    }

    /// Legt je Agent einen Worktree mit dem aktuellen Stand samt offener Änderungen an.
    pub async fn prepare(&self, agent_ids: &[String]) -> Result<(), String> {
        let project = &self.project;
        let _guard = lock(project).await;
        if is_repo(project).await {
            check_top(project).await?;
            if merge_open(project).await {
                return Err("In diesem Projekt ist noch ein Git-Merge offen. Bitte schließe ihn zuerst ab.".into());
            }
        } else {
            create_repo(project).await?;
        }

        let base = match git(project, &["rev-parse", "-q", "--verify", "HEAD"]).await.ok() {
            Some(head) if changes(project).await?.is_empty() => head,
            head => snapshot(project, head.as_deref(), "codlero: Stand vor der Teamarbeit").await?.commit.clone(),
        };
        // Lieber jetzt scheitern als erst, wenn die Agenten fertig sind.
        git(project, &["merge-tree", "--write-tree", &base, &base])
            .await
            .map_err(|err| format!("Teamarbeit braucht Git 2.38 oder neuer. {err}"))?;
        git(project, &["update-ref", &self.base_ref(), &base]).await?;

        for agent_id in agent_ids {
            let path = self.worktree(agent_id);
            let path = path.to_str().ok_or("Der Pfad enthält ungültige Zeichen.")?;
            if let Err(err) =
                git(project, &["worktree", "add", "-b", &self.branch(agent_id), path, &base]).await
            {
                for created in agent_ids {
                    self.remove_worktree(created).await;
                    let _ = git(project, &["branch", "-D", &self.branch(created)]).await;
                }
                let _ = git(project, &["update-ref", "-d", &self.base_ref()]).await;
                return Err(err);
            }
        }
        Ok(())
    }

    /// Übernimmt die Ergebnisse nacheinander als offene Änderungen. Was nicht passt, bleibt auf seinem Branch liegen.
    pub async fn finish(&self, work: &[Work]) -> Vec<Outcome> {
        let _guard = lock(&self.project).await;
        let mut outcomes = Vec::new();
        for item in work {
            outcomes.push(self.finish_one(item).await);
        }
        let _ = git(&self.project, &["update-ref", "-d", &self.base_ref()]).await;
        let _ = std::fs::remove_dir(self.root.join(&self.id));
        outcomes
    }

    async fn finish_one(&self, item: &Work) -> Outcome {
        let branch = self.branch(&item.agent_id);
        let message = format!("codlero: {}", item.label);
        let outcome = |status, branch, files, message| Outcome {
            agent_id: item.agent_id.clone(),
            status,
            branch,
            files,
            message,
        };

        let files = match self.save_work(&item.agent_id, &branch, &message).await {
            Ok(files) => files,
            Err(err) => {
                let worktree = self.worktree(&item.agent_id);
                let place = format!("Sie liegt noch in der Arbeitskopie {}.", worktree.display());
                let message = if worktree.is_dir() { format!("{place} {err}") } else { err };
                return outcome(Status::Failed, String::new(), Vec::new(), Some(message));
            }
        };
        self.remove_worktree(&item.agent_id).await;

        let status = if files.is_empty() {
            Status::Unchanged
        } else if !item.merge {
            return outcome(Status::Kept, branch, files, None);
        } else {
            match self.merge(&branch).await {
                Ok(conflicts) if conflicts.is_empty() => Status::Merged,
                Ok(conflicts) => return outcome(Status::Conflict, branch, conflicts, None),
                Err(err) => return outcome(Status::Failed, branch, files, Some(err)),
            }
        };
        let _ = git(&self.project, &["branch", "-D", &branch]).await;
        outcome(status, branch, files, None)
    }

    /// Sichert die Arbeit auf ihrem Branch und nennt die geänderten Dateien.
    /// Schlägt das fehl, bleibt der Worktree stehen, damit nichts verloren geht.
    async fn save_work(&self, agent_id: &str, branch: &str, message: &str) -> Result<Vec<String>, String> {
        let worktree = self.worktree(agent_id);
        let head = git(&worktree, &["rev-parse", "HEAD"]).await?;
        let saved = snapshot(&worktree, Some(&head), message).await?;
        git(&self.project, &["update-ref", &format!("refs/heads/{branch}"), &saved.commit]).await?;
        let base = self.base(branch).await?;
        Ok(lines(&git(&self.project, &["diff", "--name-only", &base, &saved.commit, "--"]).await?))
    }

    /// Übernimmt einen Branch als offene Änderungen in den Projektordner, ohne Commit. Was der Nutzer
    /// vorgemerkt hat, bleibt vorgemerkt. Gibt es Konflikte, nennt es sie und ändert nichts.
    async fn merge(&self, branch: &str) -> Result<Vec<String>, String> {
        let project = &self.project;
        // Sonst vermischt sich die Arbeit mit einem Merge, den der Nutzer selbst begonnen hat.
        if merge_open(project).await {
            return Err("In diesem Projekt ist noch ein anderer Git-Merge offen.".into());
        }

        // Mit dem gemeinsamen Ausgangsstand als Vorgänger vergleicht Git beide Seiten damit.
        let base = self.base(branch).await?;
        let current = snapshot(project, Some(&base), "codlero: Stand vor der Übernahme").await?;
        let args = ["merge-tree", "--write-tree", "--name-only", "--no-messages", &current.commit, branch];
        let merged = run(project, None, &args).await?;
        if merged.status.code() == Some(1) {
            // Die erste Zeile nennt den Stand mit Konfliktmarken, danach folgen die Dateien.
            let conflicts: Vec<_> = lines(&String::from_utf8_lossy(&merged.stdout)).into_iter().skip(1).collect();
            return if conflicts.is_empty() { Err("Git meldet einen Konflikt.".into()) } else { Ok(conflicts) };
        }
        let tree = stdout_of(merged)?;

        // Schreibt nur die betroffenen Dateien. Hat sich eine davon eben noch geändert, bricht Git vorher ab.
        stdout_of(run(project, Some(&current.index), &["read-tree", "-m", "-u", &current.commit, &tree]).await?)
            .map_err(|err| format!("Die Dateien ließen sich nicht in den Projektordner schreiben. {err}"))?;
        Ok(Vec::new())
    }

    async fn remove_worktree(&self, agent_id: &str) {
        let path = self.worktree(agent_id);
        if let Some(path) = path.to_str() {
            let _ = git(&self.project, &["worktree", "remove", "--force", path]).await;
            let _ = git(&self.project, &["worktree", "prune"]).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn round(name: &str) -> Round {
        let base = std::env::temp_dir().join(format!("codlero-{}-git-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let project = base.join("projekt");
        fs::create_dir_all(&project).unwrap();
        Round { project, root: base.join("wt"), id: "c1p1".into() }
    }

    fn work(agent_id: &str, merge: bool) -> Work {
        Work { agent_id: agent_id.into(), label: format!("{agent_id}: Aufgabe"), merge }
    }

    fn statuses(outcomes: &[Outcome]) -> Vec<&Status> {
        outcomes.iter().map(|outcome| &outcome.status).collect()
    }

    fn agents(ids: &[&str]) -> Vec<String> {
        ids.iter().map(|id| id.to_string()).collect()
    }

    #[tokio::test]
    async fn fuehrt_getrennte_arbeit_zusammen() {
        let round = round("merge");
        fs::write(round.project.join("start.txt"), "alt").unwrap();
        fs::write(round.project.join(".env"), "GEHEIM=1").unwrap();
        assert!(!state(&round.project).await.unwrap().is_repo);

        round.prepare(&agents(&["a1", "a2", "a3"])).await.unwrap();
        assert!(round.worktree("a1").join("start.txt").exists());
        assert!(!round.worktree("a1").join(".env").exists());
        fs::write(round.worktree("a1").join("eins.txt"), "1").unwrap();
        fs::write(round.worktree("a2").join("zwei ü.txt"), "2").unwrap();
        assert!(!round.project.join("eins.txt").exists());

        let outcomes = round.finish(&[work("a1", true), work("a2", true), work("a3", true)]).await;
        assert_eq!(statuses(&outcomes), [&Status::Merged, &Status::Merged, &Status::Unchanged]);
        assert_eq!(outcomes[1].files, ["zwei ü.txt"]);
        assert!(round.project.join("eins.txt").exists());
        assert!(round.project.join("zwei ü.txt").exists());
        assert!(!round.root.join(&round.id).exists());
        assert_eq!(git(&round.project, &["branch", "--list", "codlero/*"]).await.unwrap(), "");
        // Auch der erste Commit bleibt dem Nutzer überlassen: .gitignore, start.txt und die Ergebnisse sind offen.
        assert!(git(&round.project, &["rev-parse", "-q", "--verify", "HEAD"]).await.is_err());
        assert_eq!(state(&round.project).await.unwrap().changes, 4);
    }

    #[tokio::test]
    async fn committet_nichts_in_den_branch_des_nutzers() {
        let round = round("nocommit");
        let project = &round.project;
        init(project).await.unwrap();
        let text = |first: &str, last: &str| format!("{first}\n2\n3\n4\n5\n6\n{last}\n");
        fs::write(project.join("a.txt"), text("1", "7")).unwrap();
        fs::write(project.join("weg.txt"), "x").unwrap();
        commit_all(project, "Vom Nutzer").await.unwrap();
        let head = git(project, &["rev-parse", "HEAD"]).await.unwrap();
        fs::write(project.join("vorgemerkt.txt"), "x").unwrap();
        git(project, &["add", "vorgemerkt.txt"]).await.unwrap();
        fs::write(project.join("a.txt"), text("Nutzer", "7")).unwrap();

        round.prepare(&agents(&["a1"])).await.unwrap();
        let worktree = round.worktree("a1");
        assert!(worktree.join("vorgemerkt.txt").exists());
        fs::write(worktree.join("a.txt"), text("Nutzer", "Team")).unwrap();
        fs::remove_file(worktree.join("weg.txt")).unwrap();
        // Selbst wenn ein Agent an der Sperre vorbei committet, kommt davon nur der Inhalt an.
        commit_all(&worktree, "Vom Agenten").await.unwrap();
        fs::write(worktree.join("neu.txt"), "x").unwrap();
        // Der Nutzer arbeitet in derselben Datei weiter, aber an anderer Stelle.
        fs::write(project.join("a.txt"), text("Nutzer 2", "7")).unwrap();

        assert_eq!(statuses(&round.finish(&[work("a1", true)]).await), [&Status::Merged]);
        let merged = fs::read_to_string(project.join("a.txt")).unwrap().replace("\r\n", "\n");
        assert_eq!(merged, text("Nutzer 2", "Team"));
        assert!(project.join("neu.txt").exists() && !project.join("weg.txt").exists());

        assert_eq!(git(project, &["rev-parse", "HEAD"]).await.unwrap(), head);
        assert_eq!(git(project, &["diff", "--cached", "--name-only"]).await.unwrap(), "vorgemerkt.txt");
        assert_eq!(state(project).await.unwrap().changes, 4);
        assert_eq!(git(project, &["for-each-ref"]).await.unwrap().lines().count(), 1);
        assert!(!project.join(".git/codlero-index").exists());
    }

    #[tokio::test]
    async fn bricht_bei_konflikt_ab_und_behaelt_den_branch() {
        let round = round("conflict");
        fs::write(round.project.join("a.txt"), "alt").unwrap();
        round.prepare(&agents(&["a1", "a2"])).await.unwrap();
        fs::write(round.worktree("a1").join("a.txt"), "von eins").unwrap();
        fs::write(round.worktree("a2").join("a.txt"), "von zwei").unwrap();

        let outcomes = round.finish(&[work("a1", true), work("a2", true)]).await;
        assert_eq!(statuses(&outcomes), [&Status::Merged, &Status::Conflict]);
        assert_eq!(outcomes[1].files, ["a.txt"]);
        assert_eq!(fs::read_to_string(round.project.join("a.txt")).unwrap(), "von eins");
        assert!(!merge_open(&round.project).await);
        let kept = git(&round.project, &["show", "codlero/c1p1-a2:a.txt"]).await.unwrap();
        assert_eq!(kept, "von zwei");
    }

    #[tokio::test]
    async fn hebt_abgebrochene_arbeit_auf_und_gibt_offene_aenderungen_mit() {
        let mut round = round("kept");
        round.prepare(&agents(&["a1"])).await.unwrap();
        round.finish(&[work("a1", true)]).await;

        fs::write(round.project.join("offen.txt"), "x").unwrap();
        round.id = "c1p2".into();
        round.prepare(&agents(&["a1"])).await.unwrap();
        assert!(round.worktree("a1").join("offen.txt").exists());

        fs::write(round.worktree("a1").join("halb.txt"), "x").unwrap();
        let outcomes = round.finish(&[work("a1", false)]).await;
        assert_eq!(statuses(&outcomes), [&Status::Kept]);
        assert!(!round.project.join("halb.txt").exists());
        assert!(git(&round.project, &["show", "codlero/c1p2-a1:halb.txt"]).await.is_ok());
    }

    /// Zwei Runden aus verschiedenen Chats im selben Projekt.
    fn two_rounds(name: &str) -> (Round, Round) {
        let first = round(name);
        let second = Round { project: first.project.clone(), root: first.root.clone(), id: "c2p1".into() };
        (first, second)
    }

    #[tokio::test]
    async fn zwei_runden_gleichzeitig_kommen_sich_nicht_in_die_quere() {
        let (first, second) = two_rounds("parallel");
        fs::write(first.project.join("start.txt"), "alt").unwrap();
        let ids = agents(&["a1", "a2"]);

        // Beide finden einen Ordner ohne Git vor und wollen es einrichten.
        let (one, two) = tokio::join!(first.prepare(&ids), second.prepare(&ids));
        one.unwrap();
        two.unwrap();
        for round in [&first, &second] {
            for id in &ids {
                fs::write(round.worktree(id).join(format!("{}-{id}.txt", round.id)), "x").unwrap();
            }
        }

        let all = [work("a1", true), work("a2", true)];
        let (one, two) = tokio::join!(first.finish(&all), second.finish(&all));
        assert_eq!(statuses(&one), [&Status::Merged, &Status::Merged]);
        assert_eq!(statuses(&two), [&Status::Merged, &Status::Merged]);
        for name in ["c1p1-a1.txt", "c1p1-a2.txt", "c2p1-a1.txt", "c2p1-a2.txt"] {
            assert!(first.project.join(name).exists(), "{name}");
        }
        assert_eq!(git(&first.project, &["for-each-ref"]).await.unwrap(), "");
        assert_eq!(git(&first.project, &["worktree", "list"]).await.unwrap().lines().count(), 1);
    }

    #[tokio::test]
    async fn sperrt_je_projekt_und_laesst_lesen_frei() {
        use std::time::Duration;
        use tokio::time::timeout;
        let short = Duration::from_millis(200);
        let long = Duration::from_secs(30);

        let round = round("lock");
        init(&round.project).await.unwrap();
        let other = round.project.with_file_name("anderes");
        fs::create_dir_all(&other).unwrap();

        // Derselbe Ordner in anderer Schreibweise ist dasselbe Projekt.
        let guard = lock(&round.project.join("..").join("projekt")).await;
        assert!(timeout(short, init(&round.project)).await.is_err());
        assert!(timeout(short, round.prepare(&[])).await.is_err());
        assert!(timeout(short, round.finish(&[])).await.is_err());
        assert!(timeout(long, init(&other)).await.unwrap().is_ok());
        assert!(timeout(long, state(&round.project)).await.unwrap().is_ok());

        drop(guard);
        assert!(timeout(long, round.prepare(&[])).await.unwrap().is_ok());
    }

    #[tokio::test]
    async fn ueberschreibt_keine_offenen_aenderungen_eines_anderen_chats() {
        let round = round("dirty");
        fs::write(round.project.join("a.txt"), "alt").unwrap();
        round.prepare(&agents(&["a1", "a2", "a3"])).await.unwrap();
        fs::write(round.worktree("a1").join("a.txt"), "vom Team").unwrap();
        fs::write(round.worktree("a2").join("neu.txt"), "vom Team").unwrap();
        fs::write(round.worktree("a3").join("frei.txt"), "vom Team").unwrap();

        // Der andere Chat hat eine Datei geändert und eine neu angelegt, beides ohne Commit.
        fs::write(round.project.join("a.txt"), "anderer Chat").unwrap();
        fs::write(round.project.join("neu.txt"), "anderer Chat").unwrap();

        let outcomes = round.finish(&[work("a1", true), work("a2", true), work("a3", true)]).await;
        assert_eq!(statuses(&outcomes), [&Status::Conflict, &Status::Conflict, &Status::Merged]);
        for (outcome, file) in outcomes.iter().zip(["a.txt", "neu.txt"]) {
            assert_eq!(outcome.files, [file]);
            assert_eq!(fs::read_to_string(round.project.join(file)).unwrap(), "anderer Chat");
            let kept = git(&round.project, &["show", &format!("{}:{file}", outcome.branch)]).await.unwrap();
            assert_eq!(kept, "vom Team");
        }
        assert!(round.project.join("frei.txt").exists());
        assert!(!merge_open(&round.project).await);
    }

    #[tokio::test]
    async fn konflikt_laesst_offene_aenderungen_stehen() {
        let round = round("abort");
        for name in ["streit.txt", "offen.txt"] {
            fs::write(round.project.join(name), "alt").unwrap();
        }
        round.prepare(&agents(&["a1", "a2"])).await.unwrap();
        fs::write(round.worktree("a1").join("streit.txt"), "von eins").unwrap();
        fs::write(round.worktree("a2").join("streit.txt"), "von zwei").unwrap();
        fs::write(round.worktree("a2").join("dazu.txt"), "von zwei").unwrap();
        fs::write(round.project.join("offen.txt"), "anderer Chat").unwrap();
        fs::write(round.project.join("fremd.txt"), "anderer Chat").unwrap();

        let outcomes = round.finish(&[work("a1", true), work("a2", true)]).await;
        assert_eq!(statuses(&outcomes), [&Status::Merged, &Status::Conflict]);
        assert_eq!(outcomes[1].files, ["streit.txt"]);
        assert!(!merge_open(&round.project).await);
        assert!(!round.project.join("dazu.txt").exists());
        assert_eq!(fs::read_to_string(round.project.join("streit.txt")).unwrap(), "von eins");
        for name in ["offen.txt", "fremd.txt"] {
            assert_eq!(fs::read_to_string(round.project.join(name)).unwrap(), "anderer Chat");
        }
        assert!(git(&round.project, &["show", "codlero/c1p1-a2:dazu.txt"]).await.is_ok());
    }

    #[tokio::test]
    async fn laesst_vorgemerkte_aenderungen_und_fremde_merges_in_ruhe() {
        let round = round("foreign");
        for name in ["a.txt", "b.txt"] {
            fs::write(round.project.join(name), "alt").unwrap();
        }
        // Das zweite `finish` unten kennt den gemerkten Stand nicht mehr, wie bei Runden aus älteren Versionen.
        init(&round.project).await.unwrap();
        commit_all(&round.project, "alt").await.unwrap();
        round.prepare(&agents(&["a1", "a2"])).await.unwrap();
        fs::write(round.worktree("a1").join("a.txt"), "vom Team").unwrap();
        fs::write(round.worktree("a2").join("a.txt"), "vom Team").unwrap();
        let project = &round.project;

        fs::write(project.join("b.txt"), "vorgemerkt").unwrap();
        git(project, &["add", "b.txt"]).await.unwrap();
        let outcomes = round.finish(&[work("a1", true)]).await;
        assert_eq!(statuses(&outcomes), [&Status::Merged]);
        assert_eq!(git(project, &["diff", "--cached", "--name-only"]).await.unwrap(), "b.txt");
        assert_eq!(fs::read_to_string(project.join("b.txt")).unwrap(), "vorgemerkt");

        // Der Nutzer führt im Terminal selbst etwas zusammen und ist noch nicht fertig.
        commit_all(project, "b").await.unwrap();
        let start = git(project, &["symbolic-ref", "--short", "HEAD"]).await.unwrap();
        git(project, &["checkout", "-b", "eigen"]).await.unwrap();
        fs::write(project.join("b.txt"), "eigen").unwrap();
        commit_all(project, "eigen").await.unwrap();
        git(project, &["checkout", &start]).await.unwrap();
        fs::write(project.join("b.txt"), "anders").unwrap();
        commit_all(project, "anders").await.unwrap();
        assert!(git(project, &["merge", "eigen"]).await.is_err());
        fs::write(project.join("b.txt"), "halb gelöst").unwrap();

        let outcomes = round.finish(&[work("a2", true)]).await;
        assert_eq!(statuses(&outcomes), [&Status::Failed]);
        assert!(outcomes[0].message.as_deref().unwrap().contains("anderer Git-Merge"));
        assert!(merge_open(project).await);
        assert_eq!(fs::read_to_string(project.join("b.txt")).unwrap(), "halb gelöst");
        assert!(git(project, &["show", "codlero/c1p1-a2:a.txt"]).await.is_ok());
    }

    #[tokio::test]
    async fn nennt_die_arbeitskopie_wenn_das_sichern_scheitert() {
        let round = round("unsaved");
        round.prepare(&agents(&["a1"])).await.unwrap();
        let worktree = round.worktree("a1");
        fs::write(worktree.join("a.txt"), "x").unwrap();
        // Eine liegen gebliebene Sperre von Git verhindert das Sichern auf dem Branch.
        fs::write(round.project.join(".git/refs/heads/codlero/c1p1-a1.lock"), "").unwrap();

        let outcomes = round.finish(&[work("a1", true)]).await;
        assert_eq!(statuses(&outcomes), [&Status::Failed]);
        assert_eq!(outcomes[0].branch, "");
        assert!(outcomes[0].message.as_deref().unwrap().contains("Arbeitskopie"));
        assert_eq!(fs::read_to_string(worktree.join("a.txt")).unwrap(), "x");
    }

    #[tokio::test]
    async fn lehnt_unterordner_eines_projekts_ab() {
        let mut round = round("nested");
        round.prepare(&[]).await.unwrap();
        round.project = round.project.join("unterordner");
        fs::create_dir_all(&round.project).unwrap();
        assert!(round.prepare(&agents(&["a1"])).await.is_err());
    }
}
