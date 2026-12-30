//! Looks at H.264 as it goes by, for what a player isn't told: whether pictures
//! are sent as two halves taken one after the other, and which half came first.
//! Shown as they are, those halves leave a comb along everything that moves.

use crate::tstidy::PACKET;
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Picture {
    pub width: u32,
    pub height: u32,
    /// `None` when pictures are sent whole.
    pub fields: Option<Fields>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Fields {
    TopFirst,
    BottomFirst,
}

/// Pictures to ask which half comes first. Few sources say otherwise later.
const ASK: u32 = 25;

#[derive(Default)]
pub struct Look {
    head: Option<Head>,
    asked: u32,
    top: u32,
    bottom: u32,
    done: bool,
}

impl Look {
    /// Takes whole transport packets.
    pub fn at(&mut self, packets: &[u8]) {
        for packet in packets.chunks_exact(PACKET) {
            if self.done {
                return;
            }
            if let Some(body) = start(packet) {
                self.units(body);
            }
        }
    }

    pub fn picture(&self) -> Option<Picture> {
        self.head.as_ref().map(|h| Picture {
            width: h.width,
            height: h.height,
            // What says nothing is nearly always sent top first.
            fields: h.fields.then_some(if self.bottom > self.top { Fields::BottomFirst } else { Fields::TopFirst }),
        })
    }

    fn units(&mut self, body: &[u8]) {
        let mut at = 0;
        while let Some(next) = body[at..].windows(3).position(|w| w == [0, 0, 1]) {
            at += next + 3;
            let Some(kind) = body.get(at).map(|b| b & 0x1f) else { return };
            let end = body[at..].windows(3).position(|w| w == [0, 0, 1]).map_or(body.len(), |n| at + n);
            let unit = &body[at + 1..end];
            match kind {
                7 => {
                    if let Some(head) = Head::read(unit) {
                        self.done = !head.fields;
                        self.head = Some(head);
                    }
                }
                6 => {
                    let order = self.head.as_ref().and_then(|h| h.order(unit));
                    self.top += u32::from(order == Some(3));
                    self.bottom += u32::from(order == Some(4));
                }
                1 | 5 => {
                    if self.head.is_some() {
                        self.asked += 1;
                        self.done |= self.asked >= ASK;
                    }
                    return;
                }
                _ => {}
            }
        }
    }
}

/// The start of a picture in this packet, without its wrapping.
fn start(packet: &[u8]) -> Option<&[u8]> {
    let body = 4 + if packet[3] & 0x20 != 0 { 1 + packet[4] as usize } else { 0 };
    let starts = packet[1] & 0x40 != 0 && packet[3] & 0x10 != 0;
    let body = packet.get(body..).filter(|b| starts && b.len() > 9 && b.starts_with(&[0, 0, 1]) && b[3] & 0xf0 == 0xe0)?;
    body.get(9 + body[8] as usize..)
}

/// What a sequence parameter set says, as far as it matters here.
#[derive(Debug, PartialEq, Eq)]
struct Head {
    width: u32,
    height: u32,
    fields: bool,
    /// Bits before the order of the halves in a timing message, if it has one.
    skip: Option<u32>,
}

impl Head {
    fn read(unit: &[u8]) -> Option<Head> {
        let data = unescape(unit);
        let mut b = Bits { data: &data, at: 0 };
        let profile = b.get(8)?;
        b.get(16)?;
        b.ue()?;
        let (mut chroma, mut apart) = (1, 0);
        if matches!(profile, 100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135) {
            chroma = b.ue()?;
            if chroma == 3 {
                apart = b.get(1)?;
            }
            b.ue()?;
            b.ue()?;
            b.get(1)?;
            if b.get(1)? == 1 {
                for list in 0..if chroma == 3 { 12 } else { 8 } {
                    if b.get(1)? == 1 {
                        let (mut last, mut next) = (8, 8);
                        for _ in 0..if list < 6 { 16 } else { 64 } {
                            if next != 0 {
                                next = b.se()?.wrapping_add(last + 256) % 256;
                            }
                            last = if next == 0 { last } else { next };
                        }
                    }
                }
            }
        }
        b.ue()?;
        match b.ue()? {
            0 => {
                b.ue()?;
            }
            1 => {
                b.get(1)?;
                b.se()?;
                b.se()?;
                for _ in 0..b.ue()?.min(255) {
                    b.se()?;
                }
            }
            _ => {}
        }
        b.ue()?;
        b.get(1)?;
        let (across, down) = (b.ue()?.checked_add(1)?, b.ue()?.checked_add(1)?);
        let fields = b.get(1)? == 0;
        if fields {
            b.get(1)?;
        }
        b.get(1)?;
        let halves = 1 + u32::from(fields);
        let (mut width, mut height) = (across.checked_mul(16)?, down.checked_mul(16 * halves)?);
        if b.get(1)? == 1 {
            let whole = chroma == 0 || apart == 1;
            let (x, y) = (if whole || chroma == 3 { 1 } else { 2 }, halves * if whole || chroma != 1 { 1 } else { 2 });
            let (left, right, top, bottom) = (b.ue()?, b.ue()?, b.ue()?, b.ue()?);
            width = width.checked_sub(left.checked_add(right)?.checked_mul(x)?)?;
            height = height.checked_sub(top.checked_add(bottom)?.checked_mul(y)?)?;
        }
        let skip = if b.get(1)? == 1 { Head::timing(&mut b).flatten() } else { None };
        Some(Head { width, height, fields, skip })
    }

    /// Reads on to whether pictures come with a timing message, and its layout.
    fn timing(b: &mut Bits) -> Option<Option<u32>> {
        if b.get(1)? == 1 && b.get(8)? == 255 {
            b.get(32)?;
        }
        if b.get(1)? == 1 {
            b.get(1)?;
        }
        if b.get(1)? == 1 {
            b.get(4)?;
            if b.get(1)? == 1 {
                b.get(24)?;
            }
        }
        if b.get(1)? == 1 {
            b.ue()?;
            b.ue()?;
        }
        if b.get(1)? == 1 {
            b.get(32)?;
            b.get(32)?;
            b.get(1)?;
        }
        let (mut delays, mut any) = (0, false);
        for _ in 0..2 {
            if b.get(1)? == 1 {
                any = true;
                let count = b.ue()?.min(31) + 1;
                b.get(8)?;
                for _ in 0..count {
                    b.ue()?;
                    b.ue()?;
                    b.get(1)?;
                }
                b.get(5)?;
                delays = b.get(5)? + b.get(5)? + 2;
                b.get(5)?;
            }
        }
        if any {
            b.get(1)?;
        }
        Some((b.get(1)? == 1).then_some(delays))
    }

    /// The timing message's word on the halves: 3 is top first, 4 bottom first.
    fn order(&self, unit: &[u8]) -> Option<u32> {
        let skip = self.skip?;
        let data = unescape(unit);
        let mut at = 0;
        let number = |at: &mut usize| {
            let mut n = 0;
            loop {
                let byte = *data.get(*at)?;
                *at += 1;
                n += usize::from(byte);
                if byte != 255 {
                    return Some(n);
                }
            }
        };
        // The last byte only marks the end.
        while at + 2 < data.len() {
            let (kind, size) = (number(&mut at)?, number(&mut at)?);
            let body = data.get(at..at + size)?;
            if kind == 1 {
                let mut b = Bits { data: body, at: skip as usize };
                return b.get(4);
            }
            at += size;
        }
        None
    }
}

/// Takes out the bytes that keep data from looking like the start of a unit.
fn unescape(unit: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(unit.len());
    for (i, byte) in unit.iter().enumerate() {
        if *byte != 3 || i < 2 || unit[i - 2..i] != [0, 0] {
            out.push(*byte);
        }
    }
    out
}

struct Bits<'a> {
    data: &'a [u8],
    at: usize,
}

impl Bits<'_> {
    fn get(&mut self, count: u32) -> Option<u32> {
        let mut out = 0u32;
        for _ in 0..count {
            let byte = self.data.get(self.at / 8)?;
            out = out << 1 | u32::from(byte >> (7 - self.at % 8) & 1);
            self.at += 1;
        }
        Some(out)
    }

    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.get(1)? == 0 {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        Some((1u32 << zeros) - 1 + self.get(zeros)?)
    }

    fn se(&mut self) -> Option<i32> {
        let n = self.ue()?;
        let half = (n / 2) as i32;
        Some(if n % 2 == 1 { half.wrapping_add(1) } else { -half })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Writes bits the way encoders do.
    #[derive(Default)]
    struct Pen(Vec<bool>);

    impl Pen {
        fn put(&mut self, value: u32, count: u32) -> &mut Self {
            (0..count).rev().for_each(|i| self.0.push(value >> i & 1 == 1));
            self
        }
        fn ue(&mut self, value: u32) -> &mut Self {
            let size = 32 - (value + 1).leading_zeros();
            self.put(0, size - 1).put(value + 1, size)
        }
        fn bytes(&self) -> Vec<u8> {
            let mut out = Vec::new();
            for bits in self.0.chunks(8) {
                let byte = bits.iter().enumerate().fold(0, |b, (i, on)| b | u8::from(*on) << (7 - i));
                // As in a real unit, nothing inside may look like a start.
                if byte <= 3 && out.ends_with(&[0, 0]) {
                    out.push(3);
                }
                out.push(byte);
            }
            out
        }
    }

    /// 1080 lines, in halves or whole, with or without a timing message.
    fn head(fields: bool, timed: bool) -> Vec<u8> {
        let mut pen = Pen::default();
        pen.put(100, 8).put(0, 8).put(40, 8).ue(0).ue(1).ue(0).ue(0).put(0, 2);
        pen.ue(0).ue(0).ue(2).ue(4).put(0, 1).ue(119).ue(if fields { 33 } else { 67 });
        pen.put(u32::from(!fields), 1);
        if fields {
            pen.put(1, 1);
        }
        pen.put(1, 1).put(1, 1).ue(0).ue(0).ue(0).ue(if fields { 2 } else { 4 });
        pen.put(1, 1).put(1, 1).put(1, 8).put(0, 1).put(0, 1).put(0, 1);
        pen.put(1, 1).put(1, 32).put(50, 32).put(1, 1);
        // One rate, with delays of 24 and 24 bits.
        pen.put(1, 1).ue(0).put(0, 8).ue(10).ue(10).put(0, 1).put(23, 5).put(23, 5).put(23, 5).put(24, 5).put(0, 1);
        pen.put(0, 1).put(u32::from(timed), 1).put(0, 1).put(1, 1);
        pen.bytes()
    }

    fn timing(order: u32) -> Vec<u8> {
        let mut pen = Pen::default();
        pen.put(77, 24).put(0, 24).put(order, 4).put(0, 4);
        let body = pen.bytes();
        // Something else first, as captions often are.
        [&[4, 3, 9, 9, 9, 1, body.len() as u8][..], &body, &[0x80]].concat()
    }

    fn picture(units: &[(u8, Vec<u8>)]) -> Vec<u8> {
        let mut p = vec![0x47, 0x41, 0, 0x10, 0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5, 0x21, 0, 1, 0, 1];
        for (kind, unit) in units {
            p.extend([0, 0, 1, *kind]);
            p.extend(unit);
        }
        p.resize(PACKET, 0xff);
        p
    }

    #[test]
    fn knows_halves_from_whole_pictures() {
        let look = |head: Vec<u8>, order: Option<u32>| {
            let mut look = Look::default();
            // Joined between two whole pictures: nothing to go by yet.
            look.at(&picture(&[(0x41, vec![9; 20])]));
            assert_eq!(look.picture(), None);
            look.at(&picture(&[(9, vec![0xf0]), (0x67, head), (0x65, vec![9; 20])]));
            for _ in 0..30 {
                look.at(&picture(&[(9, vec![0xf0]), (6, order.map_or(vec![4, 1, 9, 0x80], timing)), (0x41, vec![9; 20])]));
            }
            look.picture().unwrap()
        };
        let whole = Picture { width: 1920, height: 1080, fields: None };
        assert_eq!(look(head(false, true), Some(0)), whole);
        assert_eq!(look(head(true, true), Some(3)), Picture { fields: Some(Fields::TopFirst), ..whole });
        assert_eq!(look(head(true, true), Some(4)), Picture { fields: Some(Fields::BottomFirst), ..whole });
        assert_eq!(look(head(true, false), Some(4)), Picture { fields: Some(Fields::TopFirst), ..whole });
        assert_eq!(look(head(true, true), None), Picture { fields: Some(Fields::TopFirst), ..whole });
    }

    #[test]
    fn survives_anything() {
        let good = picture(&[(0x67, head(true, true)), (6, timing(4)), (0x41, vec![9; 20])]);
        let mut seed = 7u32;
        for round in 0..20_000 {
            let mut spoilt = good.clone();
            for _ in 0..1 + round % 5 {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                spoilt[(seed >> 8) as usize % PACKET] = (seed >> 16) as u8;
            }
            let mut look = Look::default();
            look.at(&spoilt);
            look.at(&good);
            look.picture();
        }
        for cut in 0..60 {
            Head::read(&head(true, true)[..cut.min(head(true, true).len())]);
        }
    }
}
