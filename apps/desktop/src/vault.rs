//! Encrypted storage. Playlist links carry credentials, and so do the channel
//! lists built from them, so everything on disk is AES-256-GCM. The key is
//! protected by Windows (DPAPI) and only opens for this user on this PC.

use aes_gcm::aead::{AeadInPlace, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce, Tag};
use std::path::PathBuf;
use std::{fs, io, ptr};
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};

const MAGIC: &[u8; 4] = b"CXV1";
const NONCE: usize = 12;
const TAG: usize = 16;

pub struct Vault {
    dir: PathBuf,
    cipher: Aes256Gcm,
}

fn random<const N: usize>() -> io::Result<[u8; N]> {
    let mut out = [0; N];
    getrandom::fill(&mut out).map_err(io::Error::other)?;
    Ok(out)
}

/// A random name for local URLs.
pub fn token() -> String {
    random::<16>().expect("the system provides random numbers").iter().map(|b| format!("{b:02x}")).collect()
}

fn dpapi(input: &[u8], protect: bool) -> io::Result<Vec<u8>> {
    let source = CRYPT_INTEGER_BLOB { cbData: input.len() as u32, pbData: input.as_ptr().cast_mut() };
    let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: ptr::null_mut() };
    // SAFETY: `source` outlives the call; Windows allocates `out`, freed below.
    unsafe {
        let ok = if protect {
            CryptProtectData(&source, ptr::null(), ptr::null(), ptr::null(), ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        } else {
            CryptUnprotectData(&source, ptr::null_mut(), ptr::null(), ptr::null(), ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        let data = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData.cast());
        Ok(data)
    }
}

impl Vault {
    pub fn open(dir: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&dir)?;
        let path = dir.join("key.bin");
        let known = fs::read(&path).ok().and_then(|data| dpapi(&data, false).ok()).filter(|key| key.len() == 32);
        let key = match known {
            Some(key) => key,
            None => {
                let key = random::<32>()?.to_vec();
                fs::write(&path, dpapi(&key, true)?)?;
                key
            }
        };
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| io::Error::other("bad key"))?;
        Ok(Self { dir, cipher })
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.join(format!("{name}.bin"))
    }

    /// `None` when absent. Data that no longer decrypts is set aside, not deleted.
    pub fn read(&self, name: &str) -> Option<Vec<u8>> {
        let path = self.path(name);
        let mut data = fs::read(&path).ok()?;
        let opened = (|| {
            let body = data.len().checked_sub(MAGIC.len() + NONCE + TAG)?;
            let (head, rest) = data.split_at_mut(MAGIC.len() + NONCE);
            let (magic, nonce) = head.split_at(MAGIC.len());
            let (body, tag) = rest.split_at_mut(body);
            if magic != MAGIC {
                return None;
            }
            self.cipher.decrypt_in_place_detached(Nonce::from_slice(nonce), name.as_bytes(), body, Tag::from_slice(tag)).ok()
        })();
        if opened.is_none() {
            let _ = fs::rename(&path, path.with_extension("unreadable"));
            return None;
        }
        data.truncate(data.len() - TAG);
        data.drain(..MAGIC.len() + NONCE);
        Some(data)
    }

    pub fn write(&self, name: &str, mut data: Vec<u8>) -> io::Result<()> {
        let nonce = random::<NONCE>()?;
        let tag = self
            .cipher
            .encrypt_in_place_detached(Nonce::from_slice(&nonce), name.as_bytes(), &mut data)
            .map_err(|_| io::Error::other("encryption failed"))?;
        let path = self.path(name);
        // Written beside the old file first, so a crash can't leave half of it.
        let part = path.with_extension("part");
        let mut file = fs::File::create(&part)?;
        for piece in [&MAGIC[..], &nonce, &data, &tag] {
            io::Write::write_all(&mut file, piece)?;
        }
        drop(file);
        fs::rename(part, path)
    }

    pub fn remove(&self, name: &str) {
        let _ = fs::remove_file(self.path(name));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_secrets_unreadable_on_disk() {
        let dir = std::env::temp_dir().join(format!("coax-vault-{}", token()));
        let vault = Vault::open(dir.clone()).unwrap();
        let secret = b"https://example.com/user/very-secret-key/playlist.m3u";
        vault.write("config", secret.to_vec()).unwrap();
        for file in fs::read_dir(&dir).unwrap() {
            let raw = fs::read(file.unwrap().path()).unwrap();
            assert!(!raw.windows(8).any(|w| secret.windows(8).any(|s| s == w)), "plain text on disk");
        }
        // A second start reads it back with the stored key.
        assert_eq!(Vault::open(dir.clone()).unwrap().read("config").unwrap(), secret);

        // Tampered or renamed files are refused.
        fs::copy(dir.join("config.bin"), dir.join("other.bin")).unwrap();
        assert!(vault.read("other").is_none());
        let mut raw = fs::read(dir.join("config.bin")).unwrap();
        *raw.last_mut().unwrap() ^= 1;
        fs::write(dir.join("config.bin"), raw).unwrap();
        assert!(vault.read("config").is_none());
        assert!(dir.join("config.unreadable").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
