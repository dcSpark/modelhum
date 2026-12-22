// Opening at login on macOS. `modelhum app install` writes a launchd definition to
// ~/Library/LaunchAgents that starts this app with --background at each login. macOS lists it in
// System Settings, General, Login Items, under Allow in the Background, where the person can
// switch it off. launchd then does not start it, and only that page switches it back on.
//
// Windows and Linux have no such switch, so there Modelhum is never kept from opening at login.

/// Modelhum is set to open at login, and macOS keeps it from doing so until the person allows it.
#[cfg(target_os = "macos")]
pub fn switched_off() -> bool {
    use objc2_foundation::{NSString, NSURL};
    use objc2_service_management::{SMAppService, SMAppServiceStatus};
    // The definition that `modelhum app install` writes, in the home that the client uses.
    let definition = crate::place::user_home().join(format!("Library/LaunchAgents/{}.menu.plist", crate::flavor::IDENTIFIER));
    if !definition.exists() {
        return false;
    }
    let url = NSURL::fileURLWithPath(&NSString::from_str(&definition.to_string_lossy()));
    unsafe { SMAppService::statusForLegacyURL(&url) == SMAppServiceStatus::RequiresApproval }
}

#[cfg(not(target_os = "macos"))]
pub fn switched_off() -> bool {
    false
}

/// Opens Login Items in System Settings.
pub fn open_settings() {
    #[cfg(target_os = "macos")]
    unsafe {
        objc2_service_management::SMAppService::openSystemSettingsLoginItems();
    }
}
