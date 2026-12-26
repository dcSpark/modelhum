// Runs the modelhum client that is installed on this computer. Everything that changes this
// computer, its agents or its devices goes through it, so that its rules stay in one place.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;

use crate::{flavor, logs, place, telemetry};

#[derive(Serialize)]
pub struct Output {
    pub code: i32,
    pub out: String,
    pub err: String,
    /// False when there was no client to run.
    pub launched: bool,
}

/// The variables that AI programs set for the commands they run. The app is no AI program,
/// whatever started it, yet an app opened from a shell inside Claude Code carries that shell's
/// variables, and a client it runs with them takes itself for one and refuses
/// `modelhum conversations`. So the app removes them from its own environment at launch and from
/// every program it starts. The names cover MARKS in client/src/lib.ts, which is how the client
/// tells an agent program.
pub fn is_agent_variable(name: &str) -> bool {
    name == "CLAUDECODE" || ["CLAUDE_CODE_", "CODEX_", "OPENCLAW_"].iter().any(|prefix| name.starts_with(prefix))
}

/// Removes them from this process, and gives the names of those it removed. Called first, while
/// the app is still one thread.
pub fn remove_agent_variables() -> Vec<String> {
    let mut names: Vec<String> = std::env::vars_os().filter_map(|(name, _)| name.into_string().ok()).filter(|name| is_agent_variable(name)).collect();
    names.sort();
    for name in &names {
        std::env::remove_var(name);
    }
    names
}

/// The client in Modelhum's folder, or the one a test names. A test can name a runtime and a
/// script, separated by a newline.
fn command() -> Vec<String> {
    command_for(place::variable("MODELHUM_BIN"), &place::home())
}

/// The client that MODELHUM_BIN names, else the one in `home`, the folder of MODELHUM_HOME.
fn command_for(named: Option<String>, home: &Path) -> Vec<String> {
    if let Some(named) = named {
        return named.split('\n').map(str::to_string).collect();
    }
    let program = if cfg!(windows) { format!("{}.exe", flavor::COMMAND) } else { flavor::COMMAND.to_string() };
    let installed: PathBuf = home.join("bin").join(program);
    vec![installed.to_string_lossy().into_owned()]
}

/// A program the app starts, without an AI program's variables, and on Windows without a
/// console window of its own.
pub fn program(name: &str) -> Command {
    let mut starting = Command::new(name);
    for (variable, _) in std::env::vars_os() {
        if variable.to_str().is_some_and(is_agent_variable) {
            starting.env_remove(variable);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        starting.creation_flags(CREATE_NO_WINDOW);
    }
    starting
}

pub fn run(args: &[String], input: Option<&str>, only_files: bool) -> Output {
    let command = command();
    let mut starting = program(&command[0]);
    starting.args(&command[1..]).args(args);
    // The app is neither Claude Code nor Codex, whatever it was started from. The client acts as
    // no program's agent, and `modelhum channels`, which refuses inside an agent program,
    // sees none of their variables.
    starting.env("MODELHUM_HARNESS", "none").env("NODE_NO_WARNINGS", "1");
    // Changing "open at login" from inside the app only writes or removes the definition.
    if only_files {
        starting.env("MODELHUM_SERVICE_DRY_RUN", "1");
    }
    if crate::one_action() {
        starting.env("MODELHUM_SENTRY_DSN", "off");
        // No person clicks in such a run, so the client does not count its approvals as the person's.
        starting.env("MODELHUM_ONE_ACTION", "1");
    }
    starting.stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = match starting.spawn() {
        Ok(child) => child,
        Err(problem) => {
            logs::write(&format!("could not start the client {}: {problem}", command[0]));
            if problem.kind() != std::io::ErrorKind::NotFound {
                telemetry::problem("the client could not start", problem.kind());
            }
            return Output { code: 127, out: String::new(), err: String::new(), launched: false };
        }
    };
    if let (Some(text), Some(mut stdin)) = (input, child.stdin.take()) {
        // Written from a thread of its own, so that a client that prints much before it reads does not wait for the app.
        let text = text.to_string();
        std::thread::spawn(move || {
            let _ = stdin.write_all(text.as_bytes());
        });
    }
    match child.wait_with_output() {
        Ok(ended) => {
            let code = ended.status.code().unwrap_or(1);
            let err = String::from_utf8_lossy(&ended.stderr).into_owned();
            // What it printed on standard output is left out of the log: that is where message text goes.
            if code != 0 {
                logs::write(&format!("modelhum {} ended with {code}: {}", args.join(" "), err.chars().take(500).collect::<String>()));
                telemetry::client_ended(args, code);
            }
            Output { code, out: String::from_utf8_lossy(&ended.stdout).into_owned(), err, launched: true }
        }
        Err(problem) => {
            logs::write(&format!("the client {} gave no answer: {problem}", command[0]));
            telemetry::problem("the client gave no answer", problem.kind());
            Output { code: 1, out: String::new(), err: format!("modelhum: the client gave no answer ({problem})"), launched: true }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{command_for, is_agent_variable};
    use crate::flavor;
    use std::path::Path;

    #[test]
    fn the_client_is_the_one_in_modelhum_home_unless_a_test_names_another() {
        let home = Path::new("/tmp/custom home/.modelhum");
        let program = if cfg!(windows) { format!("{}.exe", flavor::COMMAND) } else { flavor::COMMAND.to_string() };
        assert_eq!(command_for(None, home), vec![home.join("bin").join(program).to_string_lossy().into_owned()]);
        assert_eq!(command_for(Some("/tmp/override".into()), home), vec!["/tmp/override".to_string()]);
        assert_eq!(command_for(Some("node\nclient/src/modelhum.ts".into()), home), vec!["node".to_string(), "client/src/modelhum.ts".to_string()]);
    }

    #[test]
    fn the_variables_of_ai_programs_are_told_from_others() {
        for name in ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CODEX_THREAD_ID", "CODEX_SANDBOX", "OPENCLAW_SHELL"] {
            assert!(is_agent_variable(name), "{name}");
        }
        for name in ["MODELHUM_HOME", "CLAUDE", "CLAUDECODE_", "PATH", "HOME", "XCODEX_HOME"] {
            assert!(!is_agent_variable(name), "{name}");
        }
    }
}
