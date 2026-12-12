// The build puts four things into the app: the names of its flavor, its version, the relay it is
// for, and its Sentry address. A build without the last three is a development build, which says
// "dev", uses its flavor's relay, and has no Sentry address.

use std::collections::BTreeMap;

/// A flavor's row of flavors.json, as far as the app uses it.
#[derive(serde::Deserialize)]
struct Row {
    app: String,
    identifier: String,
    command: String,
    home: String,
    relay: String,
    #[serde(rename = "signInReturn")]
    sign_in_return: String,
}

/// The names that src/flavor.rs gives the program, derived as flavorNamed in client/src/flavor.ts
/// derives them, under the names that client/names.ts prints them with.
fn names(flavor: &str, row: &Row) -> [(&'static str, String); 9] {
    [
        ("FLAVOR_NAME", flavor.to_string()),
        ("FLAVOR_APP", row.app.clone()),
        ("FLAVOR_APP_FILE", row.app.replace(' ', "-")),
        ("FLAVOR_ICONS", if flavor == "production" { "icons".to_string() } else { format!("icons-{flavor}") }),
        ("FLAVOR_IDENTIFIER", row.identifier.clone()),
        ("FLAVOR_COMMAND", row.command.clone()),
        ("FLAVOR_HOME", row.home.clone()),
        ("FLAVOR_RELAY", row.relay.clone()),
        ("FLAVOR_SIGN_IN_RETURN", row.sign_in_return.clone()),
    ]
}

fn main() {
    println!("cargo:rerun-if-env-changed=MODELHUM_FLAVOR");
    println!("cargo:rerun-if-changed=../../flavors.json");
    println!("cargo:rerun-if-env-changed=MODELHUM_VERSION");
    println!("cargo:rerun-if-env-changed=MODELHUM_DEFAULT_RELAY");
    println!("cargo:rerun-if-env-changed=MODELHUM_APP_SENTRY_DSN");
    let flavor = std::env::var("MODELHUM_FLAVOR").ok().filter(|flavor| !flavor.is_empty()).unwrap_or_else(|| "production".to_string());
    let text = std::fs::read_to_string("../../flavors.json").expect("the app is built from the repository, which has flavors.json at its root");
    let table: BTreeMap<String, Row> = serde_json::from_str(&text).expect("flavors.json has a row of names for each flavor");
    let Some(row) = table.get(&flavor) else {
        panic!("MODELHUM_FLAVOR is {flavor}, and Modelhum has only the flavors {}.", table.keys().cloned().collect::<Vec<_>>().join(" and "));
    };
    for (name, value) in names(&flavor, row) {
        println!("cargo:rustc-env={name}={value}");
    }
    tauri_build::build()
}
