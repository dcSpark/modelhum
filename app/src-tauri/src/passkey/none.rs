// This system has no passkeys for a desktop app.

use super::{Ceremony, Credential};

pub(super) fn available() -> bool {
    false
}

pub(super) async fn ask(_window: tauri::WebviewWindow, _ceremony: Ceremony) -> Result<Option<Credential>, String> {
    Err("This system has no passkeys.".into())
}
