// The build puts two things into the app: its version, and the relay it is for. A build without
// them is a development build, which says "dev" and uses the relay that the source names.
fn main() {
    println!("cargo:rerun-if-env-changed=HANDOFF_VERSION");
    println!("cargo:rerun-if-env-changed=HANDOFF_DEFAULT_RELAY");
    tauri_build::build()
}
