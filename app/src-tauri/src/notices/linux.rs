// Notifications on Linux, through the desktop's own notification service. The app's entry among
// the applications (register.rs) gives them its name and icon.

use crate::flavor;

/// The desktop tells only the program that showed a notification about a click on it, so the section it would open goes nowhere.
pub fn show(text: &str, _section: Option<&str>) -> Result<String, String> {
    crate::register::with_the_system();
    let mut notice = notify_rust::Notification::new();
    notice.appname(flavor::APP).summary(flavor::APP).body(text).hint(notify_rust::Hint::DesktopEntry(flavor::IDENTIFIER.to_string()));
    match notice.show() {
        Ok(_) => Ok("shown".into()),
        Err(problem) => Err(format!("the desktop did not take the notification: {problem}")),
    }
}

/// A click on a notification is told only to the program that showed it, which has ended by then.
pub fn listen() {}

/// A Linux desktop shows notifications without asking first.
pub fn ask() {}

pub fn switched_off() -> bool {
    false
}

pub fn open_settings() {}
