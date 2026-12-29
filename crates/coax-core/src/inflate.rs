//! Transparent streaming gunzip. Guides are often served as `.xml.gz` with a
//! content type that says otherwise, so the magic bytes decide.

use flate2::write::MultiGzDecoder;
use std::io::Write;

enum Mode {
    Unknown(Vec<u8>),
    Plain,
    Gzip(Box<MultiGzDecoder<Vec<u8>>>),
}

pub struct Inflate {
    mode: Mode,
}

impl Default for Inflate {
    fn default() -> Self {
        Self { mode: Mode::Unknown(Vec::new()) }
    }
}

impl Inflate {
    /// Decodes `chunk`, appending plain bytes to `out`.
    pub fn push(&mut self, chunk: &[u8], out: &mut Vec<u8>) -> Result<(), String> {
        if let Mode::Unknown(head) = &mut self.mode {
            head.extend_from_slice(chunk);
            if head.len() < 2 {
                return Ok(());
            }
            let head = std::mem::take(head);
            self.mode = if head[..2] == [0x1f, 0x8b] {
                Mode::Gzip(Box::new(MultiGzDecoder::new(Vec::new())))
            } else {
                Mode::Plain
            };
            return self.push(&head, out);
        }
        match &mut self.mode {
            Mode::Plain => out.extend_from_slice(chunk),
            Mode::Gzip(gz) => {
                gz.write_all(chunk).map_err(|_| "The compressed file is damaged.".to_string())?;
                out.append(gz.get_mut());
            }
            Mode::Unknown(_) => unreachable!(),
        }
        Ok(())
    }

    pub fn finish(&mut self, out: &mut Vec<u8>) {
        match &mut self.mode {
            Mode::Unknown(head) => out.append(head),
            Mode::Gzip(gz) => {
                let _ = gz.try_finish();
                out.append(gz.get_mut());
            }
            Mode::Plain => {}
        }
    }
}
