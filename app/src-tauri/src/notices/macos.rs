// Notifications on macOS, through the system's notification centre. Because the program is the
// app's own, macOS shows a notification with the app's name and icon, lists it under Modelhum in
// System Settings, and opens the app when the person clicks it.
//
// macOS lets an app show notifications, and a bare program not. So a run with --notify is the
// app, with nothing on show: no window, no item in the menu bar, and no place in the Dock.

use std::ptr::NonNull;
use std::sync::mpsc;
use std::time::Duration;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy};
use objc2_foundation::{ns_string, NSBundle, NSError, NSString, NSUUID};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification, UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNNotificationSettings, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};

use super::{end, trace};
use crate::flavor;

/// Whether this program is inside an app, which is what gives it a name to notify under. The
/// notification centre cannot be asked for by a program outside one.
fn in_an_app() -> bool {
    NSBundle::mainBundle().bundleIdentifier().is_some()
}

fn said(problem: *mut NSError) -> String {
    // SAFETY: the system gives either no error or one that lives for the call.
    unsafe { problem.as_ref() }.map(|problem| problem.localizedDescription().to_string()).unwrap_or_default()
}

fn post(text: &str, section: Option<&str>, center: &UNUserNotificationCenter) {
    let content = UNMutableNotificationContent::new();
    content.setTitle(ns_string!(flavor::APP));
    content.setBody(&NSString::from_str(text));
    // Notifications about messages stack together in Notification Centre, and those of the app's
    // own, such as for a computer that asks to join, apart from them.
    let stack = section.filter(|section| !section.starts_with("channels")).unwrap_or("messages");
    content.setThreadIdentifier(&NSString::from_str(stack));
    // The request's identifier starts with the section that a click opens, which the running app reads back.
    let id = NSUUID::UUID().UUIDString().to_string();
    let id = NSString::from_str(&section.map_or(id.clone(), |section| format!("{section}/{id}")));
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content, None);
    let added = RcBlock::new(|problem: *mut NSError| {
        if !problem.is_null() {
            end(2, &format!("macOS did not take the notification: {}", said(problem)));
        }
        end(0, "shown");
    });
    center.addNotificationRequest_withCompletionHandler(&request, Some(&added));
}

/// Shows one notification and ends the program, with 0 when macOS took it, and also when the
/// person has switched Modelhum's notifications off. This never returns: the answers come while
/// the app's loop runs, and each of them ends the program.
pub fn show(text: &str, section: Option<&str>) -> Result<String, String> {
    if !in_an_app() {
        return Err(format!("this program is not inside the {} app, so it has no name to notify under", flavor::APP));
    }
    let Some(main) = MainThreadMarker::new() else {
        return Err("a notification is shown from the program's first thread".into());
    };
    let app = NSApplication::sharedApplication(main);
    app.setActivationPolicy(NSApplicationActivationPolicy::Prohibited);
    let center = UNUserNotificationCenter::currentNotificationCenter();
    // macOS asks the person once whether Modelhum may show notifications. The watcher is not kept
    // waiting for the answer.
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(20));
        end(2, "macOS has not answered yet");
    });
    let text = text.to_string();
    let section = section.map(str::to_string);
    let asked = {
        let center = center.clone();
        RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
            // SAFETY: the settings live for the call.
            let status = unsafe { settings.as_ref() }.authorizationStatus();
            if status == UNAuthorizationStatus::Denied {
                end(0, &format!("notifications for {} are switched off in System Settings", flavor::APP));
            }
            if status != UNAuthorizationStatus::NotDetermined {
                return post(&text, section.as_deref(), &center);
            }
            let text = text.clone();
            let section = section.clone();
            let again = center.clone();
            let answered = RcBlock::new(move |granted: Bool, problem: *mut NSError| {
                if granted.as_bool() {
                    return post(&text, section.as_deref(), &again);
                }
                if !problem.is_null() {
                    end(2, &format!("macOS did not allow a notification: {}", said(problem)));
                }
                // Not allowed: either the person said no, or they have not answered.
                let now = RcBlock::new(|settings: NonNull<UNNotificationSettings>| {
                    // SAFETY: the settings live for the call.
                    if unsafe { settings.as_ref() }.authorizationStatus() == UNAuthorizationStatus::Denied {
                        end(0, &format!("the person did not allow notifications for {}", flavor::APP));
                    }
                    end(2, "the person has not answered macOS's question yet");
                });
                again.getNotificationSettingsWithCompletionHandler(&now);
            });
            center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert, &answered);
        })
    };
    center.getNotificationSettingsWithCompletionHandler(&asked);
    app.run();
    Err("the app's loop ended before macOS answered".into())
}

// ---- in the running app -------------------------------------------------------------------

define_class!(
    // SAFETY: NSObject has no rules for its subclasses, and Listener has no Drop.
    #[unsafe(super(NSObject))]
    #[name = "ModelhumNoticeListener"]
    struct Listener;

    unsafe impl NSObjectProtocol for Listener {}

    unsafe impl UNUserNotificationCenterDelegate for Listener {
        /// A notification also shows while the app is in front. The window may be on another section.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(&self, _center: &UNUserNotificationCenter, _notification: &UNNotification, done: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
            done.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List,));
        }

        /// The person clicked a notification: the window opens on the section its identifier
        /// starts with, else on their channels, which is where a message is.
        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(&self, _center: &UNUserNotificationCenter, response: &UNNotificationResponse, done: &block2::DynBlock<dyn Fn()>) {
            trace("a notification was clicked");
            let id = response.notification().request().identifier().to_string();
            crate::notice_clicked(id.rsplit_once('/').map(|(section, _)| section.to_string()));
            done.call(());
        }
    }
);

/// Starts hearing about clicks on notifications. Called before the app finishes starting, so
/// that a click that opened the app is heard too.
pub fn listen() {
    if !super::live() || !in_an_app() {
        return;
    }
    // SAFETY: a new object of a class that adds no state to NSObject.
    let listener: Retained<Listener> = unsafe { msg_send![Listener::alloc(), init] };
    UNUserNotificationCenter::currentNotificationCenter().setDelegate(Some(ProtocolObject::from_ref(&*listener)));
    // The centre does not keep its delegate, and the app hears about clicks for as long as it runs.
    std::mem::forget(listener);
}

/// What macOS says about Modelhum's notifications, or nothing when it has not answered in two seconds.
fn status() -> Option<UNAuthorizationStatus> {
    if !super::live() || !in_an_app() {
        return None;
    }
    let (answer, answered) = mpsc::channel();
    let asked = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
        // SAFETY: the settings live for the call.
        let _ = answer.send(unsafe { settings.as_ref() }.authorizationStatus());
    });
    UNUserNotificationCenter::currentNotificationCenter().getNotificationSettingsWithCompletionHandler(&asked);
    answered.recv_timeout(Duration::from_secs(2)).ok()
}

/// Has macOS ask the person whether Modelhum may show notifications, if it has not asked yet.
pub fn ask() {
    if status() != Some(UNAuthorizationStatus::NotDetermined) {
        return;
    }
    let (answer, answered) = mpsc::channel();
    let asked = RcBlock::new(move |_granted: Bool, _problem: *mut NSError| {
        let _ = answer.send(());
    });
    UNUserNotificationCenter::currentNotificationCenter().requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert, &asked);
    // The person takes their time with the question, and the app does not wait for it.
    let _ = answered.recv_timeout(Duration::from_millis(200));
}

/// Whether the person switched Modelhum's notifications off in System Settings.
pub fn switched_off() -> bool {
    status() == Some(UNAuthorizationStatus::Denied)
}

/// Opens the page of System Settings where Modelhum's notifications are switched on and off.
pub fn open_settings() {
    let _ = open::that_detached(format!("x-apple.systempreferences:com.apple.Notifications-Settings.extension?id={}", flavor::IDENTIFIER));
}
