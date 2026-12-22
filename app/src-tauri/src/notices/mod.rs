// Desktop notifications, shown as the Modelhum app.
//
// The watcher is the modelhum client running in the background. When it learns of a new message
// it runs this app's program with --notify and the text. That run hands the notification to the
// system and ends, without the app's window or its item in the tray. Because the program is the
// app's own, the notification carries the app's name and icon, and a click on it opens the app
// on the person's conversations, where the system can tell the app about a click.
//
// The client builds the text from counts and addresses. Nothing a sender wrote is in it.

use std::io::Write;

use crate::{flavor, logs, place};

#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod system;
#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod system;
#[cfg(windows)]
#[path = "windows.rs"]
mod system;

pub use system::{ask, listen, open_settings, switched_off};

/// Whether this run may talk to the system's notification service. A run for a test does not.
pub fn live() -> bool {
    place::variable("MODELHUM_NOTIFY_LOG").is_none() && !crate::one_action()
}

/// Says on standard error how the run went, for a person who runs it by hand, and ends it.
pub fn end(code: i32, how: &str) -> ! {
    trace(&format!("notify: {how}"));
    eprintln!("{how}");
    std::process::exit(code)
}

/// Writes a line to the file a developer named with MODELHUM_TRACE_FILE. It is how a request
/// that reaches the app is followed, since nothing else shows it outside the window.
pub fn trace(line: &str) {
    let Some(file) = place::variable("MODELHUM_TRACE_FILE") else { return };
    if let Ok(mut trace) = std::fs::OpenOptions::new().create(true).append(true).open(file) {
        let _ = writeln!(trace, "{line}");
    }
}

/// `Modelhum --notify <text> [--section <name>]`: shows one notification and ends the program. A
/// click on it opens the app on that section, where the system tells the app about a click.
pub fn show(text: &str, section: Option<&str>) -> ! {
    if text.is_empty() {
        end(1, &format!("usage: {} --notify <text> [--section <name>]", flavor::APP_FILE));
    }
    // Tests collect notifications in a file instead of showing them, as the client does.
    if let Some(log) = place::variable("MODELHUM_NOTIFY_LOG") {
        let written = std::fs::OpenOptions::new().create(true).append(true).open(&log).and_then(|mut file| writeln!(file, "{text}"));
        match written {
            Ok(()) => end(0, &format!("written to {log}")),
            Err(_) => end(2, &format!("could not write {log}")),
        }
    }
    // Shown: the system took the notification, or the person has switched Modelhum's notifications
    // off, which is theirs to decide. Not shown: the watcher then shows it its own way.
    match system::show(text, section) {
        Ok(how) => end(0, &how),
        Err(how) => {
            logs::write(&format!("a notification was not shown: {how}"));
            end(2, &how)
        }
    }
}
