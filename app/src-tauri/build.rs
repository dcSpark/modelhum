// The build puts three things into the app: its version, the relay it is for, and its Sentry
// address. A build without them is a development build, which says "dev", uses the relay that
// the source names, and has no Sentry address.
fn main() {
    println!("cargo:rerun-if-env-changed=MODELHUM_VERSION");
    println!("cargo:rerun-if-env-changed=MODELHUM_DEFAULT_RELAY");
    println!("cargo:rerun-if-env-changed=MODELHUM_APP_SENTRY_DSN");
    tauri_build::build()
}
