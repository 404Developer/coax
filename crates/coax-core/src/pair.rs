//! Pairing: a computer hands its sources to a TV on the same network.
//!
//! Sources hold private links, and anyone on the network can listen in or
//! pretend to be either side. So the TV shows a short code, the viewer types it
//! on the computer, and SPAKE2 turns it into a strong key on both. Someone who
//! records everything learns nothing, and someone who joins in gets one guess
//! per code.
//!
//! No I/O here: hosts carry the messages and supply the random numbers.

use aes_gcm::aead::{AeadInPlace, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce, Tag};
use rand_core::{CryptoRng, RngCore};
use spake2::{Ed25519Group, Identity, Password, Spake2};

/// Random bytes each side needs: 64 for the exchange, 8 for the code.
pub const RANDOM: usize = 72;
const TAG: usize = 16;

/// Hands out bytes the host drew. WebAssembly has no random source of its own.
struct Drawn<'a>(&'a [u8]);

impl RngCore for Drawn<'_> {
    fn next_u32(&mut self) -> u32 {
        rand_core::impls::next_u32_via_fill(self)
    }
    fn next_u64(&mut self) -> u64 {
        rand_core::impls::next_u64_via_fill(self)
    }
    fn fill_bytes(&mut self, out: &mut [u8]) {
        // Running out must never turn into predictable numbers.
        let (now, later) = self.0.split_at(out.len());
        out.copy_from_slice(now);
        self.0 = later;
    }
    fn try_fill_bytes(&mut self, out: &mut [u8]) -> Result<(), rand_core::Error> {
        self.fill_bytes(out);
        Ok(())
    }
}

impl CryptoRng for Drawn<'_> {}

fn names() -> (Identity, Identity) {
    (Identity::new(b"coax computer"), Identity::new(b"coax tv"))
}

/// Which side wrote a message. Each writes one per key, so this is the nonce.
#[derive(Clone, Copy)]
enum From {
    Computer = 1,
    Tv = 2,
}

/// The key both sides share once the right code was typed.
pub struct Key(Aes256Gcm);

impl Key {
    fn new(shared: &[u8]) -> Option<Self> {
        Aes256Gcm::new_from_slice(shared).ok().map(Self)
    }

    fn nonce(from: From) -> [u8; 12] {
        let mut nonce = [0; 12];
        nonce[0] = from as u8;
        nonce
    }

    fn seal(&self, from: From, data: &[u8]) -> Option<String> {
        let mut data = data.to_vec();
        let tag = self.0.encrypt_in_place_detached(Nonce::from_slice(&Self::nonce(from)), b"", &mut data).ok()?;
        data.extend_from_slice(&tag);
        Some(hex(&data))
    }

    fn open(&self, from: From, sealed: &str) -> Option<Vec<u8>> {
        let mut data = unhex(sealed)?;
        let tag = data.split_off(data.len().checked_sub(TAG)?);
        self.0.decrypt_in_place_detached(Nonce::from_slice(&Self::nonce(from)), b"", &mut data, Tag::from_slice(&tag)).ok()?;
        Some(data)
    }
}

/// The TV's side: one code, good for one try.
pub struct Offer {
    exchange: Spake2<Ed25519Group>,
    /// Six digits, for the TV's screen only.
    pub code: String,
    /// For the computer.
    pub message: String,
}

impl Offer {
    pub fn new(random: &[u8; RANDOM]) -> Self {
        let (exchange, code) = random.split_at(64);
        let code = u64::from_le_bytes(code.try_into().unwrap()) % 1_000_000;
        let code = format!("{code:06}");
        let (computer, tv) = names();
        let (exchange, message) = Spake2::start_b_with_rng(&Password::new(&code), &computer, &tv, Drawn(exchange));
        Self { exchange, code, message: hex(&message) }
    }

    /// What the computer sent, or `None` when it was given another code.
    pub fn open(self, message: &str, sealed: &str) -> Option<(Vec<u8>, Reply)> {
        let key = Key::new(&self.exchange.finish(&unhex(message)?).ok()?)?;
        let data = key.open(From::Computer, sealed)?;
        Some((data, Reply(key)))
    }
}

/// Lets the TV answer once.
pub struct Reply(Key);

impl Reply {
    pub fn seal(self, data: &[u8]) -> String {
        self.0.seal(From::Tv, data).unwrap_or_default()
    }
}

/// The computer's side, once the viewer has typed the code.
pub struct Answer {
    key: Key,
    /// For the TV.
    pub message: String,
    pub sealed: String,
}

impl Answer {
    /// `None` when the TV's offer makes no sense.
    pub fn new(code: &str, offer: &str, data: &[u8], random: &[u8; RANDOM]) -> Option<Self> {
        let (computer, tv) = names();
        let (exchange, message) = Spake2::<Ed25519Group>::start_a_with_rng(&Password::new(code), &computer, &tv, Drawn(random));
        let key = Key::new(&exchange.finish(&unhex(offer)?).ok()?)?;
        let sealed = key.seal(From::Computer, data)?;
        Some(Self { key, message: hex(&message), sealed })
    }

    /// The TV's reply. Only one that knew the code can write it.
    pub fn open(&self, sealed: &str) -> Option<Vec<u8>> {
        self.key.open(From::Tv, sealed)
    }
}

/// The digits of a code as someone might type it.
pub fn digits(typed: &str) -> String {
    typed.chars().filter(char::is_ascii_digit).collect()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn unhex(text: &str) -> Option<Vec<u8>> {
    let digit = |b: u8| char::from(b).to_digit(16).map(|d| d as u8);
    text.as_bytes().chunks(2).map(|pair| Some(digit(pair[0])? << 4 | digit(*pair.get(1)?)?)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fixed but different per seed, so failures repeat.
    fn random(seed: u8) -> [u8; RANDOM] {
        std::array::from_fn(|i| (i as u8).wrapping_mul(97).wrapping_add(seed.wrapping_mul(53)) ^ seed)
    }

    const LINKS: &[u8] = b"https://tv.example/user/very-secret-key/playlist.m3u";

    #[test]
    fn the_right_code_carries_sources_and_an_answer() {
        let offer = Offer::new(&random(1));
        assert!(offer.code.len() == 6 && offer.code.bytes().all(|b| b.is_ascii_digit()));
        let answer = Answer::new(&offer.code.clone(), &offer.message, LINKS, &random(2)).unwrap();
        let (data, reply) = offer.open(&answer.message, &answer.sealed).unwrap();
        assert_eq!(data, LINKS);
        assert_eq!(answer.open(&reply.seal(b"thanks")).unwrap(), b"thanks");
    }

    #[test]
    fn a_wrong_code_reveals_nothing_to_either_side() {
        let offer = Offer::new(&random(1));
        let wrong = if offer.code == "000000" { "000001" } else { "000000" };
        let answer = Answer::new(wrong, &offer.message, LINKS, &random(2)).unwrap();
        assert!(offer.open(&answer.message, &answer.sealed).is_none());

        // Someone posing as the TV, with a code the viewer never saw.
        let (tv, fake) = (Offer::new(&random(3)), Offer::new(&random(4)));
        assert_ne!(tv.code, fake.code);
        let answer = Answer::new(&tv.code, &fake.message, LINKS, &random(5)).unwrap();
        assert!(fake.open(&answer.message, &answer.sealed).is_none());
    }

    #[test]
    fn links_and_code_never_travel_in_the_open() {
        let offer = Offer::new(&random(6));
        let answer = Answer::new(&offer.code, &offer.message, LINKS, &random(7)).unwrap();
        let sent = [&offer.message, &answer.message, &answer.sealed].map(|m| unhex(m).unwrap()).concat();
        assert!(!sent.windows(8).any(|w| LINKS.windows(8).any(|l| l == w)));
        assert!(!sent.windows(6).any(|w| w == offer.code.as_bytes()));
    }

    #[test]
    fn changed_or_replayed_messages_are_refused() {
        let offer = Offer::new(&random(1));
        let answer = Answer::new(&offer.code, &offer.message, LINKS, &random(2)).unwrap();
        let mut bent = answer.sealed.clone().into_bytes();
        bent[0] = if bent[0] == b'0' { b'1' } else { b'0' };
        assert!(offer.open(&answer.message, &String::from_utf8(bent).unwrap()).is_none());
        // The computer's own message sent back to it is no reply.
        assert!(answer.open(&answer.sealed).is_none());
        // An old answer doesn't fit a new code.
        assert!(Offer::new(&random(9)).open(&answer.message, &answer.sealed).is_none());
    }

    #[test]
    fn nonsense_is_refused_without_a_crash() {
        for junk in ["", "0", "zz", "é", "00", "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"] {
            assert!(Offer::new(&random(1)).open(junk, junk).is_none());
            assert!(Answer::new("123456", junk, LINKS, &random(2)).is_none());
        }
        assert_eq!(digits(" 123 456\n"), "123456");
    }
}
