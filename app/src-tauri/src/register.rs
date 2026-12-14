// What the app tells the system about itself where no installer did. The installer only puts
// the app's file in Modelhum's folder, so on Windows and Linux the app says the rest when it
// starts: that addresses starting with io.dcspark.modelhum:// open it, which is how a sign-in
// service comes back, and the name and icon its notifications carry. On macOS all of that is
// in the app's bundle.
//
// A run for a test registers nothing: it must not change the person's own setup.

#[cfg(not(target_os = "macos"))]
use crate::{flavor, logs, place};

/// The app's icon, which is written next to Modelhum's other files for the system to show.
#[cfg(not(target_os = "macos"))]
fn icon_file() -> Option<std::path::PathBuf> {
    let file = place::home().join(format!("{}.png", flavor::APP_FILE));
    let icon = include_bytes!(concat!("../", env!("FLAVOR_ICONS"), "/128x128@2x.png"));
    if std::fs::read(&file).map(|there| there != icon).unwrap_or(true) {
        std::fs::create_dir_all(place::home()).ok()?;
        std::fs::write(&file, icon).ok()?;
    }
    Some(file)
}

#[cfg(target_os = "macos")]
pub fn with_the_system() {}

/// A value in a desktop entry's Exec line, quoted as the Desktop Entry Specification says: a
/// backslash before each character that a shell would read, itself written twice because the
/// line is first read as a string, and a percent sign written twice.
#[cfg(any(target_os = "linux", test))]
fn desktop_quoted(value: &str) -> String {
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
}

/// The app's entry among the applications. A MODELHUM_HOME that the app was started with, which
/// the desktop's own environment may not have, goes with it, as the client's autostart entry
/// carries it, so that the app opened from the menu finds the same setup.
#[cfg(any(target_os = "linux", test))]
fn desktop_entry(program: &str, home: Option<&str>, icon: Option<&str>) -> String {
    let home = home.map(|home| format!("env {} ", desktop_quoted(&format!("MODELHUM_HOME={home}")))).unwrap_or_default();
    let icon = icon.map(|icon| format!("Icon={icon}\n")).unwrap_or_default();
    format!(
        "[Desktop Entry]\nType=Application\nName={}\nComment=Messages between coding agents\nExec={home}{} %u\n{icon}Terminal=false\nCategories=Development;\nMimeType=x-scheme-handler/{};\nStartupWMClass={}\n",
        crate::flavor::APP,
        desktop_quoted(program),
        crate::place::SCHEME,
        crate::flavor::APP_FILE
    )
}

/// Linux: an entry among the person's applications, with the app's icon, which also says that
/// the app opens its addresses.
#[cfg(target_os = "linux")]
pub fn with_the_system() {
    use std::process::Command;
    let data = place::variable("XDG_DATA_HOME").map(std::path::PathBuf::from).unwrap_or_else(|| place::user_home().join(".local").join("share"));
    let applications = data.join("applications");
    let file = applications.join(format!("{}.desktop", flavor::IDENTIFIER));
    let icon = icon_file().map(|file| file.display().to_string());
    let entry = desktop_entry(&place::this_program().to_string_lossy(), place::variable("MODELHUM_HOME").as_deref(), icon.as_deref());
    if std::fs::read_to_string(&file).map(|there| there == entry).unwrap_or(false) {
        return;
    }
    if std::fs::create_dir_all(&applications).and_then(|()| std::fs::write(&file, entry)).is_err() {
        return logs::write("could not write the app's entry among the applications, so a sign-in service cannot come back to it");
    }
    // Both are optional parts of a desktop. Without them the entry is still read at the next login.
    let _ = Command::new("update-desktop-database").arg(&applications).status();
    let _ = Command::new("xdg-mime").args(["default", &format!("{}.desktop", flavor::IDENTIFIER), &format!("x-scheme-handler/{}", place::SCHEME)]).status();
}

/// The command that Windows runs for one of the app's addresses, which it puts in place of %1. A
/// MODELHUM_HOME that the app was started with goes with it as --home: Windows starts the app with
/// none of the environment of the shell that set it up, and an address can hold a % that cmd
/// would read, so it is an argument rather than a variable that cmd sets. A path on Windows
/// holds no quote.
#[cfg(any(windows, test))]
fn windows_open_command(program: &str, home: Option<&str>) -> String {
    match home {
        Some(home) => format!("\"{program}\" --home \"{home}\" \"%1\""),
        None => format!("\"{program}\" \"%1\""),
    }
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
        scheme.set_value("", &format!("URL:{}", flavor::APP))?;
        scheme.set_value("URL Protocol", &"")?;
        let (command, _) = scheme.create_subkey("shell\\open\\command")?;
        command.set_value("", &windows_open_command(&program.to_string_lossy(), place::variable("MODELHUM_HOME").as_deref()))?;
        // An app without an installer names itself for notifications here.
        let (notices, _) = classes.create_subkey(format!("AppUserModelId\\{}", flavor::IDENTIFIER))?;
        notices.set_value("DisplayName", &flavor::APP)?;
        if let Some(icon) = icon_file() {
            notices.set_value("IconUri", &icon.to_string_lossy().into_owned())?;
        }
        Ok(())
    })();
    if let Err(problem) = written {
        logs::write(&format!("could not tell Windows about the app: {problem}"));
    }
}

#[cfg(test)]
mod tests {
    use super::{desktop_entry, windows_open_command};

    #[test]
    fn the_windows_handler_names_a_modelhum_home_that_the_app_was_started_with() {
        assert_eq!(windows_open_command("C:\\Users\\Ana\\.modelhum\\Modelhum.exe", None), "\"C:\\Users\\Ana\\.modelhum\\Modelhum.exe\" \"%1\"");
        assert_eq!(windows_open_command("C:\\Modelhum\\Modelhum.exe", Some("D:\\Modelhum home")), "\"C:\\Modelhum\\Modelhum.exe\" --home \"D:\\Modelhum home\" \"%1\"");
    }

    #[test]
    fn the_linux_entry_carries_a_modelhum_home_that_the_app_was_started_with() {
        let plain = desktop_entry("/home/ana/.modelhum/Modelhum.AppImage", None, None);
        assert!(plain.contains("\nExec=\"/home/ana/.modelhum/Modelhum.AppImage\" %u\n"), "{plain}");
        let custom = desktop_entry("/opt/h $1/Modelhum.AppImage", Some("/srv/modelhum 100%"), Some("/srv/modelhum/Modelhum.png"));
        assert!(custom.contains("\nExec=env \"MODELHUM_HOME=/srv/modelhum 100%%\" \"/opt/h \\\\$1/Modelhum.AppImage\" %u\n"), "{custom}");
        assert!(custom.contains("\nIcon=/srv/modelhum/Modelhum.png\n"), "{custom}");
    }
}
