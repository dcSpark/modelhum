// Passkeys on Windows, through webauthn.dll: Windows Hello, a phone or a security key. Windows
// lets a desktop app name the relying party, and asks for no proof that the app may.
// https://learn.microsoft.com/en-us/windows/win32/api/webauthn/

use std::ffi::c_void;

use windows::core::{w, BOOL, PCWSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::Networking::WindowsWebServices::{
    WebAuthNAuthenticatorGetAssertion, WebAuthNAuthenticatorMakeCredential, WebAuthNFreeAssertion, WebAuthNFreeCredentialAttestation, WebAuthNGetApiVersionNumber, WebAuthNGetErrorName,
    WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS, WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS, WEBAUTHN_CLIENT_DATA, WEBAUTHN_COSE_CREDENTIAL_PARAMETER, WEBAUTHN_COSE_CREDENTIAL_PARAMETERS,
    WEBAUTHN_CREDENTIAL_EX, WEBAUTHN_CREDENTIAL_LIST, WEBAUTHN_RP_ENTITY_INFORMATION, WEBAUTHN_USER_ENTITY_INFORMATION,
};

use super::{client_data_json, Ceremony, Credential, NewPasskey, Response};
use crate::logs;

// The values of <webauthn.h> that this file uses.
const TRANSPORTS: [(u32, &str); 5] = [(0x1, "usb"), (0x2, "nfc"), (0x4, "ble"), (0x10, "internal"), (0x20, "hybrid")];
const TRANSPORT_INTERNAL: u32 = 0x10;
const ASSERTION_WITH_TRANSPORT: u32 = 4;
const ERROR_CANCELLED: u32 = 0x800704C7;
const NTE_USER_CANCELLED: u32 = 0x80090036;

pub(super) fn available() -> bool {
    // SAFETY: takes nothing and only reads.
    unsafe { WebAuthNGetApiVersionNumber() >= 1 }
}

pub(super) async fn ask(window: tauri::WebviewWindow, ceremony: Ceremony) -> Result<Option<Credential>, String> {
    // As a number, because a window handle cannot move between threads.
    let owner = window.hwnd().map_err(|problem| problem.to_string())?.0 as isize;
    // Windows returns only when its dialog closes.
    tauri::async_runtime::spawn_blocking(move || {
        let owner = HWND(owner as *mut c_void);
        match &ceremony.new {
            Some(new) => make(owner, &ceremony, new),
            None => sign(owner, &ceremony),
        }
    })
    .await
    .map_err(|problem| problem.to_string())?
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

/// SAFETY: `bytes` points to `length` bytes, or is null.
unsafe fn copied(bytes: *const u8, length: u32) -> Vec<u8> {
    if bytes.is_null() {
        Vec::new()
    } else {
        std::slice::from_raw_parts(bytes, length as usize).to_vec()
    }
}

fn verification(value: Option<&str>) -> u32 {
    match value {
        Some("required") => 1,
        Some("preferred") => 2,
        Some("discouraged") => 3,
        _ => 0,
    }
}

fn client_data(json: &[u8]) -> WEBAUTHN_CLIENT_DATA {
    WEBAUTHN_CLIENT_DATA { dwVersion: 1, cbClientDataJSON: json.len() as u32, pbClientDataJSON: json.as_ptr() as *mut u8, pwszHashAlgId: w!("SHA-256") }
}

fn entries(ids: &[Vec<u8>]) -> Vec<WEBAUTHN_CREDENTIAL_EX> {
    ids.iter().map(|id| WEBAUTHN_CREDENTIAL_EX { dwVersion: 1, cbId: id.len() as u32, pbId: id.as_ptr() as *mut u8, pwszCredentialType: w!("public-key"), dwTransports: 0 }).collect()
}

fn refused(problem: windows::core::Error) -> Result<Option<Credential>, String> {
    let code = problem.code();
    // SAFETY: gives a static string, or null.
    let name = unsafe {
        let name = WebAuthNGetErrorName(code);
        if name.is_null() {
            String::new()
        } else {
            name.to_string().unwrap_or_default()
        }
    };
    if code.0 as u32 == ERROR_CANCELLED || code.0 as u32 == NTE_USER_CANCELLED || name == "NotAllowedError" {
        return Ok(None);
    }
    logs::write(&format!("Windows did not do the passkey request: {name} {problem}"));
    if name == "InvalidStateError" {
        return Err("This computer or key already has a passkey for your account.".into());
    }
    Err(format!("Windows could not use a passkey. {}", problem.message()))
}

fn sign(owner: HWND, ceremony: &Ceremony) -> Result<Option<Credential>, String> {
    let rp_id = wide(&ceremony.rp_id);
    let json = client_data_json(ceremony);
    let client_data = client_data(&json);
    let mut allowed = entries(&ceremony.credentials);
    let mut pointers: Vec<*mut WEBAUTHN_CREDENTIAL_EX> = allowed.iter_mut().map(|one| one as *mut _).collect();
    let mut list = WEBAUTHN_CREDENTIAL_LIST { cCredentials: pointers.len() as u32, ppCredentials: pointers.as_mut_ptr() };
    let mut options = WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS {
        dwVersion: 4,
        dwTimeoutMilliseconds: ceremony.timeout_ms,
        dwUserVerificationRequirement: verification(ceremony.user_verification.as_deref()),
        ..Default::default()
    };
    if !ceremony.credentials.is_empty() {
        options.pAllowCredentialList = &mut list;
    }
    // SAFETY: every pointer is to a value that lives until the call returns.
    let asserted = match unsafe { WebAuthNAuthenticatorGetAssertion(owner, PCWSTR(rp_id.as_ptr()), &client_data, Some(&options)) } {
        Ok(asserted) => asserted,
        Err(problem) => return refused(problem),
    };
    if asserted.is_null() {
        return Err("Windows gave no passkey.".into());
    }
    // SAFETY: Windows filled it, and it is read before it is freed. An older Windows fills a shorter
    // structure, so it is read through the pointer, and each field only if its version has it.
    let credential = unsafe {
        let used = if (*asserted).dwVersion >= ASSERTION_WITH_TRANSPORT { (*asserted).dwUsedTransport } else { 0 };
        let credential = Credential {
            id: copied((*asserted).Credential.pbId, (*asserted).Credential.cbId),
            here: used & TRANSPORT_INTERNAL != 0,
            client_data: json,
            response: Response::Signed {
                authenticator_data: copied((*asserted).pbAuthenticatorData, (*asserted).cbAuthenticatorData),
                signature: copied((*asserted).pbSignature, (*asserted).cbSignature),
                user_handle: copied((*asserted).pbUserId, (*asserted).cbUserId),
            },
        };
        WebAuthNFreeAssertion(asserted);
        credential
    };
    Ok(Some(credential))
}

fn make(owner: HWND, ceremony: &Ceremony, new: &NewPasskey) -> Result<Option<Credential>, String> {
    let (rp_id, rp_name, user_name, display_name) = (wide(&ceremony.rp_id), wide(&new.rp_name), wide(&new.user_name), wide(&new.display_name));
    let rp = WEBAUTHN_RP_ENTITY_INFORMATION { dwVersion: 1, pwszId: PCWSTR(rp_id.as_ptr()), pwszName: PCWSTR(rp_name.as_ptr()), pwszIcon: PCWSTR::null() };
    let user = WEBAUTHN_USER_ENTITY_INFORMATION {
        dwVersion: 1,
        cbId: new.user_id.len() as u32,
        pbId: new.user_id.as_ptr() as *mut u8,
        pwszName: PCWSTR(user_name.as_ptr()),
        pwszIcon: PCWSTR::null(),
        pwszDisplayName: PCWSTR(display_name.as_ptr()),
    };
    let mut algorithms: Vec<WEBAUTHN_COSE_CREDENTIAL_PARAMETER> =
        new.algorithms.iter().map(|alg| WEBAUTHN_COSE_CREDENTIAL_PARAMETER { dwVersion: 1, pwszCredentialType: w!("public-key"), lAlg: *alg }).collect();
    let parameters = WEBAUTHN_COSE_CREDENTIAL_PARAMETERS { cCredentialParameters: algorithms.len() as u32, pCredentialParameters: algorithms.as_mut_ptr() };
    let json = client_data_json(ceremony);
    let client_data = client_data(&json);
    let mut excluded = entries(&ceremony.credentials);
    let mut pointers: Vec<*mut WEBAUTHN_CREDENTIAL_EX> = excluded.iter_mut().map(|one| one as *mut _).collect();
    let mut list = WEBAUTHN_CREDENTIAL_LIST { cCredentials: pointers.len() as u32, ppCredentials: pointers.as_mut_ptr() };
    let mut options = WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS {
        dwVersion: 3,
        dwTimeoutMilliseconds: ceremony.timeout_ms,
        dwAuthenticatorAttachment: match new.attachment.as_deref() {
            Some("platform") => 1,
            Some("cross-platform") => 2,
            _ => 0,
        },
        bRequireResidentKey: BOOL::from(new.resident_key),
        dwUserVerificationRequirement: verification(ceremony.user_verification.as_deref()),
        ..Default::default()
    };
    if !ceremony.credentials.is_empty() {
        options.pExcludeCredentialList = &mut list;
    }
    // SAFETY: every pointer is to a value that lives until the call returns.
    let attested = match unsafe { WebAuthNAuthenticatorMakeCredential(owner, &rp, &user, &parameters, &client_data, Some(&options)) } {
        Ok(attested) => attested,
        Err(problem) => return refused(problem),
    };
    if attested.is_null() {
        return Err("Windows made no passkey.".into());
    }
    // SAFETY: Windows filled it, and it is read before it is freed.
    let credential = unsafe {
        let one = &*attested;
        let credential = Credential {
            id: copied(one.pbCredentialId, one.cbCredentialId),
            here: one.dwUsedTransport & TRANSPORT_INTERNAL != 0,
            client_data: json,
            response: Response::Made {
                attestation_object: copied(one.pbAttestationObject, one.cbAttestationObject),
                transports: TRANSPORTS.iter().filter(|(bit, _)| one.dwUsedTransport & bit != 0).map(|(_, name)| *name).collect(),
            },
        };
        WebAuthNFreeCredentialAttestation(Some(attested));
        credential
    };
    Ok(Some(credential))
}
