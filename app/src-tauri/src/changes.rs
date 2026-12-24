// Tells the window when what the client keeps on this computer changes: a message that the
// watcher heard of, or a modelhum command that ran in a terminal or an AI session.
//
// The client replaces a file by a rename, so the folder is watched and not its files. Only a
// change of what a file says counts, because the watcher writes watch.json again about every 25
// seconds to show that it still runs (client/src/notices.ts).

use std::collections::hash_map::DefaultHasher;
use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};

use notify::{Config, EventKindMask, RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::Value;

const QUIET_AFTER_A_CHANGE: Duration = Duration::from_millis(100);
const LONGEST_WAIT_FOR_QUIET: Duration = Duration::from_secs(1);

/// The app's own files, and what the client keeps so that it asks the relay less often.
const NOT_SHOWN: [&str; 3] = ["app-relay.json", "app-told-joins.json", "relay-check.json"];
const WATCHER_STATE: &str = "watch.json";

/// Calls `changed` after each change in `folder`, for as long as the program runs.
pub fn watch(folder: PathBuf, changed: impl Fn() + Send + 'static) -> notify::Result<()> {
    fs::create_dir_all(&folder)?;
    let (tell, heard) = channel();
    // Without the events of a read, which on Linux this program's own reads would cause.
    let config = Config::default().with_event_kinds(EventKindMask::CORE);
    let mut watcher = RecommendedWatcher::new(
        move |_| {
            let _ = tell.send(());
        },
        config,
    )?;
    watcher.watch(&folder, RecursiveMode::NonRecursive)?;
    let mut known = contents(&folder);
    std::thread::spawn(move || {
        let _watcher = watcher;
        while heard.recv().is_ok() {
            wait_for_quiet(&heard);
            let now = contents(&folder);
            if now != known {
                known = now;
                changed();
            }
        }
    });
    Ok(())
}

fn wait_for_quiet(heard: &Receiver<()>) {
    let started = Instant::now();
    while started.elapsed() < LONGEST_WAIT_FOR_QUIET && heard.recv_timeout(QUIET_AFTER_A_CHANGE).is_ok() {}
}

/// A hash of what each file says. Some of the files hold keys, so their text is not kept.
fn contents(folder: &Path) -> BTreeMap<OsString, u64> {
    let Ok(entries) = fs::read_dir(folder) else { return BTreeMap::new() };
    entries
        .flatten()
        .map(|entry| (entry.file_name(), entry.path()))
        .filter(|(name, path)| path.extension().is_some_and(|kind| kind == "json") && !NOT_SHOWN.iter().any(|other| name == other))
        .filter_map(|(name, path)| {
            let text = fs::read(path).ok()?;
            let mut hash = DefaultHasher::new();
            match (name == WATCHER_STATE).then(|| serde_json::from_slice(&text).ok()).flatten() {
                Some(state) => without_heartbeats(state).to_string().hash(&mut hash),
                None => text.hash(&mut hash),
            }
            Some((name, hash.finish()))
        })
        .collect()
}

/// The watcher's state with only whether each heartbeat is there. A watcher that stops sets them to 0.
fn without_heartbeats(state: Value) -> Value {
    match state {
        Value::Object(fields) => Value::Object(
            fields
                .into_iter()
                .map(|(name, value)| {
                    let value = if name == "heartbeat" { Value::Bool(value.as_f64().is_some_and(|at| at > 0.0)) } else { without_heartbeats(value) };
                    (name, value)
                })
                .collect(),
        ),
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::watch;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::mpsc::{channel, Receiver};
    use std::time::{Duration, Instant};

    const LONG_ENOUGH: Duration = Duration::from_secs(10);
    const NOTHING_COMES: Duration = Duration::from_millis(1500);

    struct Home {
        folder: PathBuf,
        told: Receiver<Instant>,
    }

    impl Home {
        fn new(name: &str, files: &[(&str, &str)]) -> Home {
            let folder = std::env::temp_dir().join(format!("modelhum-changes-{}-{name}", std::process::id())).join("home");
            let _ = fs::remove_dir_all(&folder);
            for (file, text) in files {
                fs::create_dir_all(&folder).unwrap();
                fs::write(folder.join(file), text).unwrap();
            }
            let (tell, told) = channel();
            watch(folder.clone(), move || {
                let _ = tell.send(Instant::now());
            })
            .unwrap();
            // macOS can report what was written just before the watch began.
            while told.recv_timeout(Duration::from_millis(500)).is_ok() {}
            Home { folder, told }
        }

        fn write(&self, file: &str, text: &str) {
            replace(&self.folder, file, text);
        }

        fn is_told(&self) -> bool {
            self.told.recv_timeout(LONG_ENOUGH).is_ok()
        }

        fn is_told_nothing(&self) -> bool {
            self.told.recv_timeout(NOTHING_COMES).is_err()
        }
    }

    impl Drop for Home {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(self.folder.parent().unwrap());
        }
    }

    /// As writeAtomic in client/src/lib.ts does.
    fn replace(folder: &Path, file: &str, text: &str) {
        let made = folder.join(format!("{file}.1.tmp"));
        fs::write(&made, text).unwrap();
        fs::rename(made, folder.join(file)).unwrap();
    }

    fn watcher_state(heartbeat: u64, unread: &str) -> String {
        format!(r#"{{"pid":7,"heartbeat":{heartbeat},"agents":{{"claude":{{"heartbeat":{heartbeat},"requests":0,"unread":[{unread}]}}}}}}"#)
    }

    #[test]
    fn a_message_that_the_watcher_hears_of_is_told_and_its_heartbeat_is_not() {
        let home = Home::new("watcher", &[("watch.json", &watcher_state(1000, ""))]);
        home.write("watch.json", &watcher_state(26_000, ""));
        assert!(home.is_told_nothing(), "a heartbeat");
        home.write("watch.json", &watcher_state(27_000, r#"{"id":"msg_1"}"#));
        assert!(home.is_told(), "a message");
        home.write("watch.json", &watcher_state(0, r#"{"id":"msg_1"}"#));
        assert!(home.is_told(), "the watcher stopped");
    }

    #[test]
    fn a_command_that_changes_several_files_is_told_once() {
        let home = Home::new("command", &[("config.json", "{}")]);
        for file in ["channels.json", "keys.json", "opened.json"] {
            home.write(file, "[1]");
        }
        assert!(home.is_told());
        assert!(home.is_told_nothing(), "one command");
        fs::remove_file(home.folder.join("config.json")).unwrap();
        assert!(home.is_told(), "a reset");
    }

    #[test]
    fn a_file_that_says_the_same_or_that_the_window_does_not_show_is_not_told() {
        let home = Home::new("same", &[("keys.json", "[1]")]);
        home.write("keys.json", "[1]");
        home.write("relay-check.json", "{}");
        home.write("app-told-joins.json", "[]");
        home.write("watch.log", "a line");
        fs::create_dir_all(home.folder.join("logs")).unwrap();
        fs::write(home.folder.join("logs").join("app-state.json"), "{}").unwrap();
        assert!(home.is_told_nothing());
    }

    #[test]
    fn a_folder_that_is_not_there_yet_is_watched() {
        let home = Home::new("missing", &[]);
        home.write("config.json", "{}");
        assert!(home.is_told());
    }
}
