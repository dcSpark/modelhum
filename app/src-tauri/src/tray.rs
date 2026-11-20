// The app's item in the tray: the menu bar on macOS, the notification area on Windows, and the
// panel on a Linux desktop that has one. It is there for as long as the app runs, also while
// the window is closed. Its number counts unread messages and contact requests that wait.

use serde::Deserialize;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Wry};

use crate::{show_window, tell, Told};

const ID: &str = "handoff";

/// A row of the menu (TrayRow in app/src/backend.ts). One with an id is a button, whose click the
/// window hears. One without only informs.
#[derive(Deserialize)]
pub struct Row {
    id: Option<String>,
    text: String,
}

/// What the window says the tray shows (Tray in app/src/backend.ts).
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Shows {
    /// The number next to the icon, where the system has room for one, or "".
    title: String,
    tooltip: String,
    /// The groups between Open Handoff and the menu's own actions: who is signed in, and what waits.
    groups: Vec<Vec<Row>>,
    /// Whether Open at Login is ticked.
    at_login: bool,
}

fn menu(app: &AppHandle, shows: &Shows) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(app, "open", "Open Handoff", true, None::<&str>)?)?;
    for group in &shows.groups {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        for row in group {
            match &row.id {
                Some(id) => menu.append(&MenuItem::with_id(app, id.as_str(), &row.text, true, None::<&str>)?)?,
                None => menu.append(&MenuItem::new(app, &row.text, false, None::<&str>)?)?,
            }
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(app, "show:add-ai", "Add an AI…", true, None::<&str>)?)?;
    menu.append(&CheckMenuItem::with_id(app, "open-at-login", "Open at Login", true, shows.at_login, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "quit", "Quit Handoff", true, None::<&str>)?)?;
    Ok(menu)
}

pub fn make(app: &AppHandle) -> tauri::Result<TrayIcon> {
    let mut tray = TrayIconBuilder::with_id(ID).tooltip("Handoff").menu(&menu(app, &Shows::default())?).on_menu_event(|app, event| match event.id().as_ref() {
        "open" => show_window(app),
        "quit" => app.exit(0),
        // The window says what each row does. One that opens the window on something says so by its id.
        id => {
            if id.starts_with("show:") {
                show_window(app);
            }
            tell(app, Told::Menu { id: id.to_string() });
        }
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

/// Sets the number, the tooltip and the menu. A run without a tray, as for one action, has nothing to set.
pub fn set(app: &AppHandle, shows: Shows) -> tauri::Result<()> {
    let Some(tray) = app.tray_by_id(ID) else { return Ok(()) };
    tray.set_menu(Some(menu(app, &shows)?))?;
    // Windows has no place for a title next to the icon, and says so with an error.
    let _ = tray.set_title(if shows.title.is_empty() { None } else { Some(&shows.title) });
    let _ = tray.set_tooltip(Some(&shows.tooltip));
    Ok(())
}
