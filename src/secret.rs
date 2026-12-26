//! Chiffrement de la clé du bot sur le disque.
//!
//! Sous Windows, seul le compte de l'utilisateur peut la relire (DPAPI). Sous
//! Linux il n'y a pas d'équivalent présent partout : le fichier est seulement
//! réservé à l'utilisateur.

use std::{io, path::Path};

use base64::{Engine, engine::general_purpose::STANDARD};

const PREFIX: &str = "2:";

pub fn encrypt(text: &str) -> String {
    format!("{PREFIX}{}", STANDARD.encode(system::protect(text.as_bytes())))
}

/// `folder` : dossier des réglages, où la version 1.x rangeait sa propre clé.
pub fn decrypt(text: &str, folder: &Path) -> Option<String> {
    let data = match text.strip_prefix(PREFIX) {
        Some(data) => system::unprotect(&STANDARD.decode(data).ok()?)?,
        None => system::decrypt_v1(&STANDARD.decode(text).ok()?, folder)?,
    };
    String::from_utf8(data).ok()
}

#[cfg(unix)]
pub fn restrict(file: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o600))
}

#[cfg(not(unix))]
pub fn restrict(_file: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(not(windows))]
mod system {
    use std::path::Path;

    pub fn protect(data: &[u8]) -> Vec<u8> {
        data.to_vec()
    }

    pub fn unprotect(data: &[u8]) -> Option<Vec<u8>> {
        Some(data.to_vec())
    }

    pub fn decrypt_v1(data: &[u8], _folder: &Path) -> Option<Vec<u8>> {
        Some(data.to_vec())
    }
}

#[cfg(windows)]
mod system {
    use std::{fs, path::Path};

    use aes_gcm::{Aes256Gcm, KeyInit, Nonce, aead::Aead};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use windows::Win32::{
        Foundation::{HLOCAL, LocalFree},
        Security::Cryptography::{CRYPT_INTEGER_BLOB, CryptProtectData, CryptUnprotectData},
    };
    use windows::core::PCWSTR;

    fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 }
    }

    /// Copie puis libère ce que Windows a alloué.
    fn take(output: CRYPT_INTEGER_BLOB) -> Vec<u8> {
        unsafe {
            let data = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
            LocalFree(Some(HLOCAL(output.pbData.cast())));
            data
        }
    }

    pub fn protect(data: &[u8]) -> Vec<u8> {
        let mut output = CRYPT_INTEGER_BLOB::default();
        let done = unsafe { CryptProtectData(&blob(data), PCWSTR::null(), None, None, None, 0, &mut output) };
        done.map(|()| take(output)).unwrap_or_default()
    }

    pub fn unprotect(data: &[u8]) -> Option<Vec<u8>> {
        let mut output = CRYPT_INTEGER_BLOB::default();
        unsafe { CryptUnprotectData(&blob(data), None, None, None, None, 0, &mut output) }.ok()?;
        Some(take(output))
    }

    /// Format d'Electron : « v10 », 12 octets de nonce, puis le texte chiffré
    /// avec une clé elle-même protégée par DPAPI dans « Local State ».
    pub fn decrypt_v1(data: &[u8], folder: &Path) -> Option<Vec<u8>> {
        let state: serde_json::Value = serde_json::from_slice(&fs::read(folder.join("Local State")).ok()?).ok()?;
        let wrapped = STANDARD.decode(state["os_crypt"]["encrypted_key"].as_str()?).ok()?;
        let key = unprotect(wrapped.strip_prefix(b"DPAPI")?)?;
        let data = data.strip_prefix(b"v10")?;
        let (nonce, text) = data.split_at_checked(12)?;
        Aes256Gcm::new_from_slice(&key).ok()?.decrypt(Nonce::from_slice(nonce), text).ok()
    }
}
