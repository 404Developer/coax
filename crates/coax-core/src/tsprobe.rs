//! Reads the programme table at the start of an MPEG transport stream, so a
//! player can decide how to handle the codecs before showing a black screen.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Codec {
    H264,
    Hevc,
    Mpeg2,
    Aac,
    AacLatm,
    Ac3,
    Eac3,
    Mp2,
    Dts,
    Opus,
    Other,
}

impl Codec {
    /// The name on the box.
    pub fn name(self) -> &'static str {
        match self {
            Codec::H264 => "H.264",
            Codec::Hevc => "HEVC",
            Codec::Mpeg2 => "MPEG-2",
            Codec::Aac => "AAC",
            Codec::AacLatm => "AAC (LATM)",
            Codec::Ac3 => "Dolby Digital",
            Codec::Eac3 => "Dolby Digital Plus",
            Codec::Mp2 => "MP2",
            Codec::Dts => "DTS",
            Codec::Opus => "Opus",
            Codec::Other => "unusual",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Probe {
    pub video: Option<Codec>,
    pub audio: Vec<Codec>,
    pub complete: bool,
}

const PACKET: usize = 188;

/// Offset of the first transport packet, if this looks like a transport stream.
pub fn sync_offset(data: &[u8]) -> Option<usize> {
    // Usually within the first packet. A source that joins two pieces there
    // starts with more to skip, so look on, but ask for more proof.
    (0..data.len()).find(|&at| {
        let marks = data[at..].iter().step_by(PACKET).take(5);
        marks.len() >= if at < PACKET { 3 } else { 5 } && marks.clone().take(if at < PACKET { 4 } else { 5 }).all(|b| *b == 0x47)
    })
}

struct Section {
    data: Vec<u8>,
}

fn section(data: &[u8], pid: u16) -> Option<Section> {
    let mut out: Vec<u8> = Vec::new();
    for packet in data.chunks_exact(PACKET) {
        if packet[0] != 0x47 || (u16::from(packet[1] & 0x1f) << 8 | u16::from(packet[2])) != pid {
            continue;
        }
        let start = packet[1] & 0x40 != 0;
        let mut at = 4;
        if packet[3] & 0x20 != 0 {
            at += 1 + packet[4] as usize;
        }
        if packet[3] & 0x10 == 0 || at >= PACKET {
            continue;
        }
        let mut payload = &packet[at..];
        if start {
            let pointer = payload[0] as usize;
            payload = payload.get(1 + pointer..)?;
            out.clear();
        } else if out.is_empty() {
            continue;
        }
        out.extend_from_slice(payload);
        if out.len() >= 3 {
            let length = (usize::from(out[1] & 0x0f) << 8 | usize::from(out[2])) + 3;
            if out.len() >= length {
                out.truncate(length);
                return Some(Section { data: out });
            }
        }
    }
    None
}

fn private_codec(mut descriptors: &[u8]) -> Option<Codec> {
    while descriptors.len() >= 2 {
        let (tag, len) = (descriptors[0], descriptors[1] as usize);
        let body = descriptors.get(2..2 + len)?;
        match (tag, body) {
            (0x6a, _) => return Some(Codec::Ac3),
            (0x7a, _) => return Some(Codec::Eac3),
            (0x7b, _) => return Some(Codec::Dts),
            (0x05, b) if b.starts_with(b"AC-3") => return Some(Codec::Ac3),
            (0x05, b) if b.starts_with(b"EAC3") => return Some(Codec::Eac3),
            (0x05, b) if b.starts_with(b"HEVC") => return Some(Codec::Hevc),
            (0x05, b) if b.starts_with(b"Opus") => return Some(Codec::Opus),
            _ => descriptors = &descriptors[2 + len..],
        }
    }
    None
}

pub fn probe(data: &[u8]) -> Probe {
    let mut out = Probe::default();
    let Some(data) = sync_offset(data).map(|at| &data[at..]) else { return out };
    let Some(pat) = section(data, 0) else { return out };
    let programs = pat.data.get(8..pat.data.len().saturating_sub(4)).unwrap_or(&[]);
    let Some(pmt_pid) = programs
        .chunks_exact(4)
        .find(|p| p[0] != 0 || p[1] != 0)
        .map(|p| u16::from(p[2] & 0x1f) << 8 | u16::from(p[3]))
    else {
        return out;
    };
    let Some(pmt) = section(data, pmt_pid) else { return out };
    let body = &pmt.data[..pmt.data.len().saturating_sub(4)];
    if body.len() < 12 {
        return out;
    }
    let mut at = 12 + (usize::from(body[10] & 0x0f) << 8 | usize::from(body[11]));
    while at + 5 <= body.len() {
        let info = usize::from(body[at + 3] & 0x0f) << 8 | usize::from(body[at + 4]);
        let descriptors = body.get(at + 5..at + 5 + info).unwrap_or(&[]);
        match body[at] {
            0x1b => out.video = Some(Codec::H264),
            0x24 => out.video = Some(Codec::Hevc),
            0x01 | 0x02 => out.video = Some(Codec::Mpeg2),
            0x10 | 0x42 | 0xd1 | 0xea => out.video = Some(Codec::Other),
            0x03 | 0x04 => out.audio.push(Codec::Mp2),
            0x0f => out.audio.push(Codec::Aac),
            0x11 => out.audio.push(Codec::AacLatm),
            0x81 => out.audio.push(Codec::Ac3),
            0x84 | 0x87 => out.audio.push(Codec::Eac3),
            0x82 | 0x85 | 0x86 => out.audio.push(Codec::Dts),
            0x06 => match private_codec(descriptors) {
                Some(Codec::Hevc) => out.video = Some(Codec::Hevc),
                Some(audio) => out.audio.push(audio),
                None => {}
            },
            _ => {}
        }
        at += 5 + info;
    }
    out.complete = true;
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet(pid: u16, section: &[u8]) -> Vec<u8> {
        let mut p = vec![0x47, 0x40 | (pid >> 8) as u8, pid as u8, 0x10, 0];
        p.extend_from_slice(section);
        p.resize(PACKET, 0xff);
        p
    }

    fn table(id: u8, body: &[u8]) -> Vec<u8> {
        let mut t = vec![id, 0xb0, (body.len() + 4) as u8];
        t.extend_from_slice(body);
        t.extend_from_slice(&[0; 4]);
        t
    }

    fn stream(streams: &[(u8, &[u8])]) -> Vec<u8> {
        let pat = table(0, &[0, 1, 0xc1, 0, 0, 0, 1, 0xe1, 0x00]);
        let mut body = vec![0, 1, 0xc1, 0, 0, 0xe1, 0x01, 0xf0, 0];
        for (kind, descriptors) in streams {
            body.extend_from_slice(&[*kind, 0xe1, 0x01, 0xf0, descriptors.len() as u8]);
            body.extend_from_slice(descriptors);
        }
        let mut out = vec![0u8; 5]; // leading junk, as when joining mid-packet
        out.extend(packet(0, &pat));
        out.extend(packet(0x100, &table(2, &body)));
        out.extend(packet(0x1fff, &[]));
        out.extend(packet(0x1fff, &[]));
        out
    }

    #[test]
    fn reads_common_codecs() {
        let p = probe(&stream(&[(0x1b, &[]), (0x0f, &[])]));
        assert_eq!((p.video, p.audio, p.complete), (Some(Codec::H264), vec![Codec::Aac], true));
        let p = probe(&stream(&[(0x24, &[]), (0x06, &[0x0a, 1, 0, 0x7a, 1, 0]), (0x81, &[])]));
        assert_eq!((p.video, p.audio), (Some(Codec::Hevc), vec![Codec::Eac3, Codec::Ac3]));
        let p = probe(&stream(&[(0x02, &[]), (0x03, &[])]));
        assert_eq!((p.video, p.audio), (Some(Codec::Mpeg2), vec![Codec::Mp2]));
    }

    #[test]
    fn looks_past_a_join_at_the_start() {
        let good = stream(&[(0x1b, &[]), (0x0f, &[])]);
        // The tail of one piece, cut short, and then the next.
        let mut data = vec![0x47];
        data.resize(PACKET * 2 + 31, 0x11);
        data[PACKET] = 0x47;
        let from = data.len() + 5;
        data.extend(&good);
        data.extend(packet(0x1fff, &[]));
        assert_eq!(sync_offset(&data), Some(from));
        assert!(probe(&data[from..]).complete);
    }

    #[test]
    fn rejects_other_data_and_survives_truncation() {
        assert!(sync_offset(b"<html>").is_none());
        assert!(!probe(&[0x47; 40]).complete);
        let full = stream(&[(0x1b, &[]), (0x06, &[0x05, 4, b'H', b'E', b'V', b'C'])]);
        for cut in 0..full.len() {
            probe(&full[..cut]);
        }
    }
}
