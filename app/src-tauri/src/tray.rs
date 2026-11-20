// The app's item in the tray: the menu bar on macOS, the notification area on Windows, and the
// panel on a Linux desktop that has one. It is there for as long as the app runs, also while
// the window is closed. Its number counts unread messages and contact requests that wait.

use serde::Deserialize;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Wry};

use crate::{show_window, tell, Told};

const ID: &str = "handoff";

/// What the window says the tray shows (Tray in app/src/backend.ts).
#[derive(Deserialize)]
pub struct Shows {
    /// The number next to the icon, where the system has room for one, or "".
    title: String,
    tooltip: String,
    /// The lines of the menu that only inform: who is signed in, and what waits.
    lines: Vec<String>,
}

fn menu(app: &AppHandle, lines: &[String]) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(app, "open", "Open Handoff", true, None::<&str>)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    for line in lines {
        menu.append(&MenuItem::new(app, line, false, None::<&str>)?)?;
    }
    if !lines.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(app, "updates", "Check for Updates…", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "quit", "Quit Handoff", true, None::<&str>)?)?;
    Ok(menu)
}

pub fn make(app: &AppHandle) -> tauri::Result<TrayIcon> {
    let mut tray = TrayIconBuilder::with_id(ID).tooltip("Handoff").menu(&menu(app, &["No unread messages".to_string()])?).on_menu_event(|app, event| match event.id().as_ref() {
        "open" => show_window(app),
        "updates" => {
            show_window(app);
            tell(app, Told::CheckUpdates);
        }
        "quit" => app.exit(0),
        _ => {}
    });
    if cfg!(target_os = "macos") {
        // One ink that the menu bar tints, as its other items are.
        tray = tray.icon(Image::from_bytes(include_bytes!("../icons/tray.png"))?).icon_as_template(true);
    } else if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    // On Windows a click on the item opens the window, and the menu is on the other button.
    #[cfg(windows)]
    {
        use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
        tray = tray.show_menu_on_left_click(false).on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_window(tray.app_handle());
            }
        });
    }
    tray.build(app)
}

/// Sets the number, the tooltip and the menu's lines. A run without a tray, as for one action, has nothing to set.
pub fn set(app: &AppHandle, shows: Shows) -> tauri::Result<()> {
    let Some(tray) = app.tray_by_id(ID) else { return Ok(()) };
    tray.set_menu(Some(menu(app, &shows.lines)?))?;
    // Windows has no place for a title next to the icon, and says so with an error.
    let _ = tray.set_title(if shows.title.is_empty() { None } else { Some(&shows.title) });
    let _ = tray.set_tooltip(Some(&shows.tooltip));
    Ok(())
}
