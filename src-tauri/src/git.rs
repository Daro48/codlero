//! Gibt jedem Agenten eine eigene Kopie des Projekts (Git-Worktree) und führt die Ergebnisse zusammen.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tokio::process::Command;

const GITIGNORE: &str = "node_modules/\ndist/\ntarget/\n.venv/\n__pycache__/\n.env\n.env.*\n";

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
    let mut command = Command::new("git");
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

    let output = command.output().await.map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            "Git wurde nicht gefunden. Bitte installiere Git.".to_string()
        } else {
            format!("Git startet nicht: {err}")
        }
    })?;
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

pub(crate) async fn commit_all(dir: &Path, message: &str) -> Result<(), String> {
    git(dir, &["add", "-A"]).await?;
    let mut args = Vec::new();
    if git(dir, &["config", "user.email"]).await.is_err() {
        args.extend(["-c", "user.name=codlero", "-c", "user.email=codlero@localhost"]);
    }
    args.extend(["commit", "--allow-empty", "-m", message]);
    git(dir, &args).await.map(drop)
}

/// Richtet Git ein und schließt dabei übliche Build-Ordner und `.env`-Dateien aus.
pub async fn init(project: &Path) -> Result<(), String> {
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

    /// Sichert den aktuellen Stand als Commit und legt je Agent einen Worktree an.
    pub async fn prepare(&self, agent_ids: &[String]) -> Result<(), String> {
        let project = &self.project;
        if is_repo(project).await {
            check_top(project).await?;
            if git(project, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).await.is_ok() {
                return Err("In diesem Projekt ist noch ein Git-Merge offen. Bitte schließe ihn zuerst ab.".into());
            }
        } else {
            init(project).await?;
        }

        let has_commit = git(project, &["rev-parse", "-q", "--verify", "HEAD"]).await.is_ok();
        if !has_commit || !changes(project).await?.is_empty() {
            commit_all(project, "codlero: Stand vor der Teamarbeit").await?;
        }

        for agent_id in agent_ids {
            let path = self.worktree(agent_id);
            let path = path.to_str().ok_or("Der Pfad enthält ungültige Zeichen.")?;
            if let Err(err) =
                git(project, &["worktree", "add", "-b", &self.branch(agent_id), path, "HEAD"]).await
            {
                for created in agent_ids {
                    self.remove_worktree(created).await;
                    let _ = git(project, &["branch", "-D", &self.branch(created)]).await;
                }
                return Err(err);
            }
        }
        Ok(())
    }

    /// Übernimmt die Ergebnisse nacheinander. Was nicht passt, bleibt auf seinem Branch liegen.
    pub async fn finish(&self, work: &[Work]) -> Vec<Outcome> {
        let mut outcomes = Vec::new();
        for item in work {
            let branch = self.branch(&item.agent_id);
            let (status, files, message) = match self.finish_one(item, &branch).await {
                Ok((status, files)) => (status, files, None),
                Err(err) => (Status::Failed, Vec::new(), Some(err)),
            };
            outcomes.push(Outcome { agent_id: item.agent_id.clone(), status, branch, files, message });
        }
        let _ = std::fs::remove_dir(self.root.join(&self.id));
        outcomes
    }

    async fn finish_one(&self, item: &Work, branch: &str) -> Result<(Status, Vec<String>), String> {
        let project = &self.project;
        let worktree = self.worktree(&item.agent_id);
        let message = format!("codlero: {}", item.label);

        // Schlägt das Sichern fehl, bleibt der Worktree stehen, damit nichts verloren geht.
        if !changes(&worktree).await?.is_empty() {
            commit_all(&worktree, &message).await?;
        }
        let files = lines(&git(project, &["diff", "--name-only", &format!("HEAD...{branch}")]).await?);
        self.remove_worktree(&item.agent_id).await;

        if files.is_empty() {
            let _ = git(project, &["branch", "-D", branch]).await;
            return Ok((Status::Unchanged, files));
        }
        if !item.merge {
            return Ok((Status::Kept, files));
        }

        let mut args = Vec::new();
        if git(project, &["config", "user.email"]).await.is_err() {
            args.extend(["-c", "user.name=codlero", "-c", "user.email=codlero@localhost"]);
        }
        args.extend(["merge", "--no-ff", "-m", &message, branch]);
        if let Err(err) = git(project, &args).await {
            let conflicts = lines(&git(project, &["diff", "--name-only", "--diff-filter=U"]).await?);
            if conflicts.is_empty() {
                return Err(err);
            }
            git(project, &["merge", "--abort"]).await?;
            return Ok((Status::Conflict, conflicts));
        }
        let _ = git(project, &["branch", "-D", branch]).await;
        Ok((Status::Merged, files))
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
        assert_eq!(state(&round.project).await.unwrap().changes, 0);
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
        assert_eq!(state(&round.project).await.unwrap().changes, 0);
        let kept = git(&round.project, &["show", "codlero/c1p1-a2:a.txt"]).await.unwrap();
        assert_eq!(kept, "von zwei");
    }

    #[tokio::test]
    async fn hebt_abgebrochene_arbeit_auf_und_sichert_offene_aenderungen() {
        let mut round = round("kept");
        round.prepare(&agents(&["a1"])).await.unwrap();
        round.finish(&[work("a1", true)]).await;

        fs::write(round.project.join("offen.txt"), "x").unwrap();
        assert_eq!(state(&round.project).await.unwrap().changes, 1);
        round.id = "c1p2".into();
        round.prepare(&agents(&["a1"])).await.unwrap();
        assert!(round.worktree("a1").join("offen.txt").exists());

        fs::write(round.worktree("a1").join("halb.txt"), "x").unwrap();
        let outcomes = round.finish(&[work("a1", false)]).await;
        assert_eq!(statuses(&outcomes), [&Status::Kept]);
        assert!(!round.project.join("halb.txt").exists());
        assert!(git(&round.project, &["show", "codlero/c1p2-a1:halb.txt"]).await.is_ok());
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
