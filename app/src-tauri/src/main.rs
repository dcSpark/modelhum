// The Modelhum app: an item in the tray and one window.
//
//   Modelhum                      opens with its window
//   Modelhum --background         starts in the tray only, as it does at login
//   Modelhum --section <name>     opens on channels, devices, people or settings
//   Modelhum --do <action> [<value>...]
//                                does what a button in the window does, prints what the app
//                                then knows as JSON, and exits. This is how the buttons are
//                                checked. The actions are listed in app/src/perform.ts.
//   Modelhum --notify <text> [--section <name>]
//                                shows a notification as the Modelhum app and exits, without a
//                                window or an item in the tray. The watcher runs it, and so does
//                                the app for a notification of its own. See notices.
//   ... --home <folder>          with any of these: Modelhum's folder, in place of MODELHUM_HOME
//
// This side is what the window cannot do from inside a web view: it runs the modelhum client,
// asks the relay and the sign-in service, keeps the sign-in in the system's keychain, and holds
// the tray, the notifications and the logs. What the app knows and shows is in app/src, and
// reaches this side through the commands at the end of this file (Backend in app/src/backend.ts).
//
// A run with --do never uses the person's own sign-in. The tests give a token of their own
// instead. Channels and conversations need none: they come from the client on this computer.

// Without this, Windows would open a console window next to the app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod changes;
mod client;
mod flavor;
mod login_item;
mod logs;
mod net;
mod notices;
mod passkey;
mod place;
mod register;
mod scrub;
mod sign_in_return;
mod telemetry;
mod tray;

use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// How the app was started (Launch in app/src/backend.ts).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Launch {
    version: &'static str,
    built_in_relay: &'static str,
    platform: &'static str,
    /// window, background, or do.
    mode: &'static str,
    section: Option<String>,
    /// The action after --do, and its values.
    action: Option<Vec<String>>,
    /// MODELHUM_RELAY, which stands in for the relay this computer uses.
    relay: Option<String>,
    /// MODELHUM_APP_PERSON_TOKEN: a token given from outside, which is how the tests stand in for a signed-in person.
    person_token: Option<String>,
    can_send_feedback: bool,
    can_use_passkeys: bool,
}

impl Launch {
    fn of(args: &[String]) -> Launch {
        let after = |flag: &str| args.iter().position(|arg| arg == flag).map(|at| &args[at + 1..]);
        let action = after("--do").map(<[String]>::to_vec);
        let mode = if action.is_some() {
            "do"
        } else if args.iter().any(|arg| arg == "--background") {
            "background"
        } else {
            "window"
        };
        Launch {
            version: place::version(),
            built_in_relay: place::built_in_relay(),
            platform: place::platform(),
            mode,
            section: after("--section").and_then(<[String]>::first).cloned(),
            action,
            relay: place::variable("MODELHUM_RELAY"),
            person_token: place::variable("MODELHUM_APP_PERSON_TOKEN"),
            can_send_feedback: telemetry::feedback_address(mode == "do").is_some(),
            can_use_passkeys: mode != "do" && passkey::available(),
        }
    }
}

/// Whether this run does one action for a test and ends. Such a run shows nothing, registers
/// nothing with the system, and leaves the person's notifications alone.
static ONE_ACTION: AtomicBool = AtomicBool::new(false);

pub fn one_action() -> bool {
    ONE_ACTION.load(Ordering::Relaxed)
}

// ---- what reaches the window from outside it --------------------------------------------------

/// Something the window is told (AppEvent in app/src/backend.ts).
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Told {
    /// A notification was clicked, or the app was asked for a section.
    Show { section: String },
    /// What the client keeps on this computer changed.
    Changed,
    /// The window came to the front.
    Focused,
    /// A row of the tray's menu was clicked, by its id.
    Menu { id: String },
    /// A sign-in service came back to the app, with the address it came back on.
    Callback { url: String },
}

/// What the window has not heard yet, because it was not listening: it loads after the app starts.
static WAITING: Mutex<Option<Vec<Told>>> = Mutex::new(Some(Vec::new()));

pub fn tell(app: &AppHandle, told: Told) {
    if let Ok(mut waiting) = WAITING.lock() {
        if let Some(kept) = waiting.as_mut() {
            return kept.push(told);
        }
    }
    let _ = app.emit("modelhum", told);
}

/// The app, once it has started, for what arrives from the system outside any command.
static APP: OnceLock<AppHandle> = OnceLock::new();
/// A notification was clicked before the app had started, as when the click is what opened it, with the section it opens.
static CLICKED_EARLY: Mutex<Option<String>> = Mutex::new(None);

/// The person clicked a notification: the window opens on the section it names, else on their
/// channels, which is where a message is.
pub fn notice_clicked(section: Option<String>) {
    let section = section.unwrap_or_else(|| "channels".into());
    match APP.get() {
        Some(app) => {
            show_window(app);
            tell(app, Told::Show { section });
        }
        None => {
            if let Ok(mut early) = CLICKED_EARLY.lock() {
                *early = Some(section);
            }
        }
    }
}

/// macOS: the app has a place in the Dock for as long as its window is open, as an open window
/// has one in the taskbar of Windows and of a Linux desktop. With the window closed the app is
/// in the menu bar only.
#[cfg(target_os = "macos")]
fn in_the_dock(app: &AppHandle, there: bool) {
    let policy = if there { tauri::ActivationPolicy::Regular } else { tauri::ActivationPolicy::Accessory };
    if let Err(problem) = app.set_activation_policy(policy) {
        logs::write(&format!("could not {} the app's place in the Dock: {problem}", if there { "take" } else { "leave" }));
        telemetry::warn(if there { "could not take the app's place in the Dock" } else { "could not leave the app's place in the Dock" });
    }
}

/// Brings the window to the front, showing it if it was closed.
pub fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        // Before the window comes to the front, so that macOS activates an app that has its place in the Dock and its menus.
        #[cfg(target_os = "macos")]
        in_the_dock(app, true);
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// An address that opened the app: a sign-in service on its way back, or a click on a notification.
pub fn came(app: &AppHandle, url: &str) {
    notices::trace(&format!("opened with {}", url.split(['?', '#']).next().unwrap_or(url)));
    show_window(app);
    if url.starts_with(&format!("{}://callback", place::SCHEME)) {
        tell(app, Told::Callback { url: url.to_string() });
    } else {
        tell(app, Told::Show { section: section_of(url) });
    }
}

/// The section that a notification's address opens, such as io.dcspark.modelhum://devices, or one
/// channel, as in io.dcspark.modelhum://channels/thr_… The window knows the sections.
fn section_of(url: &str) -> String {
    let path = url.split_once("://").map_or("", |(_, rest)| rest).split(['?', '#']).next().unwrap_or("");
    let mut parts = path.split('/').filter(|part| !part.is_empty());
    match (parts.next(), parts.next()) {
        (Some("channels"), Some(channel)) => format!("channels/{channel}"),
        (None | Some("conversations"), _) => "channels".into(),
        (Some(section), _) => section.into(),
    }
}

/// What a start of the app asks for, from its arguments: an address to open, a section, or only the window.
fn asked(app: &AppHandle, args: &[String], started_now: bool) {
    if let Some(url) = args.iter().find(|arg| arg.starts_with(&format!("{}://", place::SCHEME))) {
        return came(app, url);
    }
    if !started_now {
        if let Some(section) = args.iter().position(|arg| arg == "--section").and_then(|at| args.get(at + 1)) {
            tell(app, Told::Show { section: section.clone() });
        }
        if !args.iter().any(|arg| arg == "--background") {
            show_window(app);
        }
    }
}

// ---- the commands the window asks -------------------------------------------------------------

#[tauri::command]
fn launch(launch: tauri::State<Launch>) -> Launch {
    launch.inner().clone()
}

/// The window listens now. Gives what arrived before it did.
#[tauri::command]
fn listening() -> Vec<Told> {
    WAITING.lock().ok().and_then(|mut waiting| waiting.take()).unwrap_or_default()
}

#[tauri::command]
async fn client(args: Vec<String>, input: Option<String>, only_files: bool) -> Result<client::Output, String> {
    let timed = telemetry::Timed::client(&args);
    let output = tauri::async_runtime::spawn_blocking(move || client::run(&args, input.as_deref(), only_files)).await.map_err(|problem| problem.to_string())?;
    timed.ran(&output);
    Ok(output)
}

#[tauri::command]
async fn http(request: net::HttpRequest) -> Result<net::HttpAnswer, String> {
    let timed = telemetry::Timed::relay(&request);
    let answer = net::http(request).await;
    timed.answered(&answer);
    answer
}

#[tauri::command]
async fn clerk(request: net::ClerkRequest) -> Result<net::HttpAnswer, String> {
    let timed = telemetry::Timed::clerk(&request);
    let answer = net::clerk(request).await;
    timed.answered(&answer);
    answer
}

/// Where Clerk sends the browser back to after Google or GitHub, when the app can listen there.
#[tauri::command]
fn sign_in_return(app: AppHandle) -> Option<String> {
    sign_in_return::start(&app)
}

#[tauri::command]
async fn clerk_forget(publishable_key: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || net::clerk_forget(&publishable_key)).await.map_err(|problem| problem.to_string())?
}

/// Opens an address in the person's browser. A test names a file in MODELHUM_OPEN_FILE, which
/// gets the address instead, as the client does, so that no test opens a browser.
#[tauri::command]
fn open(url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("the app opens only web addresses".into());
    }
    if let Some(file) = place::variable("MODELHUM_OPEN_FILE") {
        let written = std::fs::OpenOptions::new().create(true).append(true).open(file).and_then(|mut asked| writeln!(asked, "{url}"));
        return written.map_err(|problem| problem.to_string());
    }
    if one_action() {
        return Ok(());
    }
    ::open::that_detached(&url).map_err(|problem| problem.to_string())
}

/// Shows a file in the system's file manager.
#[tauri::command]
fn reveal(path: String) {
    if one_action() {
        return;
    }
    let file = std::path::Path::new(&path);
    let started = if cfg!(target_os = "macos") {
        client::program("/usr/bin/open").arg("-R").arg(file).spawn()
    } else if cfg!(windows) {
        client::program("explorer").arg(format!("/select,{path}")).spawn()
    } else {
        // A Linux desktop has no one way to select a file, so its folder is opened.
        client::program("xdg-open").arg(file.parent().unwrap_or(file)).spawn()
    };
    if let Err(problem) = started {
        logs::write(&format!("could not show a file in the file manager: {problem}"));
        telemetry::warn("could not show a file in the file manager");
    }
}

#[tauri::command]
fn log(line: String) {
    logs::write(&line);
}

#[tauri::command]
fn report(problem: telemetry::WindowProblem) {
    telemetry::window_problem(problem);
}

#[tauri::command]
async fn send_feedback(message: String, email: Option<String>) -> Result<(), String> {
    telemetry::send_feedback(telemetry::feedback_address(one_action()), &message, email.as_deref()).await
}

#[tauri::command]
fn save_state(state: serde_json::Value) {
    logs::save_state(state);
}

#[tauri::command]
fn tray(app: AppHandle, shows: tray::Shows) -> Result<(), String> {
    tray::set(&app, shows).map_err(|problem| problem.to_string())
}

/// Modelhum is set to open at login, and macOS keeps it from doing so (login_item.rs).
#[tauri::command]
fn login_item_off() -> bool {
    login_item::switched_off()
}

#[tauri::command]
fn open_login_items() {
    login_item::open_settings();
}

#[tauri::command]
async fn ask_for_notices() {
    if notices::live() {
        let _ = tauri::async_runtime::spawn_blocking(notices::ask).await;
    }
}

#[tauri::command]
async fn notices_off() -> bool {
    notices::live() && tauri::async_runtime::spawn_blocking(notices::switched_off).await.unwrap_or(false)
}

/// Shows a notification of the app's own, as `Modelhum --notify` does, from a program of its own
/// that the system lets show it, and whose click opens the window on `section`. Says whether it
/// was handed over, or left out because the person switched Modelhum's notifications off.
#[tauri::command]
async fn notify(text: String, section: String) -> bool {
    // A run with --do shows nothing on the screen. A test collects the notifications in a file.
    if one_action() && place::variable("MODELHUM_NOTIFY_LOG").is_none() {
        return false;
    }
    tauri::async_runtime::spawn_blocking(move || {
        std::process::Command::new(place::this_program())
            .args(["--notify", &text, "--section", &section])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    })
    .await
    .unwrap_or(false)
}

/// The ids that a notification of the app's own told the person about, kept in Modelhum's folder.
const TOLD: &str = "app-told-joins.json";
/// A custom self-hosted relay URL picked in the app before setup, kept in Modelhum's folder.
const SAVED_RELAY: &str = "app-relay.json";

#[tauri::command]
fn told() -> Vec<String> {
    std::fs::read_to_string(place::home().join(TOLD)).ok().and_then(|kept| serde_json::from_str(&kept).ok()).unwrap_or_default()
}

#[tauri::command]
fn keep_told(ids: Vec<String>) {
    let _ = std::fs::write(place::home().join(TOLD), serde_json::to_string(&ids).unwrap_or_default());
}

#[tauri::command]
fn saved_relay() -> Option<String> {
    std::fs::read_to_string(place::home().join(SAVED_RELAY))
        .ok()
        .and_then(|kept| serde_json::from_str::<String>(&kept).ok())
        .filter(|url| url.starts_with("https://") || url.starts_with("http://"))
}

#[tauri::command]
fn save_relay(relay: Option<String>) {
    let file = place::home().join(SAVED_RELAY);
    match relay.filter(|url| url.starts_with("https://") || url.starts_with("http://")) {
        Some(url) => {
            let _ = std::fs::create_dir_all(place::home());
            let _ = std::fs::write(file, serde_json::to_string(&url).unwrap_or_default());
        }
        None => {
            let _ = std::fs::remove_file(file);
        }
    }
}

#[tauri::command]
fn open_notice_settings() {
    if notices::live() {
        notices::open_settings();
    }
}

/// A shell that waits until a process has ended, at most 10 seconds, and then runs a program.
///
/// It has a process group of its own, because launchd ends the group of an app that it opened at
/// login together with the app: see AbandonProcessGroup in launchd.plist(5).
#[cfg(any(target_os = "macos", all(test, unix)))]
fn once_ended(process: u32, program: &str) -> std::process::Command {
    use std::os::unix::process::CommandExt;
    const WAIT: &str = r#"left=100; while [ $left -gt 0 ] && kill -0 "$0" 2>/dev/null; do sleep 0.1; left=$((left - 1)); done; exec "$@""#;
    let mut starting = client::program("/bin/sh");
    starting.args(["-c", WAIT]).arg(process.to_string()).arg(program).process_group(0);
    starting
}

/// After an update: starts the app that was installed, and ends this one. The app that runs is
/// the old one until it is opened again.
#[tauri::command]
fn reopen(app: AppHandle) {
    let installed = place::installed_app();
    // This app steps aside first, so that the new one is not taken for a second start of it.
    tauri_plugin_single_instance::destroy(&app);
    // The Dock of macOS 27 can keep an icon for each of two copies that run at the same time, so
    // the new one waits for the end of this one. -n opens it also when this one does not end.
    #[cfg(target_os = "macos")]
    let started = once_ended(std::process::id(), "/usr/bin/open").arg("-n").arg(installed).spawn();
    #[cfg(not(target_os = "macos"))]
    let started = client::program(&(if installed.exists() { installed } else { place::this_program() }).to_string_lossy()).spawn();
    if let Err(problem) = started {
        logs::write(&format!("could not open the app again after the update: {problem}"));
        telemetry::warn("could not open the app again after the update");
    }
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(700));
        app.exit(0);
    });
}

/// Ends a run that did one action: prints what the app then knows, and exits.
#[tauri::command]
fn finish(app: AppHandle, code: i32, out: String, err: String) {
    let _ = std::io::stdout().write_all(out.as_bytes());
    let _ = std::io::stdout().flush();
    let _ = std::io::stderr().write_all(err.as_bytes());
    let _ = std::io::stderr().flush();
    app.exit(code);
}

fn main() {
    // First, so that nothing the app starts carries an AI program's variables. See client.rs.
    let removed = client::remove_agent_variables();
    let args: Vec<String> = std::env::args().skip(1).collect();
    // Windows starts the app for its addresses with no environment of the shell that set it up,
    // so a Modelhum folder other than ~/.modelhum comes as --home. Before anything reads the folder.
    if let Some(home) = args.iter().position(|arg| arg == "--home").and_then(|at| args.get(at + 1)) {
        std::env::set_var("MODELHUM_HOME", home);
    }
    if let Some(at) = args.iter().position(|arg| arg == "--notify") {
        let section = args.iter().position(|arg| arg == "--section").and_then(|at| args.get(at + 1));
        notices::show(args.get(at + 1).map(String::as_str).unwrap_or(""), section.map(String::as_str));
    }
    let started = Launch::of(&args);
    let mode = started.mode;
    let _telemetry = telemetry::start(mode);
    telemetry::launched(mode);
    logs::write(&format!(
        "launch: {} {}, pid {}, arguments [{}], removed agent variables: {}",
        flavor::APP,
        place::version(),
        std::process::id(),
        args.join(" "),
        if removed.is_empty() { "none".to_string() } else { removed.join(", ") }
    ));
    ONE_ACTION.store(mode == "do", Ordering::Relaxed);
    // Before the app finishes starting, so that a click on a notification that opened the app is heard too.
    notices::listen();

    let mut builder = tauri::Builder::default();
    if mode != "do" {
        // The app runs once. Starting it again brings its window to the front, and passes on what the second start was asked.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _folder| asked(app, args.get(1..).unwrap_or_default(), false)));
    }
    let app = builder
        .manage(started)
        .invoke_handler(tauri::generate_handler![
            launch,
            listening,
            client,
            http,
            clerk,
            clerk_forget,
            passkey::passkey,
            sign_in_return,
            open,
            reveal,
            log,
            report,
            send_feedback,
            save_state,
            tray,
            ask_for_notices,
            notices_off,
            notify,
            told,
            keep_told,
            saved_relay,
            save_relay,
            open_notice_settings,
            login_item_off,
            open_login_items,
            reopen,
            finish
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            // tao starts every app with a place in the Dock. Modelhum keeps it only when this start opens the window.
            #[cfg(target_os = "macos")]
            if mode != "window" {
                in_the_dock(&handle, false);
            }
            #[allow(unused_mut)]
            let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title(flavor::APP)
                .inner_size(1040.0, 680.0)
                .min_inner_size(940.0, 620.0)
                // The window's own colour, so that it does not flash dark before it is drawn.
                .background_color(tauri::window::Color(246, 245, 240, 255))
                .visible(false);
            // macOS draws the window's buttons over the content, which leaves room for them.
            #[cfg(target_os = "macos")]
            {
                window = window.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
                // WebKit can suspend a hidden view. The page behind a closed window still keeps the tray current and tells of computers that ask to join.
                // https://developer.apple.com/documentation/webkit/wkpreferences/inactiveschedulingpolicy
                window = window.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
            }
            window.build()?;
            if mode != "do" {
                register::with_the_system();
                // A desktop without a tray, as some Linux ones are, still has the window.
                if let Err(problem) = tray::make(&handle) {
                    logs::write(&format!("the tray has no place for the app: {problem}"));
                    telemetry::warn("the tray has no place for the app");
                }
            }
            if mode == "window" || mode == "background" {
                let told = handle.clone();
                if let Err(problem) = changes::watch(place::home(), move || tell(&told, Told::Changed)) {
                    logs::write(&format!("changes on this computer cannot be followed: {problem}"));
                    telemetry::warn("changes on this computer cannot be followed");
                }
            }
            let _ = APP.set(handle.clone());
            // At login the app lives in the tray until the person opens it. A run that only does
            // one action for a test shows no window either.
            if mode == "window" {
                show_window(&handle);
            }
            asked(&handle, &std::env::args().skip(1).collect::<Vec<_>>(), true);
            if let Some(section) = CLICKED_EARLY.lock().ok().and_then(|mut early| early.take()) {
                notice_clicked(Some(section));
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window leaves the app in the tray.
            match event {
                WindowEvent::CloseRequested { api, .. } if !one_action() => {
                    api.prevent_close();
                    let _ = window.hide();
                    #[cfg(target_os = "macos")]
                    in_the_dock(window.app_handle(), false);
                }
                WindowEvent::Focused(true) if !one_action() => tell(window.app_handle(), Told::Focused),
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("the Modelhum app could not start");
    app.run(|app, event| match event {
        // The app was opened again while it runs, from the Finder or with `open`.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_window(app),
        // What comes to the app through its own address on macOS.
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            for url in urls {
                came(app, url.as_str());
            }
        }
        RunEvent::Exit => telemetry::flush(),
        _ => {
            let _ = app;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::section_of;

    #[cfg(unix)]
    #[test]
    fn the_new_app_opens_only_after_the_old_one_has_ended() {
        let mut old = std::process::Command::new("sleep").arg("30").spawn().unwrap();
        let mut new = super::once_ended(old.id(), "/bin/sh").args(["-c", "exit 7"]).spawn().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert!(new.try_wait().unwrap().is_none(), "the old one still runs");
        old.kill().unwrap();
        old.wait().unwrap();
        assert_eq!(new.wait().unwrap().code(), Some(7));
    }

    #[test]
    fn a_click_opens_the_section_or_the_channel_that_its_address_names() {
        for (address, section) in [
            ("io.dcspark.modelhum://channels/thr_01ABC", "channels/thr_01ABC"),
            ("io.dcspark.modelhum://channels/thr_01ABC/?x=1", "channels/thr_01ABC"),
            ("io.dcspark.modelhum://channels/", "channels"),
            ("io.dcspark.modelhum://devices/", "devices"),
            ("io.dcspark.modelhum://conversations", "channels"),
            ("io.dcspark.modelhum://", "channels"),
        ] {
            assert_eq!(section_of(address), section, "{address}");
        }
    }
}
