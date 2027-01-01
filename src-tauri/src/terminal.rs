//! Startet Shells in einem Pseudoterminal und reicht Ein- und Ausgabe weiter.

use std::{
    collections::HashMap,
    fmt::Display,
    io::{ErrorKind, Read, Write},
    path::Path,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        mpsc::{Sender, channel},
    },
    thread,
};

use portable_pty::{ChildKiller, CommandBuilder, PtySize, native_pty_system};
use serde_json::json;
use tauri::{
    AppHandle, State,
    ipc::{Channel, InvokeResponseBody},
};

const READ_BUFFER: usize = 16 * 1024;

pub enum Output {
    /// Rohe Bytes. Ein Zeichen kann über zwei Blöcke verteilt sein, erst xterm.js setzt es zusammen.
    Data(Vec<u8>),
    /// Kommt genau einmal und immer zuletzt.
    Exit(Option<u32>),
}

enum Input {
    Data(Vec<u8>),
    Resize(PtySize),
}

struct Session {
    input: Sender<Input>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

/// Alle laufenden Shells. Wird eine Sitzung hier entfernt, schließt sich auch ihr Pseudoterminal.
#[derive(Clone, Default)]
pub struct Terminals(Arc<Mutex<HashMap<String, Session>>>);

impl Terminals {
    fn sessions(&self) -> MutexGuard<'_, HashMap<String, Session>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn open(
        &self,
        id: String,
        command: CommandBuilder,
        size: PtySize,
        sink: impl Fn(Output) + Send + 'static,
    ) -> Result<(), String> {
        let pair = native_pty_system().openpty(size).map_err(failed)?;
        let mut reader = pair.master.try_clone_reader().map_err(failed)?;
        let mut writer = pair.master.take_writer().map_err(failed)?;
        let mut child = pair.slave.spawn_command(command).map_err(failed)?;
        // Sonst bleibt das Pseudoterminal offen, und das Lesen endet nie.
        drop(pair.slave);

        let (input, inputs) = channel();
        let killer = child.clone_killer();
        self.sessions().insert(id.clone(), Session { input, killer });

        // Schreiben und Größe ändern können blockieren, deshalb gehört das PTY einem eigenen Thread.
        let master = pair.master;
        thread::spawn(move || {
            for message in inputs {
                // Fehler heißen hier, dass die Shell gerade endet. Das meldet der Lese-Thread.
                match message {
                    Input::Data(data) => {
                        let _ = writer.write_all(&data).and_then(|()| writer.flush());
                    }
                    Input::Resize(size) => {
                        let _ = master.resize(size);
                    }
                }
            }
        });

        let terminals = self.clone();
        let waiter = thread::spawn(move || {
            let code = child.wait().ok().map(|status| status.exit_code());
            terminals.sessions().remove(&id);
            code
        });

        thread::spawn(move || {
            let mut buffer = vec![0; READ_BUFFER];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(count) => sink(Output::Data(buffer[..count].to_vec())),
                    Err(err) if err.kind() == ErrorKind::Interrupted => {}
                    Err(_) => break,
                }
            }
            sink(Output::Exit(waiter.join().ok().flatten()));
        });
        Ok(())
    }

    fn send(&self, id: &str, input: Input) -> Result<(), String> {
        self.sessions()
            .get(id)
            .and_then(|session| session.input.send(input).ok())
            .ok_or_else(|| "Das Terminal läuft nicht mehr.".into())
    }

    /// Beendet eine Shell. Läuft sie nicht mehr, gibt es nichts zu tun.
    pub fn close(&self, id: &str) {
        let session = self.sessions().remove(id);
        if let Some(mut session) = session {
            // portable-pty meldet unter Windows auch bei Erfolg einen Fehler.
            let _ = session.killer.kill();
        }
    }

    pub fn close_window(&self, label: &str) {
        let prefix = format!("{label}:");
        let ids: Vec<_> = self.sessions().keys()
            .filter(|id| id.starts_with(&prefix)).cloned().collect();
        for id in ids {
            self.close(&id);
        }
    }

    pub fn close_all(&self) {
        let sessions = std::mem::take(&mut *self.sessions());
        for mut session in sessions.into_values() {
            let _ = session.killer.kill();
        }
    }
}

fn failed(err: impl Display) -> String {
    format!("Das Terminal startet nicht: {err}")
}

fn shell(dir: &Path) -> CommandBuilder {
    let mut command = if cfg!(windows) {
        let mut command = CommandBuilder::new("powershell.exe");
        command.arg("-NoLogo");
        // Aus PowerShell 7 geerbt, verweist der Pfad auf Module, die hier nicht passen.
        command.env_remove("PSModulePath");
        command
    } else {
        let shell = std::env::var_os("SHELL").filter(|shell| !shell.is_empty());
        CommandBuilder::new(shell.unwrap_or_else(|| "/bin/sh".into()))
    };
    command.cwd(dir);
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.max(1),
        rows: rows.max(1),
        ..PtySize::default()
    }
}

// --- Kommandos ---

#[derive(serde::Deserialize)]
pub struct RunFile {
    path: String,
    revision: String,
}

fn candidates(python: bool, windows: bool) -> &'static [&'static str] {
    match (python, windows) {
        (false, _) => &["node"],
        (true, true) => &["python", "py", "python3"],
        (true, false) => &["python3", "python"],
    }
}

fn interpreter(python: bool) -> Result<CommandBuilder, String> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    for &name in candidates(python, cfg!(windows)) {
        for dir in std::env::split_paths(&path).filter(|p| p.is_absolute()) {
            let exe = dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
            if !exe.is_file() { continue; }
            let mut command = CommandBuilder::new(&exe);
            if !python { return Ok(command); }
            let mut probe = std::process::Command::new(&exe);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                probe.creation_flags(0x08000000);
                if exe.metadata().is_ok_and(|m| m.len() == 0) { continue; }
            }
            if name == "py" {
                probe.arg("-3");
                command.arg("-3");
            }
            if probe.arg("--version").output().is_ok_and(|out|
                out.status.success() && (out.stdout.starts_with(b"Python 3.") || out.stderr.starts_with(b"Python 3."))) {
                return Ok(command);
            }
        }
    }
    Err(if python { "Python 3 fehlt. Bitte python oder py -3 im PATH bereitstellen." }
        else { "Node.js fehlt. Bitte node im PATH bereitstellen." }.into())
}

fn run_command(dir: &Path, run: RunFile) -> Result<CommandBuilder, String> {
    let file = crate::files::resolve(dir, &run.path)?;
    let extension = |p: &Path| p.extension().and_then(|s| s.to_str()).unwrap_or_default().to_ascii_lowercase();
    let ext = extension(Path::new(&run.path));
    if !file.is_file() || extension(&file) != ext || !matches!(ext.as_str(), "py" | "js" | "mjs" | "cjs") {
        return Err("Nur Python- und JavaScript-Dateien können ausgeführt werden.".into());
    }
    let mut command = interpreter(ext == "py")?;
    if crate::files::read(dir, &run.path)?.revision.as_ref() != Some(&run.revision) {
        return Err("Die Datei wurde geändert. Bitte erneut laden.".into());
    }
    command.cwd(dir);
    // Node cannot load Windows verbatim paths returned by canonicalize().
    // A leading ./ also keeps names starting with '-' out of option parsing.
    command.arg(format!("./{}", run.path));
    Ok(command)
}

#[tauri::command]
pub async fn terminal_open(
    window: tauri::WebviewWindow,
    app: AppHandle,
    terminals: State<'_, Terminals>,
    id: String,
    project_path: String,
    cols: u16,
    rows: u16,
    output: Channel<InvokeResponseBody>,
    run: Option<RunFile>,
) -> Result<(), String> {
    let dir = crate::project_dir(&app, &project_path)?;
    let command = match run {
        Some(file) => run_command(&dir, file)?,
        None => shell(&dir),
    };
    terminals.open(format!("{}:{id}", window.label()), command, size(cols, rows), move |message| {
        // Nach einem Neuladen hört niemand mehr zu, die Shell wird dann ohnehin beendet.
        let _ = output.send(match message {
            Output::Data(data) => InvokeResponseBody::Raw(data),
            Output::Exit(code) => InvokeResponseBody::Json(json!({ "code": code }).to_string()),
        });
    })
}

#[tauri::command]
pub fn terminal_write(window: tauri::WebviewWindow, terminals: State<'_, Terminals>, id: String, data: String) -> Result<(), String> {
    terminals.send(&format!("{}:{id}", window.label()), Input::Data(data.into_bytes()))
}

#[tauri::command]
pub fn terminal_resize(window: tauri::WebviewWindow, terminals: State<'_, Terminals>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    terminals.send(&format!("{}:{id}", window.label()), Input::Resize(size(cols, rows)))
}

#[tauri::command]
pub fn terminal_close(window: tauri::WebviewWindow, terminals: State<'_, Terminals>, id: String) {
    terminals.close(&format!("{}:{id}", window.label()));
}

#[tauri::command]
pub fn terminal_close_all(window: tauri::WebviewWindow, terminals: State<'_, Terminals>) {
    terminals.close_window(window.label());
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::mpsc::{Receiver, RecvTimeoutError},
        time::{Duration, Instant},
    };

    const TIMEOUT: Duration = Duration::from_secs(60);
    const UP: &str = "\x1b[A";

    /// Spielt die Oberfläche: sammelt die Ausgabe und beantwortet die Frage nach der Cursorposition.
    struct Screen {
        terminals: Terminals,
        output: Receiver<Output>,
        seen: Vec<u8>,
    }

    impl Screen {
        fn open(dir: &Path) -> Self {
            Self::launch(shell(dir))
        }

        fn launch(command: CommandBuilder) -> Self {
            let (tx, output) = channel();
            let terminals = Terminals::default();
            terminals
                .open("t".into(), command, size(120, 30), move |message| {
                    let _ = tx.send(message);
                })
                .unwrap();
            Self { terminals, output, seen: Vec::new() }
        }

        fn write(&self, text: &str) {
            self.terminals.send("t", Input::Data(text.into())).unwrap();
        }

        fn text(&self) -> String {
            String::from_utf8_lossy(&self.seen).into_owned()
        }

        /// Liest weiter, bis `done` zutrifft. Liefert den Exit-Code, falls die Shell vorher endet.
        fn read_until(&mut self, done: impl Fn(&str) -> bool) -> Option<Option<u32>> {
            let start = Instant::now();
            while !done(&self.text()) {
                match self.output.recv_timeout(TIMEOUT.saturating_sub(start.elapsed())) {
                    Ok(Output::Data(data)) => {
                        self.seen.extend(&data);
                        if data.windows(4).any(|part| part == b"\x1b[6n") {
                            self.write("\x1b[1;1R");
                        }
                    }
                    Ok(Output::Exit(code)) => return Some(code),
                    Err(RecvTimeoutError::Timeout) => panic!("Zeit abgelaufen, bisher: {:?}", self.text()),
                    Err(RecvTimeoutError::Disconnected) => panic!("Ende ohne Meldung"),
                }
            }
            None
        }

        fn wait_for_exit(&mut self) -> Option<u32> {
            self.read_until(|_| false).unwrap()
        }
    }

    #[test]
    fn schliessen_betrifft_nur_eigene_terminals() {
        let dir = tempfile::tempdir().unwrap();
        let terminals = Terminals::default();
        for id in ["project-1:t", "project-10:t"] {
            terminals.open(id.into(), shell(dir.path()), size(80, 24), |_| {}).unwrap();
        }
        terminals.close_window("project-1");
        assert!(!terminals.sessions().contains_key("project-1:t"));
        assert!(terminals.sessions().contains_key("project-10:t"));
        terminals.close_window("project-10");
        assert!(terminals.sessions().is_empty());
    }

    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("codlero-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn interpreter_selection() {
        assert_eq!(candidates(true, true), ["python", "py", "python3"]);
        assert_eq!(candidates(true, false), ["python3", "python"]);
        assert_eq!(candidates(false, true), ["node"]);
    }

    #[test]
    fn run_ctrl_c() {
        if interpreter(true).is_err() { return; }
        let dir = temp("run-interrupt");
        let source = "import time\nprint('READY', flush=True)\ntime.sleep(12)";
        std::fs::write(dir.join("wait.py"), source).unwrap();
        let mut screen = Screen::launch(run_command(&dir, RunFile {
            path: "wait.py".into(),
            revision: crate::files::revision(source.as_bytes()),
        }).unwrap());
        assert!(screen.read_until(|s| s.contains("READY")).is_none());
        screen.write("\x03");
        assert_ne!(screen.wait_for_exit(), Some(0));
    }

    #[test]
    fn run_rejects_missing_changed_and_unsupported_files() {
        let dir = temp("run-invalid");
        for path in ["missing.py", "../outside.js", "changed.py", "wrong.cmd"] {
            if matches!(path, "changed.py" | "wrong.cmd") {
                std::fs::write(dir.join(path), "changed").unwrap();
            }
            assert!(run_command(&dir, RunFile { path: path.into(), revision: "old".into() }).is_err());
        }
    }

    #[test]
    fn run_files_interactive() {
        let dir = temp("run");
        std::fs::create_dir_all(dir.join("ä & ' $")).unwrap();
        for (ext, source) in [
            ("py", "print('READY'); print('answer=' + input())"),
            ("cjs", "console.log('READY'); process.stdin.once('data', x => { console.log('answer='+x); process.exit(0) })"),
        ] {
            if interpreter(ext == "py").is_err() {
                eprintln!("Kein Interpreter für {ext}, übersprungen");
                continue;
            }
            let path = format!("ä & ' $/-a ; % !.{ext}");
            std::fs::write(dir.join(&path), source).unwrap();
            let revision = crate::files::revision(source.as_bytes());
            let mut screen = Screen::launch(run_command(&dir, RunFile { path, revision }).unwrap());
            assert!(screen.read_until(|s| s.contains("READY")).is_none(), "{ext}: {}", screen.text());
            screen.write("42\r");
            assert_eq!(screen.wait_for_exit(), Some(0));
            assert!(screen.text().contains("answer=42"), "{}", screen.text());
            eprintln!("{ext}: Eingabe und Ausgabe erfolgreich");
        }
    }

    /// Rechnet in der Shell, damit das Echo der Eingabe nicht als Ergebnis durchgeht.
    fn sum(a: u32, b: u32) -> String {
        if cfg!(windows) {
            format!("\"summe=$({a}+{b})\"")
        } else {
            format!("echo \"summe=$(({a}+{b}))\"")
        }
    }

    #[test]
    fn fuehrt_befehle_im_projektordner_aus_und_meldet_das_ende() {
        let dir = temp("terminal");
        let mut screen = Screen::open(&dir);
        screen.write(&format!("{}\r", sum(1200, 34)));
        assert!(screen.read_until(|text| text.contains("summe=1234")).is_none());

        screen.terminals.send("t", Input::Resize(size(90, 20))).unwrap();
        screen.write("echo größe > da.txt\r");
        screen.write("exit 3\r");
        assert_eq!(screen.wait_for_exit(), Some(3));
        assert!(dir.join("da.txt").is_file());
        assert!(screen.terminals.send("t", Input::Data(vec![])).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn pfeil_hoch_holt_den_letzten_befehl_zurueck() {
        let mut screen = Screen::open(&temp("verlauf"));
        screen.write("$n = 40\r");
        screen.write("$n++; \"stand=$($n * 2)\"\r");
        screen.read_until(|text| text.contains("stand=82"));
        screen.write(&format!("{UP}\r"));
        screen.read_until(|text| text.contains("stand=84"));
        screen.terminals.close_all();
        screen.wait_for_exit();
    }

    #[test]
    fn schliessen_beendet_die_shell_und_ihre_programme() {
        let dir = temp("schliessen");
        let mut screen = Screen::open(&dir);
        let pulse = dir.join("puls.txt");
        let _ = std::fs::remove_file(&pulse);
        // Ein eigenes Programm in der Shell, das bis zum Ende immer weiter schreibt.
        screen.write(if cfg!(windows) {
            "powershell.exe -NoProfile -Command 'while (1) { Add-Content puls.txt x; Start-Sleep -Milliseconds 50 }'\r"
        } else {
            "sh -c 'while :; do echo x >> puls.txt; sleep 0.05; done'\r"
        });
        let start = Instant::now();
        while !pulse.is_file() {
            assert!(start.elapsed() < TIMEOUT, "Programm startet nicht");
            // Kurz lesen, damit die Frage nach der Cursorposition beantwortet wird.
            if let Ok(Output::Data(data)) = screen.output.recv_timeout(Duration::from_millis(100))
                && data.windows(4).any(|part| part == b"\x1b[6n")
            {
                screen.write("\x1b[1;1R");
            }
        }

        screen.terminals.close("t");
        screen.wait_for_exit();
        assert!(screen.terminals.sessions().is_empty());
        let length = || std::fs::metadata(&pulse).unwrap().len();
        thread::sleep(Duration::from_secs(1));
        let before = length();
        thread::sleep(Duration::from_secs(1));
        assert_eq!(length(), before, "das Programm läuft noch");
        screen.terminals.close("t");
    }
}
