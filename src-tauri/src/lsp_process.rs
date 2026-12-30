use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};

pub struct Program {
    binary: PathBuf,
    script: Option<PathBuf>,
}

fn trusted(path: PathBuf, project: &Path) -> Option<PathBuf> {
    if !path.is_absolute() || !path.is_file() {
        return None;
    }
    let real = path.canonicalize().ok()?;
    if real.starts_with(project) || real.components().any(|c| c.as_os_str() == ".git") {
        return None;
    }
    Some(real)
}

pub fn detect(language: &str, project: &Path) -> Option<Program> {
    let mut bins = vec![];
    if cfg!(windows) {
        if let Some(dir) = env::var_os("ProgramFiles") {
            bins.push(PathBuf::from(dir).join("nodejs"))
        }
        if language == "rust" {
            let root = PathBuf::from(env::var_os("USERPROFILE")?).join(".rustup/toolchains");
            for entry in fs::read_dir(root).ok()?.flatten() {
                if entry.file_name().to_string_lossy().starts_with("stable-") {
                    bins.push(entry.path().join("bin"))
                }
            }
        }
    } else {
        bins.extend(["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"].map(PathBuf::from));
    }
    for bin in bins {
        if language == "rust" {
            if let Some(binary) = trusted(
                bin.join(format!("rust-analyzer{}", env::consts::EXE_SUFFIX)),
                project,
            ) {
                return Some(Program {
                    binary,
                    script: None,
                });
            }
            continue;
        }
        let Some(binary) = trusted(
            bin.join(format!("node{}", env::consts::EXE_SUFFIX)),
            project,
        ) else {
            continue;
        };
        let entry = match language {
            "typescript" => "typescript-language-server/lib/cli.mjs",
            "python" => "pyright/langserver.index.js",
            _ => return None,
        };
        let mut modules = vec![
            bin.join("node_modules"),
            bin.parent()?.join("lib/node_modules"),
        ];
        if cfg!(windows) {
            if let Some(dir) = env::var_os("APPDATA") {
                modules.push(PathBuf::from(dir).join("npm/node_modules"))
            }
        }
        for dir in modules {
            if let Some(script) = trusted(dir.join(entry), project) {
                if language == "typescript"
                    && trusted(dir.join("typescript/lib/tsserver.js"), project).is_none()
                {
                    continue;
                }
                return Some(Program {
                    binary,
                    script: Some(script),
                });
            }
        }
    }
    None
}

pub struct Server {
    pub child: Child,
    pub dir: PathBuf,
    #[cfg(windows)]
    job: job::Job,
}
#[cfg(all(test, windows))]
#[test]
fn drop_stops_node_and_removes_empty_workspace() {
    let node = PathBuf::from(env::var_os("ProgramFiles").unwrap()).join("nodejs/node.exe");
    if !node.is_file() {
        return;
    }
    let project = env::current_dir().unwrap().canonicalize().unwrap();
    let program = Program {
        binary: trusted(node, &project).unwrap(),
        script: None,
    };
    let mut server = program
        .spawn(&format!("test-{}", std::process::id()), &project)
        .unwrap();
    let dir = server.dir.clone();
    assert!(server.child.try_wait().unwrap().is_none());
    drop(server);
    assert!(!dir.exists());
}
impl Drop for Server {
    fn drop(&mut self) {
        #[cfg(windows)]
        self.job.close();
        #[cfg(unix)]
        unsafe {
            unsafe extern "C" {
                fn kill(pid: i32, sig: i32) -> i32;
            }
            kill(-(self.child.id() as i32), 9);
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir(&self.dir);
    }
}
impl Program {
    pub fn spawn(self, id: &str, project: &Path) -> Result<Server, String> {
        let err = "Sprachserver konnte nicht sicher gestartet werden.";
        let parent = env::temp_dir().canonicalize().map_err(|_| err)?;
        if parent.starts_with(project) {
            return Err(err.into());
        }
        let dir = parent.join(format!("codlero-lsp-{id}"));
        fs::create_dir(&dir).map_err(|_| err)?;
        let mut cmd = Command::new(&self.binary);
        cmd.current_dir(&dir)
            .env_clear()
            .env("HOME", &dir)
            .env("USERPROFILE", &dir)
            .env("TEMP", &dir)
            .env("TMP", &dir)
            .env("PATH", self.binary.parent().unwrap())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(script) = self.script {
            cmd.arg(script).arg("--stdio");
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
            if let Some(root) = env::var_os("SystemRoot") {
                cmd.env("SystemRoot", root);
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        let mut child = cmd.spawn().map_err(|_| {
            let _ = fs::remove_dir(&dir);
            err
        })?;
        #[cfg(windows)]
        let job = job::Job::attach(&child).ok_or_else(|| {
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_dir(&dir);
            err
        })?;
        Ok(Server {
            child,
            dir,
            #[cfg(windows)]
            job,
        })
    }
}

#[cfg(windows)]
mod job {
    use std::{ffi::c_void, os::windows::io::AsRawHandle, process::Child};
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(attrs: *const c_void, name: *const u16) -> isize;
        fn AssignProcessToJobObject(job: isize, process: *mut c_void) -> i32;
        fn TerminateJobObject(job: isize, code: u32) -> i32;
        fn CloseHandle(handle: isize) -> i32;
    }
    pub struct Job(isize);
    impl Job {
        pub fn attach(child: &Child) -> Option<Self> {
            // All handles are owned here except the borrowed live child handle.
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if handle == 0 {
                    return None;
                }
                if AssignProcessToJobObject(handle, child.as_raw_handle()) == 0 {
                    CloseHandle(handle);
                    return None;
                }
                Some(Self(handle))
            }
        }
        pub fn close(&mut self) {
            unsafe {
                TerminateJobObject(self.0, 1);
                CloseHandle(self.0);
            }
        }
    }
}
