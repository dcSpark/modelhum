// Passkeys on macOS, through AuthenticationServices: iCloud Keychain with Touch ID, or a phone.
// Apple lets an app use a domain's passkeys only when the app is signed with the
// com.apple.developer.associated-domains entitlement, from a provisioning profile, and the domain
// lists the app in /.well-known/apple-app-site-association. Clerk serves that file for its domain.
// https://developer.apple.com/documentation/xcode/supporting-associated-domains
//
// A build without the entitlement offers no passkey.

use std::cell::RefCell;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{define_class, msg_send, sel, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::NSWindow;
use objc2_authentication_services::{
    ASAuthorization, ASAuthorizationController, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding, ASAuthorizationError,
    ASAuthorizationPlatformPublicKeyCredentialAssertion, ASAuthorizationPlatformPublicKeyCredentialDescriptor, ASAuthorizationPlatformPublicKeyCredentialProvider,
    ASAuthorizationPlatformPublicKeyCredentialRegistration, ASAuthorizationPublicKeyCredentialAssertion, ASAuthorizationPublicKeyCredentialAssertionRequest,
    ASAuthorizationPublicKeyCredentialRegistration, ASAuthorizationPublicKeyCredentialRegistrationRequest, ASAuthorizationRequest, ASPresentationAnchor, ASPublicKeyCredential,
};
use objc2_core_foundation::CFString;
use objc2_foundation::{NSArray, NSData, NSError, NSObject, NSObjectProtocol, NSString};
use objc2_security::SecTask;
use tauri::async_runtime::Sender;

use super::{Ceremony, Credential, Response};
use crate::logs;

type Answer = Result<Option<Credential>, String>;

pub(super) fn available() -> bool {
    // SAFETY: reads an entitlement of this program's own signature.
    unsafe {
        let Some(task) = SecTask::from_self(None) else { return false };
        task.value_for_entitlement(&CFString::from_static_str("com.apple.developer.associated-domains"), std::ptr::null_mut()).is_some()
    }
}

pub(super) async fn ask(window: tauri::WebviewWindow, ceremony: Ceremony) -> Answer {
    let (answered, mut answer) = tauri::async_runtime::channel::<Answer>(1);
    let anchor = window.clone();
    // AuthenticationServices starts on the main thread only.
    window.run_on_main_thread(move || start(&anchor, &ceremony, answered)).map_err(|problem| problem.to_string())?;
    answer.recv().await.unwrap_or_else(|| Err("macOS ended the passkey request without an answer.".into()))
}

struct Waiting {
    window: Retained<NSWindow>,
    answered: Sender<Answer>,
}

define_class!(
    // SAFETY: NSObject has no rules for subclasses, and the class has no Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "ModelhumPasskeyAnswer"]
    #[ivars = Waiting]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl ASAuthorizationControllerDelegate for Delegate {
        #[unsafe(method(authorizationController:didCompleteWithAuthorization:))]
        fn authorized(&self, _controller: &ASAuthorizationController, authorization: &ASAuthorization) {
            let _ = self.ivars().answered.try_send(read(authorization));
        }

        #[unsafe(method(authorizationController:didCompleteWithError:))]
        fn failed(&self, _controller: &ASAuthorizationController, error: &NSError) {
            let _ = self.ivars().answered.try_send(refused(error));
        }
    }

    unsafe impl ASAuthorizationControllerPresentationContextProviding for Delegate {
        #[unsafe(method_id(presentationAnchorForAuthorizationController:))]
        fn anchor(&self, _controller: &ASAuthorizationController) -> Retained<ASPresentationAnchor> {
            // SAFETY: on macOS a presentation anchor is an NSWindow.
            unsafe { Retained::cast_unchecked(self.ivars().window.clone()) }
        }
    }
);

thread_local! {
    // The controller keeps only weak references to its delegate, so both are kept here until the next request.
    static CURRENT: RefCell<Option<(Retained<ASAuthorizationController>, Retained<Delegate>)>> = const { RefCell::new(None) };
}

fn start(window: &tauri::WebviewWindow, ceremony: &Ceremony, answered: Sender<Answer>) {
    let Some(mtm) = MainThreadMarker::new() else { return };
    // SAFETY: Tauri gives the window's NSWindow, which lives as long as the window.
    let anchor = window.ns_window().ok().and_then(|window| unsafe { Retained::retain(window.cast::<NSWindow>()) });
    let Some(anchor) = anchor else {
        let _ = answered.try_send(Err("The Modelhum window is not open.".into()));
        return;
    };
    let requests = NSArray::from_retained_slice(&[request(ceremony)]);
    let delegate = Delegate::alloc(mtm).set_ivars(Waiting { window: anchor, answered });
    // SAFETY: NSObject's init.
    let delegate: Retained<Delegate> = unsafe { msg_send![super(delegate), init] };
    // SAFETY: the requests are complete, and the delegate answers both protocols.
    unsafe {
        let controller = ASAuthorizationController::initWithAuthorizationRequests(ASAuthorizationController::alloc(), &requests);
        controller.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        controller.setPresentationContextProvider(Some(ProtocolObject::from_ref(&*delegate)));
        controller.performRequests();
        CURRENT.with(|current| current.replace(Some((controller, delegate))));
    }
}

fn descriptors(ids: &[Vec<u8>]) -> Retained<NSArray<ASAuthorizationPlatformPublicKeyCredentialDescriptor>> {
    let all: Vec<_> = ids
        .iter()
        // SAFETY: the initializer takes the credential's id.
        .map(|id| unsafe { ASAuthorizationPlatformPublicKeyCredentialDescriptor::initWithCredentialID(ASAuthorizationPlatformPublicKeyCredentialDescriptor::alloc(), &NSData::with_bytes(id)) })
        .collect();
    NSArray::from_retained_slice(&all)
}

fn request(ceremony: &Ceremony) -> Retained<ASAuthorizationRequest> {
    let challenge = NSData::with_bytes(&ceremony.challenge);
    let verification = ceremony.user_verification.as_deref().map(NSString::from_str);
    // SAFETY: each message is one that the class has on the macOS versions that answer to it.
    unsafe {
        let provider =
            ASAuthorizationPlatformPublicKeyCredentialProvider::initWithRelyingPartyIdentifier(ASAuthorizationPlatformPublicKeyCredentialProvider::alloc(), &NSString::from_str(&ceremony.rp_id));
        match &ceremony.new {
            None => {
                let request = provider.createCredentialAssertionRequestWithChallenge(&challenge);
                if let Some(verification) = &verification {
                    request.setUserVerificationPreference(verification);
                }
                if !ceremony.credentials.is_empty() {
                    request.setAllowedCredentials(&descriptors(&ceremony.credentials));
                }
                Retained::cast_unchecked(request)
            }
            Some(new) => {
                let request = provider.createCredentialRegistrationRequestWithChallenge_name_userID(&challenge, &NSString::from_str(&new.user_name), &NSData::with_bytes(&new.user_id));
                if let Some(verification) = &verification {
                    request.setUserVerificationPreference(verification);
                }
                // Since macOS 14. Without it a second passkey would replace the first in iCloud Keychain.
                let excludes: bool = msg_send![&*request, respondsToSelector: sel!(setExcludedCredentials:)];
                if excludes && !ceremony.credentials.is_empty() {
                    let _: () = msg_send![&*request, setExcludedCredentials: &*descriptors(&ceremony.credentials)];
                }
                Retained::cast_unchecked(request)
            }
        }
    }
}

fn read(authorization: &ASAuthorization) -> Answer {
    // SAFETY: the getters of the two credential classes that the requests above can answer with.
    unsafe {
        let credential = authorization.credential();
        let object: &AnyObject = credential.as_ref();
        if let Some(made) = object.downcast_ref::<ASAuthorizationPlatformPublicKeyCredentialRegistration>() {
            let Some(attestation) = made.rawAttestationObject() else { return Err("macOS made no passkey.".into()) };
            return Ok(Some(Credential {
                id: made.credentialID().to_vec(),
                here: true,
                client_data: made.rawClientDataJSON().to_vec(),
                response: Response::Made { attestation_object: attestation.to_vec(), transports: vec!["internal", "hybrid"] },
            }));
        }
        if let Some(signed) = object.downcast_ref::<ASAuthorizationPlatformPublicKeyCredentialAssertion>() {
            return Ok(Some(Credential {
                id: signed.credentialID().to_vec(),
                here: true,
                client_data: signed.rawClientDataJSON().to_vec(),
                response: Response::Signed { authenticator_data: signed.rawAuthenticatorData().to_vec(), signature: signed.signature().to_vec(), user_handle: signed.userID().to_vec() },
            }));
        }
    }
    Err("macOS gave no passkey.".into())
}

fn refused(error: &NSError) -> Answer {
    if ASAuthorizationError(error.code()) == ASAuthorizationError::Canceled {
        return Ok(None);
    }
    let said = error.localizedDescription().to_string();
    logs::write(&format!("macOS did not do the passkey request: {} {} {said}", error.domain(), error.code()));
    Err(format!("macOS could not use a passkey. {said}"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_build_without_the_entitlement_offers_no_passkey() {
        assert!(!super::available());
    }
}
