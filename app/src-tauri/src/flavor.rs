// Which Modelhum this app is, and the names it has on a computer. build.rs takes them from the row
// of flavors.json that MODELHUM_FLAVOR names, production by default. client/src/flavor.ts gives
// the client and the window the same names, so that each flavor's app finds its own client, and
// two flavors on one computer share none.

/// The app's name, as a person sees it.
pub const APP: &str = env!("FLAVOR_APP");

/// The app's name in a file name: its program, and the files next to it.
pub const APP_FILE: &str = env!("FLAVOR_APP_FILE");

/// The name the app is known by to the system: its bundle on macOS, its notifications on
/// Windows, and its entry among the applications on Linux.
pub const IDENTIFIER: &str = env!("FLAVOR_IDENTIFIER");

/// The client's command.
pub const COMMAND: &str = env!("FLAVOR_COMMAND");

/// The folder in the person's home that keeps the client and its state.
pub const HOME: &str = env!("FLAVOR_HOME");

/// The relay of a build that names none.
pub const RELAY: &str = env!("FLAVOR_RELAY");

/// Where Clerk sends the browser back to after Google or GitHub. The app listens there.
pub const SIGN_IN_RETURN: &str = env!("FLAVOR_SIGN_IN_RETURN");

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::Path;
    use std::process::Command;

    #[test]
    fn the_names_are_those_that_client_names_ts_gives_the_flavor() {
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../client/names.ts");
        let printed = Command::new("node").arg(script).arg(env!("FLAVOR_NAME")).output().expect("node runs client/names.ts");
        assert!(printed.status.success(), "{}", String::from_utf8_lossy(&printed.stderr));
        let text = String::from_utf8(printed.stdout).expect("UTF-8");
        let given: HashMap<&str, &str> = text.lines().filter_map(|line| line.split_once('=')).map(|(name, value)| (name, value.trim_matches('\''))).collect();
        for (name, value) in [
            ("FLAVOR_APP", super::APP),
            ("FLAVOR_APP_FILE", super::APP_FILE),
            ("FLAVOR_ICONS", env!("FLAVOR_ICONS")),
            ("FLAVOR_IDENTIFIER", super::IDENTIFIER),
            ("FLAVOR_COMMAND", super::COMMAND),
            ("FLAVOR_HOME", super::HOME),
            ("FLAVOR_RELAY", super::RELAY),
            ("FLAVOR_SIGN_IN_RETURN", super::SIGN_IN_RETURN),
        ] {
            assert_eq!(given.get(name), Some(&value), "{name}");
        }
    }
}
