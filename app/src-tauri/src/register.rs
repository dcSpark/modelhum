// What the app tells the system about itself where no installer did. The installer only puts
// the app's file in Handoff's folder, so on Windows and Linux the app says the rest when it
// starts: that addresses starting with io.dcspark.handoff:// open it, which is how a sign-in
// service comes back, and the name and icon its notifications carry. On macOS all of that is
// in the app's bundle.
//
// A run for a test registers nothing: it must not change the person's own setup.

#[cfg(not(target_os = "macos"))]
use crate::{logs, place};

/// The app's icon, which is written next to Handoff's other files for the system to show.
#[cfg(not(target_os = "macos"))]
fn icon_file() -> Option<std::path::PathBuf> {
    let file = place::home().join("Handoff.png");
    let icon = include_bytes!("../icons/128x128@2x.png");
    if std::fs::read(&file).map(|there| there != icon).unwrap_or(true) {
        std::fs::create_dir_all(place::home()).ok()?;
        std::fs::write(&file, icon).ok()?;
    }
    Some(file)
}

#[cfg(target_os = "macos")]
pub fn with_the_system() {}

/// Linux: an entry among the person's applications, with the app's icon, which also says that
/// the app opens its addresses.
#[cfg(target_os = "linux")]
pub fn with_the_system() {
    use std::process::Command;
    // A value in a desktop entry's Exec line, quoted as the Desktop Entry Specification says: a
    // backslash before each character that a shell would read, itself written twice because
    // the line is first read as a string, and a percent sign written twice.
    let quoted = |value: &str| {
        let mut written = String::from("\"");
        for character in value.chars() {
            match character {
                '\\' => written.push_str("\\\\\\\\"),
                '"' | '`' | '$' => {
                    written.push_str("\\\\");
                    written.push(character);
                }
                '%' => written.push_str("%%"),
                other => written.push(other),
            }
        }
        written.push('"');
        written
    };
    let data = place::variable("XDG_DATA_HOME").map(std::path::PathBuf::from).unwrap_or_else(|| place::user_home().join(".local").join("share"));
    let applications = data.join("applications");
    let file = applications.join(format!("{}.desktop", place::IDENTIFIER));
    let program = place::this_program();
    let icon = icon_file().map(|file| format!("Icon={}\n", file.display())).unwrap_or_default();
    let entry = format!(
        "[Desktop Entry]\nType=Application\nName=Handoff\nComment=Messages between coding agents\nExec={} %u\n{icon}Terminal=false\nCategories=Development;\nMimeType=x-scheme-handler/{};\nStartupWMClass=Handoff\n",
        quoted(&program.to_string_lossy()),
        place::SCHEME
    );
    if std::fs::read_to_string(&file).map(|there| there == entry).unwrap_or(false) {
        return;
    }
    if std::fs::create_dir_all(&applications).and_then(|()| std::fs::write(&file, entry)).is_err() {
        return logs::write("could not write the app's entry among the applications, so a sign-in service cannot come back to it");
    }
    // Both are optional parts of a desktop. Without them the entry is still read at the next login.
    let _ = Command::new("update-desktop-database").arg(&applications).status();
    let _ = Command::new("xdg-mime").args(["default", &format!("{}.desktop", place::IDENTIFIER), &format!("x-scheme-handler/{}", place::SCHEME)]).status();
}

/// Windows: the address scheme, and the name and icon of the app's notifications, in the
/// person's own part of the registry.
#[cfg(windows)]
pub fn with_the_system() {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let written = (|| -> std::io::Result<()> {
        let classes = RegKey::predef(HKEY_CURRENT_USER).create_subkey("Software\\Classes")?.0;
        let program = place::this_program();
        let (scheme, _) = classes.create_subkey(place::SCHEME)?;
        scheme.set_value("", &"URL:Handoff")?;
        scheme.set_value("URL Protocol", &"")?;
        let (command, _) = scheme.create_subkey("shell\\open\\command")?;
        command.set_value("", &format!("\"{}\" \"%1\"", program.display()))?;
        // An app without an installer names itself for notifications here.
        let (notices, _) = classes.create_subkey(format!("AppUserModelId\\{}", place::IDENTIFIER))?;
        notices.set_value("DisplayName", &"Handoff")?;
        if let Some(icon) = icon_file() {
            notices.set_value("IconUri", &icon.to_string_lossy().into_owned())?;
        }
        Ok(())
    })();
    if let Err(problem) = written {
        logs::write(&format!("could not tell Windows about the app: {problem}"));
    }
}
