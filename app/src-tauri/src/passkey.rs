// Passkeys. The window cannot use navigator.credentials for them: a passkey belongs to Clerk's
// domain, and the window's origin is the app's own. So the program asks the system itself, with
// the request that Clerk wrote, and gives back the credential as Clerk reads it (withPasskey and
// addPasskey in app/src/signin.ts).
//
//   Windows  webauthn.dll                                                  passkey/windows_hello.rs
//   macOS    AuthenticationServices, in a build that may use Clerk's domain  passkey/apple.rs
//   Linux    none
//
// The two system files follow Clerk's module for Electron, MIT License, Copyright (c) 2022 Clerk Inc:
// https://github.com/clerk/javascript/tree/main/packages/electron-passkeys

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::Deserialize;

use crate::net;

#[cfg_attr(windows, path = "passkey/windows_hello.rs")]
#[cfg_attr(target_os = "macos", path = "passkey/apple.rs")]
#[cfg_attr(not(any(windows, target_os = "macos")), path = "passkey/none.rs")]
mod system;

/// What the window asks (Backend.passkey in app/src/backend.ts).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasskeyRequest {
    publishable_key: String,
    ceremony: Kind,
    options: String,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    /// Sign with a passkey.
    Get,
    /// Make a passkey.
    Create,
}

/// WebAuthn's options as Clerk writes them, with binary values in base64.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Options {
    challenge: String,
    rp_id: Option<String>,
    rp: Option<Rp>,
    user: Option<User>,
    #[serde(default)]
    pub_key_cred_params: Vec<Algorithm>,
    #[serde(default)]
    allow_credentials: Vec<Descriptor>,
    #[serde(default)]
    exclude_credentials: Vec<Descriptor>,
    authenticator_selection: Option<Selection>,
    user_verification: Option<String>,
    timeout: Option<u32>,
}

#[derive(Deserialize)]
struct Rp {
    id: String,
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct User {
    id: String,
    name: Option<String>,
    display_name: Option<String>,
}

#[derive(Deserialize)]
struct Algorithm {
    alg: i32,
}

#[derive(Deserialize)]
struct Descriptor {
    id: String,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Selection {
    authenticator_attachment: Option<String>,
    resident_key: Option<String>,
    require_resident_key: Option<bool>,
    user_verification: Option<String>,
}

/// One request to the system.
// Windows reads every field. The other systems take fewer of WebAuthn's options.
#[cfg_attr(not(windows), allow(dead_code))]
struct Ceremony {
    rp_id: String,
    challenge: Vec<u8>,
    /// The passkeys that may sign, or, for a new one, those that the account already has.
    credentials: Vec<Vec<u8>>,
    user_verification: Option<String>,
    timeout_ms: u32,
    /// None signs with a passkey.
    new: Option<NewPasskey>,
}

#[cfg_attr(not(windows), allow(dead_code))]
struct NewPasskey {
    rp_name: String,
    user_id: Vec<u8>,
    user_name: String,
    display_name: String,
    algorithms: Vec<i32>,
    /// "platform" or "cross-platform", when Clerk asks for one of them.
    attachment: Option<String>,
    resident_key: bool,
}

/// What the system answered.
#[cfg_attr(not(any(windows, target_os = "macos", test)), allow(dead_code))]
struct Credential {
    id: Vec<u8>,
    /// Whether the passkey is this computer's own, and not on a phone or a security key.
    here: bool,
    client_data: Vec<u8>,
    response: Response,
}

#[cfg_attr(not(any(windows, target_os = "macos", test)), allow(dead_code))]
enum Response {
    Signed { authenticator_data: Vec<u8>, signature: Vec<u8>, user_handle: Vec<u8> },
    Made { attestation_object: Vec<u8>, transports: Vec<&'static str> },
}

fn encoded(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Base64, in either alphabet and with or without padding.
fn decoded(text: &str) -> Result<Vec<u8>, String> {
    let url_safe = text.trim_end_matches('=').replace('+', "-").replace('/', "_");
    URL_SAFE_NO_PAD.decode(url_safe).map_err(|_| unreadable())
}

fn unreadable() -> String {
    "The passkey request from the sign-in service cannot be read.".into()
}

/// WebAuthn's rule for which relying party a site may name: its own host, or a domain above it.
fn within(host: &str, rp_id: &str) -> bool {
    rp_id.contains('.') && (host == rp_id || host.strip_suffix(rp_id).is_some_and(|below| below.ends_with('.')))
}

impl Ceremony {
    fn read(kind: Kind, options: &str, clerk_host: &str) -> Result<Ceremony, String> {
        let options: Options = serde_json::from_str(options).map_err(|_| unreadable())?;
        let selection = options.authenticator_selection.unwrap_or_default();
        let (rp_id, descriptors, user_verification, new) = match kind {
            Kind::Get => (options.rp_id.ok_or_else(unreadable)?, options.allow_credentials, options.user_verification, None),
            Kind::Create => {
                let rp = options.rp.ok_or_else(unreadable)?;
                let user = options.user.ok_or_else(unreadable)?;
                let user_name = user.name.clone().or_else(|| user.display_name.clone()).unwrap_or_default();
                let algorithms: Vec<i32> = options.pub_key_cred_params.iter().map(|one| one.alg).collect();
                let new = NewPasskey {
                    rp_name: rp.name.unwrap_or_else(|| rp.id.clone()),
                    user_id: decoded(&user.id)?,
                    display_name: user.display_name.unwrap_or_else(|| user_name.clone()),
                    user_name,
                    // ES256 and RS256, which WebAuthn names as the ones to take when none is named.
                    algorithms: if algorithms.is_empty() { vec![-7, -257] } else { algorithms },
                    attachment: selection.authenticator_attachment,
                    resident_key: selection.require_resident_key.unwrap_or_else(|| selection.resident_key.as_deref() == Some("required")),
                };
                (rp.id, options.exclude_credentials, selection.user_verification, Some(new))
            }
        };
        if !within(clerk_host, &rp_id) {
            return Err("The sign-in service asked for a passkey of another site.".into());
        }
        Ok(Ceremony {
            rp_id,
            challenge: decoded(&options.challenge)?,
            credentials: descriptors.iter().map(|one| decoded(&one.id)).collect::<Result<_, _>>()?,
            user_verification,
            timeout_ms: options.timeout.unwrap_or(60_000),
            new,
        })
    }
}

/// The clientDataJSON of a ceremony. Windows takes it from the app. Apple's systems write their
/// own, with the same origin.
#[cfg(any(windows, test))]
fn client_data_json(ceremony: &Ceremony) -> Vec<u8> {
    let kind = if ceremony.new.is_some() { "webauthn.create" } else { "webauthn.get" };
    serde_json::json!({ "type": kind, "challenge": encoded(&ceremony.challenge), "origin": format!("https://{}", ceremony.rp_id), "crossOrigin": false }).to_string().into_bytes()
}

impl Credential {
    /// The JSON that Clerk takes as public_key_credential.
    #[cfg_attr(not(any(windows, target_os = "macos", test)), allow(dead_code))]
    fn to_json(&self) -> String {
        let id = encoded(&self.id);
        let client_data = encoded(&self.client_data);
        let response = match &self.response {
            Response::Signed { authenticator_data, signature, user_handle } => serde_json::json!({
                "clientDataJSON": client_data,
                "authenticatorData": encoded(authenticator_data),
                "signature": encoded(signature),
                "userHandle": (!user_handle.is_empty()).then(|| encoded(user_handle)),
            }),
            Response::Made { attestation_object, transports } => serde_json::json!({
                "clientDataJSON": client_data,
                "attestationObject": encoded(attestation_object),
                "transports": transports,
            }),
        };
        let attachment = if self.here { "platform" } else { "cross-platform" };
        serde_json::json!({ "type": "public-key", "id": id, "rawId": id, "authenticatorAttachment": attachment, "response": response }).to_string()
    }
}

/// Whether this system can use a passkey in this app.
pub fn available() -> bool {
    system::available()
}

/// Has the system sign with a passkey, or make one, in its own dialog. None when the person closed it.
#[tauri::command]
pub async fn passkey(window: tauri::WebviewWindow, request: PasskeyRequest) -> Result<Option<String>, String> {
    if crate::one_action() {
        return Err("a run with --do uses no passkey".into());
    }
    let host = net::clerk_host(&request.publishable_key)?;
    let ceremony = Ceremony::read(request.ceremony, &request.options, &host)?;
    Ok(system::ask(window, ceremony).await?.map(|credential| credential.to_json()))
}

#[cfg(test)]
mod tests {
    use super::{client_data_json, Ceremony, Credential, Kind, Response};

    const GET: &str = r#"{"challenge":"yUYQmWqUIKsioPXKW27FVzK6rED3jvHurw8IkvYOmF4","timeout":300000,"rpId":"clerk.example.com","userVerification":"required"}"#;
    const CREATE: &str = r#"{"challenge":"AAEC","rp":{"id":"clerk.example.com","name":"Example"},"user":{"id":"dXNlcl8x/w==","name":"ana@example.com","displayName":"Ana"},"pubKeyCredParams":[{"type":"public-key","alg":-7}],"authenticatorSelection":{"residentKey":"required","userVerification":"required"},"excludeCredentials":[{"type":"public-key","id":"BAUG"}]}"#;

    fn read(kind: Kind, options: &str) -> Result<Ceremony, String> {
        Ceremony::read(kind, options, "clerk.example.com")
    }

    #[test]
    fn a_request_to_sign_is_read_as_clerk_writes_it() {
        let ceremony = read(Kind::Get, GET).expect("read");
        assert_eq!((ceremony.rp_id.as_str(), ceremony.challenge.len(), ceremony.timeout_ms), ("clerk.example.com", 32, 300_000));
        assert_eq!(ceremony.user_verification.as_deref(), Some("required"));
        assert!(ceremony.new.is_none() && ceremony.credentials.is_empty());
    }

    #[test]
    fn a_request_to_make_a_passkey_is_read_with_base64_in_either_alphabet() {
        let ceremony = read(Kind::Create, CREATE).expect("read");
        let new = ceremony.new.expect("a new passkey");
        assert_eq!(new.user_id, b"user_1\xff");
        assert_eq!((new.user_name.as_str(), new.display_name.as_str(), new.rp_name.as_str()), ("ana@example.com", "Ana", "Example"));
        assert_eq!((new.algorithms, new.resident_key, new.attachment), (vec![-7], true, None));
        assert_eq!((ceremony.credentials, ceremony.user_verification.as_deref()), (vec![vec![4, 5, 6]], Some("required")));
    }

    #[test]
    fn a_passkey_of_another_site_is_refused() {
        for (host, rp_id, allowed) in [
            ("clerk.example.com", "clerk.example.com", true),
            ("clerk.example.com", "example.com", true),
            ("clerk.example.com", "other.com", false),
            ("clerk.example.com", "com", false),
            ("clerk.example.com", "ample.com", false),
            ("clerk.example.com", "www.clerk.example.com", false),
        ] {
            let options = GET.replace("clerk.example.com", rp_id);
            assert_eq!(Ceremony::read(Kind::Get, &options, host).is_ok(), allowed, "{rp_id} for {host}");
        }
    }

    #[test]
    fn the_client_data_names_the_ceremony_and_the_relying_party() {
        let data: serde_json::Value = serde_json::from_slice(&client_data_json(&read(Kind::Get, GET).expect("read"))).expect("JSON");
        assert_eq!(data, serde_json::json!({ "type": "webauthn.get", "challenge": "yUYQmWqUIKsioPXKW27FVzK6rED3jvHurw8IkvYOmF4", "origin": "https://clerk.example.com", "crossOrigin": false }));
        let data: serde_json::Value = serde_json::from_slice(&client_data_json(&read(Kind::Create, CREATE).expect("read"))).expect("JSON");
        assert_eq!(data["type"], "webauthn.create");
    }

    #[test]
    fn a_credential_is_written_as_clerk_reads_it() {
        let signed = Credential { id: vec![251, 255], here: true, client_data: vec![1], response: Response::Signed { authenticator_data: vec![2], signature: vec![3], user_handle: vec![] } };
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&signed.to_json()).expect("JSON"),
            serde_json::json!({ "type": "public-key", "id": "-_8", "rawId": "-_8", "authenticatorAttachment": "platform", "response": { "clientDataJSON": "AQ", "authenticatorData": "Ag", "signature": "Aw", "userHandle": null } })
        );
        let made = Credential { id: vec![0], here: false, client_data: vec![1], response: Response::Made { attestation_object: vec![4], transports: vec!["usb"] } };
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&made.to_json()).expect("JSON"),
            serde_json::json!({ "type": "public-key", "id": "AA", "rawId": "AA", "authenticatorAttachment": "cross-platform", "response": { "clientDataJSON": "AQ", "attestationObject": "BA", "transports": ["usb"] } })
        );
    }
}
