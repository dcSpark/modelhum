// What the app asks over the network: the relay, Clerk's Frontend API for signing in, and Sentry
// for the feedback form (telemetry.rs).
//
// The window asks through here, and not with a request of its own, for two reasons. A request
// from a web view carries the web view's origin, which the relay and Clerk would have to be
// told to allow. And the token that says which client of Clerk's this app is stays on this
// side, in the system's keychain: the window never holds it.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::{logs, place};

#[derive(Deserialize)]
pub struct HttpRequest {
    pub(crate) method: String,
    pub(crate) url: String,
    headers: HashMap<String, String>,
    body: Option<String>,
}

#[derive(Serialize)]
pub struct HttpAnswer {
    pub(crate) status: u16,
    body: String,
}

pub(crate) fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            // An answer that sends the app elsewhere is not followed: a token goes only where it was meant to.
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(format!("Modelhum/{}", place::version()))
            .build()
            .expect("an HTTP client with these settings can always be made")
    })
}

async fn answer(sending: reqwest::RequestBuilder, what: &str) -> Result<reqwest::Response, String> {
    sending.send().await.map_err(|problem| {
        // Without the address it was for, which can carry a code.
        logs::write(&format!("{what} could not be reached: {}", problem.without_url()));
        format!("{what} could not be reached.")
    })
}

/// A request to the relay.
pub async fn http(request: HttpRequest) -> Result<HttpAnswer, String> {
    let method = match request.method.as_str() {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        other => return Err(format!("the app does not send {other} requests")),
    };
    if !request.url.starts_with("https://") && !request.url.starts_with("http://") {
        return Err("the app asks only web addresses".into());
    }
    let mut sending = client().request(method, &request.url);
    for (name, value) in &request.headers {
        sending = sending.header(name, value);
    }
    if let Some(body) = request.body {
        sending = sending.body(body);
    }
    let answered = answer(sending, "The relay").await?;
    let status = answered.status().as_u16();
    Ok(HttpAnswer { status, body: answered.text().await.map_err(|_| "The relay's answer broke off.".to_string())? })
}

// ---- Clerk --------------------------------------------------------------------------------

/// The version of Clerk's Frontend API that the app's sign-in (app/src/signin.ts) reads.
const CLERK_API: &str = "2025-11-10";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClerkRequest {
    publishable_key: String,
    pub(crate) method: String,
    pub(crate) path: String,
    query: Option<HashMap<String, String>>,
    form: Option<HashMap<String, String>>,
}

/// The address of a Clerk application's Frontend API, which its publishable key holds:
/// pk_test_ or pk_live_, then the address and a dollar sign in base64.
pub fn clerk_host(publishable_key: &str) -> Result<String, String> {
    let wrong = || "the relay's sign-in key is not one of Clerk's".to_string();
    let encoded = publishable_key.strip_prefix("pk_test_").or_else(|| publishable_key.strip_prefix("pk_live_")).ok_or_else(wrong)?;
    let decoded = base64::engine::general_purpose::STANDARD_NO_PAD.decode(encoded.trim_end_matches('=')).map_err(|_| wrong())?;
    let host = String::from_utf8(decoded).map_err(|_| wrong())?;
    let host = host.strip_suffix('$').ok_or_else(wrong)?;
    let named = host.contains('.') && !host.starts_with('.') && !host.ends_with('.') && host.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-');
    if named {
        Ok(host.to_string())
    } else {
        Err(wrong())
    }
}

/// The tokens that say which client this app is, by the Clerk address each one is for. A token
/// is sent only to the address it came from.
fn held() -> &'static Mutex<HashMap<String, Option<String>>> {
    static HELD: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    HELD.get_or_init(Default::default)
}

/// Where the keychain keeps a token. A developer can name another place for a build with
/// MODELHUM_KEYCHAIN_SERVICE: on macOS a keychain entry belongs to the program that made it, and
/// a build that is signed locally is a new program each time.
fn kept(host: &str) -> Result<keyring::Entry, keyring::Error> {
    let service = place::variable("MODELHUM_KEYCHAIN_SERVICE").unwrap_or_else(|| crate::flavor::IDENTIFIER.to_string());
    keyring::Entry::new(&service, &format!("clerk-client:{host}"))
}

fn token_for(host: &str) -> Option<String> {
    if let Some(known) = held().lock().ok()?.get(host) {
        return known.clone();
    }
    let read = match kept(host).and_then(|entry| entry.get_password()) {
        Ok(token) => Some(token),
        Err(keyring::Error::NoEntry) => None,
        Err(problem) => {
            logs::write(&format!("the keychain did not give the sign-in: {problem}"));
            None
        }
    };
    held().lock().ok()?.insert(host.to_string(), read.clone());
    read
}

fn keep(host: &str, token: &str) {
    if let Ok(mut held) = held().lock() {
        if held.get(host).is_some_and(|known| known.as_deref() == Some(token)) {
            return;
        }
        held.insert(host.to_string(), Some(token.to_string()));
    }
    // Without a keychain, as on a Linux desktop that has none, the person stays signed in until the app ends.
    if let Err(problem) = kept(host).and_then(|entry| entry.set_password(token)) {
        logs::write(&format!("the keychain did not keep the sign-in, so it lasts until the app ends: {problem}"));
    }
}

/// Forgets the token for the Clerk application of this key, when the person signs out.
pub fn clerk_forget(publishable_key: &str) -> Result<(), String> {
    let host = clerk_host(publishable_key)?;
    if let Ok(mut held) = held().lock() {
        held.insert(host.clone(), None);
    }
    match kept(&host).and_then(|entry| entry.delete_credential()) {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(problem) => logs::write(&format!("the keychain did not forget the sign-in: {problem}")),
    }
    Ok(())
}

fn clerk_method(method: &str) -> Result<reqwest::Method, String> {
    match method {
        "GET" => Ok(reqwest::Method::GET),
        "POST" => Ok(reqwest::Method::POST),
        "PATCH" => Ok(reqwest::Method::PATCH),
        "DELETE" => Ok(reqwest::Method::DELETE),
        other => Err(format!("the app does not send {other} requests")),
    }
}

/// A request to Clerk's Frontend API, as a native app makes it: `_is_native` in the address, and
/// the client's token in a header, both ways.
pub async fn clerk(request: ClerkRequest) -> Result<HttpAnswer, String> {
    let host = clerk_host(&request.publishable_key)?;
    let method = clerk_method(&request.method)?;
    let plain = request.path.starts_with('/') && request.path.chars().all(|c| c.is_ascii_alphanumeric() || c == '/' || c == '_');
    if !plain {
        return Err("that is not a path of the sign-in service".into());
    }
    let mut query: Vec<(String, String)> = vec![("_is_native".into(), "1".into()), ("__clerk_api_version".into(), CLERK_API.into())];
    query.extend(request.query.unwrap_or_default());
    let mut sending = client().request(method, format!("https://{host}/v1{}", request.path)).query(&query).header("x-mobile", "1");
    let known = {
        let host = host.clone();
        tauri::async_runtime::spawn_blocking(move || token_for(&host)).await.ok().flatten()
    };
    if let Some(token) = known {
        sending = sending.header(reqwest::header::AUTHORIZATION, token);
    }
    if let Some(form) = request.form {
        sending = sending.form(&form);
    }
    let answered = answer(sending, "The sign-in service").await?;
    let status = answered.status().as_u16();
    let rotated = answered.headers().get(reqwest::header::AUTHORIZATION).and_then(|value| value.to_str().ok()).filter(|token| !token.is_empty()).map(str::to_string);
    if let Some(token) = rotated {
        let host = host.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || keep(&host, &token)).await;
    }
    Ok(HttpAnswer { status, body: answered.text().await.map_err(|_| "The sign-in service's answer broke off.".to_string())? })
}

#[cfg(test)]
mod tests {
    use super::{clerk_host, clerk_method};

    #[test]
    fn clerk_takes_the_methods_that_the_account_screen_sends() {
        for method in ["GET", "POST", "PATCH", "DELETE"] {
            assert_eq!(clerk_method(method).map(|m| m.to_string()), Ok(method.to_string()));
        }
        assert_eq!(clerk_method("PUT"), Err("the app does not send PUT requests".to_string()));
    }

    #[test]
    fn a_publishable_key_names_its_clerk_address() {
        // "clerk.example.com$" in base64, as Clerk writes a key.
        assert_eq!(clerk_host("pk_test_Y2xlcmsuZXhhbXBsZS5jb20k").as_deref(), Ok("clerk.example.com"));
        assert_eq!(clerk_host("pk_live_Y2xlcmsuZXhhbXBsZS5jb20k").as_deref(), Ok("clerk.example.com"));
    }

    #[test]
    fn a_key_that_names_no_address_is_refused() {
        // Not a key, not base64, no dollar sign at the end, and an address with a path in it.
        for key in ["", "sk_test_Y2xlcmsuZXhhbXBsZS5jb20k", "pk_test_!!!", "pk_test_Y2xlcmsuZXhhbXBsZS5jb20", "pk_test_ZXZpbC5leGFtcGxlL3BhdGgk", "pk_test_bG9jYWxob3N0JA"] {
            assert!(clerk_host(key).is_err(), "{key}");
        }
    }
}
