//! ML-KEM-768 (FIPS 203) and ML-DSA-65 (FIPS 204) from libcrux, with a C interface that
//! client/src/pq.ts calls as WebAssembly.
//!
//! The caller gives every random byte, so this code needs no source of randomness. A private key
//! is its seed: 64 bytes for ML-KEM (d then z), 32 bytes for ML-DSA.

use libcrux_ml_dsa::ml_dsa_65::{self, MLDSA65Signature, MLDSA65VerificationKey};
use libcrux_ml_kem::mlkem768::{self, MlKem768Ciphertext, MlKem768PublicKey};

const KEM_SEED: usize = 64;
const KEM_PUBLIC: usize = 1184;
const KEM_CIPHERTEXT: usize = 1088;
const KEM_SHARED: usize = 32;
const KEM_RANDOM: usize = 32;
const SIG_SEED: usize = 32;
const SIG_PUBLIC: usize = 1952;
const SIG_BYTES: usize = 3309;
const SIG_RANDOM: usize = 32;

/// ML-DSA's context string. Modelhum signs with none, as node:crypto does by default.
const NO_CONTEXT: &[u8] = &[];

unsafe fn array<const N: usize>(ptr: *const u8) -> [u8; N] {
    core::ptr::read(ptr as *const [u8; N])
}

unsafe fn put(out: *mut u8, bytes: &[u8]) {
    core::ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len());
}

unsafe fn bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if len == 0 {
        &[]
    } else {
        core::slice::from_raw_parts(ptr, len)
    }
}

/// `len` bytes of this module's memory for the caller to write to or read from.
#[no_mangle]
pub extern "C" fn pq_alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buffer.as_mut_ptr();
    core::mem::forget(buffer);
    ptr
}

/// Gives back what `pq_alloc(len)` returned.
///
/// # Safety
/// `ptr` is from `pq_alloc(len)` and is not used again.
#[no_mangle]
pub unsafe extern "C" fn pq_free(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
}

/// Writes the ML-KEM-768 public key of a 64-byte seed.
///
/// # Safety
/// `seed` has 64 bytes to read and `public` has 1184 bytes to write.
#[no_mangle]
pub unsafe extern "C" fn pq_kem_public(seed: *const u8, public: *mut u8) {
    let pair = mlkem768::generate_key_pair(array::<KEM_SEED>(seed));
    put(public, pair.pk());
}

/// Encapsulates to a public key with 32 random bytes. Returns 1, or 0 when the public key fails
/// the check of FIPS 203 and nothing is written.
///
/// # Safety
/// `public` has 1184 bytes and `random` 32 bytes to read. `ciphertext` has 1088 bytes and `shared`
/// 32 bytes to write.
#[no_mangle]
pub unsafe extern "C" fn pq_kem_encapsulate(public: *const u8, random: *const u8, ciphertext: *mut u8, shared: *mut u8) -> i32 {
    let public = MlKem768PublicKey::from(array::<KEM_PUBLIC>(public));
    if !mlkem768::validate_public_key(&public) {
        return 0;
    }
    let (sealed, secret) = mlkem768::encapsulate(&public, array::<KEM_RANDOM>(random));
    put(ciphertext, sealed.as_slice());
    put(shared, &secret);
    1
}

/// Decapsulates a ciphertext with the private key of a 64-byte seed. A ciphertext that was not
/// made for the key gives a shared secret that matches nothing, as FIPS 203 says.
///
/// # Safety
/// `seed` has 64 bytes and `ciphertext` 1088 bytes to read. `shared` has 32 bytes to write.
#[no_mangle]
pub unsafe extern "C" fn pq_kem_decapsulate(seed: *const u8, ciphertext: *const u8, shared: *mut u8) {
    let pair = mlkem768::generate_key_pair(array::<KEM_SEED>(seed));
    let sealed = MlKem768Ciphertext::from(array::<KEM_CIPHERTEXT>(ciphertext));
    let secret: [u8; KEM_SHARED] = mlkem768::decapsulate(pair.private_key(), &sealed);
    put(shared, &secret);
}

/// Writes the ML-DSA-65 public key of a 32-byte seed.
///
/// # Safety
/// `seed` has 32 bytes to read and `public` has 1952 bytes to write.
#[no_mangle]
pub unsafe extern "C" fn pq_sig_public(seed: *const u8, public: *mut u8) {
    let pair = ml_dsa_65::generate_key_pair(array::<SIG_SEED>(seed));
    put(public, pair.verification_key.as_ref());
}

/// Signs a message with the private key of a 32-byte seed and 32 random bytes. Returns 1, or 0
/// when no signature was made and nothing is written.
///
/// # Safety
/// `seed` has 32 bytes, `message` has `message_len` bytes and `random` 32 bytes to read.
/// `signature` has 3309 bytes to write.
#[no_mangle]
pub unsafe extern "C" fn pq_sig_sign(seed: *const u8, message: *const u8, message_len: usize, random: *const u8, signature: *mut u8) -> i32 {
    let pair = ml_dsa_65::generate_key_pair(array::<SIG_SEED>(seed));
    match ml_dsa_65::sign(&pair.signing_key, bytes(message, message_len), NO_CONTEXT, array::<SIG_RANDOM>(random)) {
        Ok(made) => {
            put(signature, made.as_ref());
            1
        }
        Err(_) => 0,
    }
}

/// Returns 1 when `signature` is the ML-DSA-65 signature of the message by the holder of
/// `public`, and 0 when it is not.
///
/// # Safety
/// `public` has 1952 bytes, `message` has `message_len` bytes and `signature` 3309 bytes to read.
#[no_mangle]
pub unsafe extern "C" fn pq_sig_verify(public: *const u8, message: *const u8, message_len: usize, signature: *const u8) -> i32 {
    let public = MLDSA65VerificationKey::new(array::<SIG_PUBLIC>(public));
    let signature = MLDSA65Signature::new(array::<SIG_BYTES>(signature));
    match ml_dsa_65::verify(&public, bytes(message, message_len), NO_CONTEXT, &signature) {
        Ok(()) => 1,
        Err(_) => 0,
    }
}
