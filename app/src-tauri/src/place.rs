// Where things are on this computer: the person's home folder, Modelhum's own folder in it, and
// the app. The client keeps the same places in client/src/lib.ts.

use std::path::PathBuf;

use crate::flavor;

/// What comes before `://` in an address that opens the app: a sign-in service on its way back,
/// or a click on a notification.
pub const SCHEME: &str = flavor::IDENTIFIER;

/// The app's version, which the build puts in. A build from the source says "dev".
pub fn version() -> &'static str {
    match option_env!("MODELHUM_VERSION") {
        Some(version) if !version.is_empty() => version,
        _ => "dev",
    }
}

/// The relay the app was built for. The person's sign-in is used only there.
pub fn built_in_relay() -> &'static str {
    match option_env!("MODELHUM_DEFAULT_RELAY") {
        Some(relay) if !relay.is_empty() => relay,
        _ => flavor::RELAY,
    }
}

pub fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

/// A variable of the environment, when it is set to something.
pub fn variable(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

/// The person's home folder.
pub fn user_home() -> PathBuf {
    let named = if cfg!(windows) { variable("USERPROFILE") } else { variable("HOME") };
    #[allow(deprecated)]
    named.map(PathBuf::from).or_else(std::env::home_dir).unwrap_or_else(|| PathBuf::from("."))
}

/// Where Modelhum keeps its state: the flavor's folder in the person's home, such as ~/.modelhum,
/// or the folder that MODELHUM_HOME names.
pub fn home() -> PathBuf {
    variable("MODELHUM_HOME").map(PathBuf::from).unwrap_or_else(|| user_home().join(flavor::HOME))
}

/// The app as the installer puts it. On macOS that is where this one runs, in Applications, which
/// the installer replaces in place. On Windows it is a program, and on Linux an AppImage, next to
/// the client in Modelhum's folder.
pub fn installed_app() -> PathBuf {
    if cfg!(target_os = "macos") {
        // The program is <app>.app/Contents/MacOS/<app file>.
        return std::env::current_exe().ok().and_then(|program| program.ancestors().nth(3).map(PathBuf::from)).unwrap_or_else(|| PathBuf::from(format!("/Applications/{}.app", flavor::APP)));
    }
    home().join(format!("{}.{}", flavor::APP_FILE, if cfg!(windows) { "exe" } else { "AppImage" }))
}

/// What starts this app again: the AppImage it runs from on Linux, and else its own program.
pub fn this_program() -> PathBuf {
    if cfg!(target_os = "linux") {
        if let Some(image) = variable("APPIMAGE") {
            return PathBuf::from(image);
        }
    }
    std::env::current_exe().unwrap_or_else(|_| PathBuf::from(flavor::APP_FILE))
}
