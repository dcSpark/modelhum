// The app's item in the tray: the menu bar on macOS, the notification area on Windows, and the
// panel on a Linux desktop that has one. It is there for as long as the app runs, also while
// the window is closed. Its number counts unread messages and contact requests that wait.

use serde::Deserialize;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, IconMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Wry};

use crate::{flavor, show_window, tell, Told};

const ID: &str = flavor::COMMAND;

/// A row of the menu (TrayRow in app/src/backend.ts). One with an id is a button, whose click the
/// window hears. One without only informs.
#[derive(Deserialize)]
pub struct Row {
    id: Option<String>,
    text: String,
    /// The dot before a channel's row (TrayDot in app/src/backend.ts).
    #[serde(default)]
    dot: Option<Dot>,
}

/// How a channel stands, as Channels marks it: a green dot while it is active, a dashed ring while
/// it waits for its other side, and a grey dot while it is idle.
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Dot {
    Active,
    Waiting,
    Idle,
}

impl Dot {
    /// The dot, drawn here, so that no picture file is needed. macOS shows a menu's pictures 18
    /// points high, which is 36 pixels on its screens, and the other systems show them as they are.
    fn image(self) -> Image<'static> {
        let side: u32 = if cfg!(target_os = "macos") { 36 } else { 16 };
        let centre = side as f32 / 2.0;
        let radius = side as f32 * 0.22;
        let ring = side as f32 / 18.0;
        let (red, green, blue) = match self {
            Dot::Active => (7, 218, 116),
            Dot::Waiting | Dot::Idle => (142, 142, 147),
        };
        let mut rgba = Vec::with_capacity((side * side * 4) as usize);
        for y in 0..side {
            for x in 0..side {
                let (dx, dy) = (x as f32 + 0.5 - centre, y as f32 + 0.5 - centre);
                let distance = (dx * dx + dy * dy).sqrt();
                let cover = match self {
                    Dot::Active | Dot::Idle => radius + 0.5 - distance,
                    Dot::Waiting => {
                        // Six dashes, as the dashed ring of a waiting channel in the window.
                        let twelfth = ((dy.atan2(dx) + std::f32::consts::PI) / (std::f32::consts::PI / 6.0)) as u32;
                        if twelfth.is_multiple_of(2) {
                            ring / 2.0 + 0.5 - (distance - radius).abs()
                        } else {
                            0.0
                        }
                    }
                };
                rgba.extend_from_slice(&[red, green, blue, (cover.clamp(0.0, 1.0) * 255.0) as u8]);
            }
        }
        Image::new_owned(rgba, side, side)
    }
}

/// What the window says the tray shows (Tray in app/src/backend.ts).
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Shows {
    /// The number next to the icon, where the system has room for one, or "".
    title: String,
    tooltip: String,
    /// The groups between Open Modelhum and the menu's own actions: who is signed in, and what waits.
    groups: Vec<Vec<Row>>,
    /// The rows above Quit Modelhum: which Modelhum this is, and its update.
    app: Vec<Row>,
    /// Whether Open at Login is ticked.
    at_login: bool,
}

fn menu(app: &AppHandle, shows: &Shows) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    let add = |row: &Row| -> tauri::Result<()> {
        match (&row.id, row.dot) {
            (Some(id), Some(dot)) => menu.append(&IconMenuItem::with_id(app, id.as_str(), &row.text, true, Some(dot.image()), None::<&str>)?),
            (None, Some(dot)) => menu.append(&IconMenuItem::new(app, &row.text, false, Some(dot.image()), None::<&str>)?),
            (Some(id), None) => menu.append(&MenuItem::with_id(app, id.as_str(), &row.text, true, None::<&str>)?),
            (None, None) => menu.append(&MenuItem::new(app, &row.text, false, None::<&str>)?),
        }
    };
    menu.append(&MenuItem::with_id(app, "open", format!("Open {}", flavor::APP), true, None::<&str>)?)?;
    for group in &shows.groups {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        group.iter().try_for_each(add)?;
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(app, "show:add-ai", "Add an AI…", true, None::<&str>)?)?;
    menu.append(&CheckMenuItem::with_id(app, "open-at-login", "Open at Login", true, shows.at_login, None::<&str>)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    shows.app.iter().try_for_each(add)?;
    menu.append(&MenuItem::with_id(app, "quit", format!("Quit {}", flavor::APP), true, None::<&str>)?)?;
    Ok(menu)
}

pub fn make(app: &AppHandle) -> tauri::Result<TrayIcon> {
    let mut tray = TrayIconBuilder::with_id(ID).tooltip(flavor::APP).menu(&menu(app, &Shows::default())?).on_menu_event(|app, event| match event.id().as_ref() {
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
        tray = tray.icon(Image::from_bytes(include_bytes!(concat!("../", env!("FLAVOR_ICONS"), "/tray.png")))?).icon_as_template(true);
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
