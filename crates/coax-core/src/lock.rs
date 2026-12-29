//! The PIN in front of some categories and sources. It keeps other people in
//! the house out, not somebody who can read this device's files.

use crate::pair::unhex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Wrong PINs in a row before each further one has to wait.
const TRIES: u32 = 5;
const WAIT: u32 = 60;
const ROUNDS: u32 = 10_000;

/// What is kept of a PIN: enough to recognise it, not to read it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Pin {
    salt: String,
    hash: String,
    wrong: u32,
    /// No PIN is looked at before this time.
    wait_until: u32,
}

#[derive(Debug, PartialEq)]
pub enum Check {
    Right,
    Wrong,
    /// Seconds until the next try.
    Wait(u32),
}

fn hash(salt: &str, pin: &str) -> String {
    let mut sum = Sha256::digest(format!("{salt}/{pin}"));
    for _ in 1..ROUNDS {
        sum = Sha256::new().chain_update(sum).chain_update(salt).finalize();
    }
    sum.iter().map(|b| format!("{b:02x}")).collect()
}

impl Pin {
    /// `salt` is random and comes from the host, as hex.
    pub fn new(pin: &str, salt: &str) -> Result<Self, String> {
        if pin.len() != 4 || !pin.bytes().all(|b| b.is_ascii_digit()) {
            return Err("A PIN has 4 digits.".into());
        }
        if unhex(salt).is_none_or(|s| s.len() < 16) {
            return Err("A PIN needs random numbers.".into());
        }
        Ok(Self { salt: salt.into(), hash: hash(salt, pin), ..Self::default() })
    }

    pub fn check(&mut self, pin: &str, now: u32) -> Check {
        // A clock that was set back must not stretch the wait.
        self.wait_until = self.wait_until.min(now.saturating_add(WAIT));
        if self.wait_until > now {
            return Check::Wait(self.wait_until - now);
        }
        if hash(&self.salt, pin) == self.hash {
            (self.wrong, self.wait_until) = (0, 0);
            return Check::Right;
        }
        self.wrong = self.wrong.saturating_add(1);
        if self.wrong < TRIES {
            return Check::Wrong;
        }
        self.wait_until = now.saturating_add(WAIT);
        Check::Wait(WAIT)
    }
}
