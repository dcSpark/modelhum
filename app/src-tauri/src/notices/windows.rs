// Notifications on Windows. The app's name and icon come from what it wrote in the registry
// (register.rs), and a click opens the app's own address, which opens the app on the section the
// address names: the person's channels, or Devices for a computer that asks to join.

use windows::core::{Interface, HSTRING};
use windows::Data::Xml::Dom::{IXmlNode, XmlDocument};
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

use crate::{flavor, place};

fn toast(text: &str, section: &str) -> windows::core::Result<()> {
    let page = XmlDocument::new()?;
    page.LoadXml(&HSTRING::from(format!(
        "<toast launch=\"{}://{section}\" activationType=\"protocol\"><visual><binding template=\"ToastGeneric\"><text>{}</text><text></text></binding></visual></toast>",
        place::SCHEME,
        flavor::APP
    )))?;
    // The text goes in as text, never as markup.
    let line = page.GetElementsByTagName(&HSTRING::from("text"))?.Item(1)?;
    let words: IXmlNode = page.CreateTextNode(&HSTRING::from(text))?.cast()?;
    line.AppendChild(&words)?;
    let notice = ToastNotification::CreateToastNotification(&page)?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(flavor::IDENTIFIER))?.Show(&notice)
}

pub fn show(text: &str, section: Option<&str>) -> Result<String, String> {
    crate::register::with_the_system();
    match toast(text, section.unwrap_or("channels")) {
        Ok(()) => Ok("shown".into()),
        Err(problem) => Err(format!("Windows did not take the notification: {problem}")),
    }
}

/// A click on a notification opens the app's address, which reaches the app like any other.
pub fn listen() {}

/// Windows shows an app's notifications without asking first.
pub fn ask() {}

pub fn switched_off() -> bool {
    false
}

/// Opens the page of Settings where notifications are switched on and off.
pub fn open_settings() {
    let _ = open::that_detached("ms-settings:notifications");
}
