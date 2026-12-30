//! Puts right what a provider's own repackaging does to a transport stream.
//! Players take the clocks in it at their word and never look for a lost
//! packet edge again, so without this one slip leaves a channel that keeps
//! arriving but doesn't play:
//!
//! - **Edges.** Bytes went missing and packets no longer start where they should.
//! - **Jumps.** The source left a piece out, or started over.
//! - **Drift.** Sound and picture that arrive side by side carry clocks many
//!   seconds apart. A player waits for sound to match the picture, for good.
//!
//! A stream with none of this passes through byte for byte. A source that broke
//! off can be joined again below the player: [`Tidy::rejoin`] makes one stream
//! of the two, so the picture pauses instead of starting over.
//!
//! The Android app has the same in Kotlin (`Tidy.kt`). Both have to give the
//! answers in `tests/vectors/tidy.gz`, so a change here needs one there.

/// One transport packet.
pub const PACKET: usize = 188;
const MARK: u8 = 0x47;
/// The stream's clock ticks this often a second, and starts over at `WRAP`.
const SECOND: i64 = 90_000;
const WRAP: i64 = 1 << 33;
/// Put between what came before a jump and what comes after.
const STEP: i64 = SECOND / 30;
/// A clock that moves on by more than this between two entries has jumped.
const JUMP: i64 = SECOND * 3 / 2;
/// Tracks sent side by side are never honestly this far apart.
const APART: i64 = SECOND * 3;
/// How far sound usually trails the picture sent beside it, until a stream
/// shows its own habit. What arrives together belongs together: in a source
/// that drifts, the clocks part by exactly the sound that went missing.
const BESIDE: i64 = SECOND / 5;
/// Nobody sees lips that are off by less.
const NEAR: i64 = SECOND / 25;
/// Packets to look through for a whole picture, about 4 MB, before going on without.
const SEARCH: u32 = 22_000;

/// How far `a` is ahead of `b`, on a clock that starts over.
fn ahead(a: i64, b: i64) -> i64 {
    let gap = (a - b).rem_euclid(WRAP);
    if gap >= WRAP / 2 { gap - WRAP } else { gap }
}

/// What was put right so far.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Repairs {
    pub edges: u32,
    pub jumps: u32,
    pub drifts: u32,
    /// Times the source was joined again.
    pub joins: u32,
}

impl std::fmt::Display for Repairs {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "joined again {}, lost packet edges {}, clock jumps {}, sound and picture apart {}", self.joins, self.edges, self.jumps, self.drifts)
    }
}

struct Track {
    pid: u16,
    picture: bool,
    /// Not heard from since the source was joined again.
    fresh: bool,
    /// Its latest time as the source gave it, counted on past `WRAP`.
    clock: i64,
    /// Added to every time of this track.
    shift: i64,
    /// Where it began, shifted.
    first: i64,
    /// How far it usually trails the latest of the others. Lips depend on it.
    lag: i64,
    /// Its place beside the others was a guess, to be put right once they run together.
    guessed: bool,
    /// Lately: its own time and the latest of the others.
    seen: Vec<(i64, i64)>,
}

impl Track {
    fn at(&self) -> i64 {
        self.clock + self.shift
    }

    /// Says how far it trails the others, once that has held for a second in
    /// which they all ran on. Sound and picture sent in turns don't, and a
    /// piece of one without the other has nothing to compare.
    fn steady(&mut self, others: i64) -> Option<i64> {
        self.seen.push((self.at(), others));
        let (from, beside) = self.seen[0];
        if self.at() - from < SECOND {
            return None;
        }
        let mut trails: Vec<i64> = self.seen.drain(..).map(|(at, others)| others - at).collect();
        trails.sort_unstable();
        let held = trails[trails.len() - 1] - trails[0] < SECOND / 2 && others - beside > SECOND / 2;
        (held && trails.len() >= 3).then(|| trails[trails.len() / 2])
    }
}

#[derive(Default)]
pub struct Tidy {
    rest: Vec<u8>,
    tracks: Vec<Track>,
    /// The latest time of any track, shifted.
    head: i64,
    repairs: Repairs,
    /// Packets left out so far on the way to a picture that decoding can start from.
    search: Option<u32>,
}

impl Tidy {
    pub fn repairs(&self) -> Repairs {
        self.repairs
    }

    /// What comes next is from a new connection to the same source. That starts
    /// halfway through a picture, and usually a few seconds before the old one ended.
    pub fn rejoin(&mut self) {
        self.rest.clear();
        self.repairs.joins += 1;
        for track in &mut self.tracks {
            track.fresh = true;
            track.seen.clear();
        }
        self.search = self.tracks.iter().any(|t| t.picture).then_some(0);
    }

    /// Takes data as it arrives and gives back whole packets, put right.
    pub fn feed(&mut self, data: &[u8]) -> Vec<u8> {
        self.rest.extend_from_slice(data);
        let mut rest = std::mem::take(&mut self.rest);
        let mut out = Vec::with_capacity(rest.len());
        let mut at = 0;
        while at + PACKET <= rest.len() {
            let mark = |i: usize| rest.get(i).map(|b| *b == MARK);
            if mark(at) != Some(true) || (mark(at + PACKET) == Some(false) && mark(at + 2 * PACKET) != Some(true)) {
                // One spoilt mark between good ones is only that.
                if at > 0 && mark(at + PACKET) == Some(true) && mark(at + 2 * PACKET) == Some(true) {
                    rest[at] = MARK;
                } else {
                    let edge = (at + 1..rest.len().saturating_sub(2 * PACKET)).find(|i| (0..3).all(|n| rest[i + n * PACKET] == MARK));
                    let Some(edge) = edge else {
                        // Too little to tell yet. What can't hold an edge any more goes.
                        at = at.max(rest.len().saturating_sub(2 * PACKET));
                        break;
                    };
                    self.repairs.edges += u32::from(self.search.is_none());
                    at = edge;
                }
            }
            if let Some(left_out) = self.search {
                // Until the next whole picture, decoders would paint nonsense.
                if left_out < SEARCH && !whole(&rest[at..at + PACKET]) {
                    self.search = Some(left_out + 1);
                    at += PACKET;
                    continue;
                }
                self.search = None;
            }
            let from = out.len();
            out.extend_from_slice(&rest[at..at + PACKET]);
            self.retime(&mut out[from..]);
            at += PACKET;
        }
        rest.drain(..at);
        self.rest = rest;
        out
    }

    /// Rewrites the times in one packet, if it has any that need it.
    fn retime(&mut self, packet: &mut [u8]) {
        let pid = u16::from(packet[1] & 0x1f) << 8 | u16::from(packet[2]);
        let extra = if packet[3] & 0x20 != 0 { 1 + packet[4] as usize } else { 0 };
        let body = 4 + extra;
        let starts = packet[1] & 0x40 != 0 && packet[3] & 0x10 != 0;
        if starts && body + 14 <= PACKET && packet[body..].starts_with(&[0, 0, 1]) && timed(packet[body + 3]) {
            let flags = packet[body + 7] >> 6;
            let (shown, decoded) = (body + 9, body + 14);
            let both = flags == 3 && decoded + 5 <= PACKET;
            if flags >= 2 {
                let picture = packet[body + 3] & 0xf0 == 0xe0;
                let shift = self.place(pid, picture, stamp(&packet[if both { decoded } else { shown }..]));
                if shift != 0 {
                    restamp(&mut packet[shown..], shift);
                    if both {
                        restamp(&mut packet[decoded..], shift);
                    }
                }
            }
        }
        // The clock reference travels with one of the tracks.
        if extra >= 7 && packet[5] & 0x10 != 0 {
            let shift = self.tracks.iter().find(|t| t.pid == pid).or(self.tracks.first()).map_or(0, |t| t.shift);
            if shift != 0 {
                let b = &mut packet[6..11];
                let base = i64::from(b[0]) << 25 | i64::from(b[1]) << 17 | i64::from(b[2]) << 9 | i64::from(b[3]) << 1 | i64::from(b[4] >> 7);
                let base = (base + shift).rem_euclid(WRAP);
                b[0] = (base >> 25) as u8;
                b[1] = (base >> 17) as u8;
                b[2] = (base >> 9) as u8;
                b[3] = (base >> 1) as u8;
                b[4] = b[4] & 0x7f | ((base & 1) as u8) << 7;
            }
        }
    }

    /// How much to add to a track's times, given the next one.
    fn place(&mut self, pid: u16, picture: bool, time: i64) -> i64 {
        let head = self.head;
        let beside = |t: &Track| t.clock + ahead(time, t.clock) + t.shift;
        let Some(index) = self.tracks.iter().position(|t| t.pid == pid) else {
            // The first track sets the clock. The next ones join it, unless
            // what they say can't be true of data sent side by side.
            let (clock, shift) = match self.tracks.first() {
                None => (time, 0),
                Some(other) if beside(other) >= other.first - APART && beside(other) <= head + APART => (time, beside(other) - time),
                Some(_) => {
                    self.repairs.drifts += 1;
                    (time, if picture { head + BESIDE } else { head - BESIDE } - time)
                }
            };
            let at = clock + shift;
            self.head = if self.tracks.is_empty() { at } else { head.max(at) };
            let guessed = self.repairs.drifts > 0;
            self.tracks.iter_mut().for_each(|t| t.guessed |= guessed);
            self.tracks.push(Track { pid, picture, fresh: false, clock, shift, first: at, lag: if picture { -BESIDE } else { BESIDE }, guessed, seen: Vec::new() });
            return shift;
        };

        let track = &self.tracks[index];
        let step = ahead(time, track.clock);
        let clock = track.clock + step;
        let same = clock + track.shift;
        let mut shift = track.shift;
        let fresh = track.fresh;
        self.tracks[index].fresh = false;
        if !fresh && step > -SECOND / 2 && step < JUMP {
            // It runs on. It may still trail: a piece of it was left out and
            // its clock doesn't say so.
            let others = self.tracks.iter().enumerate().filter(|(i, _)| *i != index).map(|(_, t)| t.at()).max();
            let track = &mut self.tracks[index];
            track.clock = clock;
            if let Some(trails) = others.and_then(|others| track.steady(others)) {
                let off = trails - track.lag;
                if trails > APART || (track.guessed && !picture && off.abs() > NEAR) {
                    // Once more after this, until a steady second confirms it.
                    shift += off;
                    track.guessed = true;
                    self.repairs.drifts += u32::from(trails > APART);
                } else {
                    // Only a source that still behaves shows what is usual for it.
                    if self.repairs.drifts == 0 {
                        track.lag = trails;
                    }
                    track.guessed = false;
                }
            }
        } else if fresh || (same - head).abs() >= JUMP {
            // A jump. If another track made it already, this one follows.
            let follow = self.tracks.iter().enumerate().filter(|(i, t)| *i != index && !t.fresh).map(|(_, t)| beside(t)).find(|at| (at - head).abs() < APART);
            let (at, lag) = (self.tracks[index].at(), self.tracks[index].lag);
            let first = !self.tracks.iter().enumerate().any(|(i, t)| i != index && !t.fresh);
            let to = follow.unwrap_or_else(|| {
                if fresh && !first {
                    // Its clock was never like the others', so its usual place is the best guess.
                    return head - lag;
                }
                if fresh && same > head && same - head < SECOND / 4 {
                    return same;
                }
                self.repairs.jumps += u32::from(!fresh);
                (if !fresh && head - at < JUMP { at } else { head }) + STEP
            });
            shift = to - clock;
            let track = &mut self.tracks[index];
            track.guessed |= follow.is_none();
            track.seen.clear();
        }
        let track = &mut self.tracks[index];
        (track.clock, track.shift) = (clock, shift);
        self.head = head.max(track.at());
        shift
    }
}

/// Whether this kind of stream carries times.
fn timed(id: u8) -> bool {
    !matches!(id, 0xbc | 0xbe | 0xbf | 0xf0..=0xf2 | 0xf8 | 0xff)
}

/// Whether a picture starts in this packet that decoding can start from.
fn whole(packet: &[u8]) -> bool {
    let extra = if packet[3] & 0x20 != 0 { 1 + packet[4] as usize } else { 0 };
    let body = 4 + extra;
    if packet[1] & 0x40 == 0 || packet[3] & 0x10 == 0 || body + 9 > PACKET || !packet[body..].starts_with(&[0, 0, 1]) || packet[body + 3] & 0xf0 != 0xe0 {
        return false;
    }
    // Most sources mark it. In the others, look for what comes before one in
    // H.264, MPEG-2 and HEVC.
    (extra > 1 && packet[5] & 0x40 != 0)
        || packet[body + 9..].windows(4).any(|w| w.starts_with(&[0, 0, 1]) && (w[3] & 0x9f == 7 || w[3] == 0xb3 || w[3] == 0x40))
}

fn stamp(b: &[u8]) -> i64 {
    i64::from(b[0] >> 1 & 7) << 30 | i64::from(b[1]) << 22 | i64::from(b[2] >> 1) << 15 | i64::from(b[3]) << 7 | i64::from(b[4] >> 1)
}

fn restamp(b: &mut [u8], shift: i64) {
    let time = (stamp(b) + shift).rem_euclid(WRAP);
    b[0] = b[0] & 0xf1 | ((time >> 30) as u8 & 7) << 1;
    b[1] = (time >> 22) as u8;
    b[2] = b[2] & 1 | ((time >> 15 & 0x7f) as u8) << 1;
    b[3] = (time >> 7) as u8;
    b[4] = b[4] & 1 | ((time & 0x7f) as u8) << 1;
}

#[cfg(test)]
mod tests {
    use super::*;

    const PICTURE: u16 = 0x100;
    const SOUND: u16 = 0x101;

    /// A packet that starts a picture or a piece of sound at a time in seconds.
    fn entry(pid: u16, seconds: f64) -> Vec<u8> {
        let mut p = vec![MARK, 0x40 | (pid >> 8) as u8, pid as u8, 0x30, 7, 0x10];
        let time = (seconds * SECOND as f64) as i64;
        let base = time.rem_euclid(WRAP);
        p.extend([(base >> 25) as u8, (base >> 17) as u8, (base >> 9) as u8, (base >> 1) as u8, (base as u8 & 1) << 7 | 0x7e, 0]);
        p.extend([0, 0, 1, if pid == PICTURE { 0xe0 } else { 0xc0 }, 0, 0, 0x80, 0xc0, 10]);
        for mark in [0x31, 0x11] {
            let mut t = [mark, 0, 1, 0, 1];
            restamp(&mut t, time);
            p.extend(t);
        }
        p.resize(PACKET, 0xaa);
        p
    }

    /// The times in a stream: (track, decoded, shown, clock reference), in seconds.
    fn times(data: &[u8]) -> Vec<(u16, f64)> {
        assert_eq!(data.len() % PACKET, 0);
        data.chunks(PACKET)
            .map(|p| {
                assert_eq!(p[0], MARK);
                let (shown, decoded) = (stamp(&p[21..]), stamp(&p[26..]));
                let base = i64::from(p[6]) << 25 | i64::from(p[7]) << 17 | i64::from(p[8]) << 9 | i64::from(p[9]) << 1 | i64::from(p[10] >> 7);
                assert_eq!((shown, base), (decoded, decoded), "every clock in a packet moves together");
                (u16::from(p[1] & 0x1f) << 8 | u16::from(p[2]), decoded as f64 / SECOND as f64)
            })
            .collect()
    }

    /// Pictures and sound side by side, 10 of each a second, from times that may be wrong.
    fn stream(seconds: std::ops::Range<u32>, picture: impl Fn(f64) -> Option<f64>, sound: impl Fn(f64) -> Option<f64>) -> Vec<u8> {
        let mut out = Vec::new();
        for tick in seconds.start * 10..seconds.end * 10 {
            let at = f64::from(tick) / 10.0;
            for (pid, time) in [(PICTURE, picture(at)), (SOUND, sound(at))] {
                if let Some(time) = time {
                    out.extend(entry(pid, time));
                }
            }
        }
        out
    }

    /// The largest gap between the tracks, and the largest step of each, after `from` entries.
    fn judge(times: &[(u16, f64)], from: usize) -> (f64, f64) {
        let (mut last, mut gap, mut step) = ([None::<f64>; 2], 0f64, 0f64);
        for (n, (pid, at)) in times.iter().enumerate() {
            let track = usize::from(*pid == SOUND);
            if let Some(before) = last[track] {
                if n > from {
                    assert!(*at > before, "time never goes back: {before} then {at}");
                    step = step.max(at - before);
                }
            }
            last[track] = Some(*at);
            if let ([Some(a), Some(b)], true) = (last, n > from) {
                gap = gap.max((a - b).abs());
            }
        }
        (gap, step)
    }

    /// How far the last sound trails the picture sent just before it.
    fn trails(times: &[(u16, f64)]) -> f64 {
        let last = |pid| times.iter().rfind(|t| t.0 == pid).unwrap().1;
        last(PICTURE) - last(SOUND)
    }

    #[test]
    fn leaves_a_good_stream_alone() {
        // Including the moment the clock starts over, after a day and two hours.
        let start = WRAP as f64 / SECOND as f64 - 5.0;
        let data = stream(0..20, |t| Some(start + t), |t| Some(start + t - 0.3));
        let mut tidy = Tidy::default();
        // However it is cut up on the way.
        let out: Vec<u8> = data.chunks(101).flat_map(|c| tidy.feed(c)).collect();
        assert!(out == data);
        assert_eq!(tidy.repairs(), Repairs::default());
    }

    #[test]
    fn brings_sound_and_picture_together() {
        // As the source's clocks were 75 seconds apart on joining.
        for (picture, sound) in [(1013.9, 938.6), (938.6, 1013.9)] {
            let mut tidy = Tidy::default();
            let out = times(&tidy.feed(&stream(0..10, |t| Some(picture + t), |t| Some(sound + t))));
            let (gap, step) = judge(&out, 0);
            assert!(gap < 0.35 && step < 0.2, "{gap} {step}");
            assert!((trails(&out) - 0.2).abs() < 0.01, "{}", trails(&out));
            assert_eq!(tidy.repairs(), Repairs { drifts: 1, ..Default::default() });
        }
    }

    #[test]
    fn closes_the_hole_where_a_piece_was_left_out() {
        for jump in [5.0, 40.0, -126.6] {
            let after = move |t: f64| if t < 4.0 { t } else { t + jump };
            let mut tidy = Tidy::default();
            let out = times(&tidy.feed(&stream(0..10, |t| Some(200.0 + after(t)), |t| Some(199.8 + after(t)))));
            let (gap, step) = judge(&out, 0);
            assert!(gap < 0.5 && step < 0.5, "{jump}: {gap} {step}");
            assert_eq!(tidy.repairs().jumps, 1, "{jump}");
        }
        // The picture's clock says so, the sound's doesn't: this is how they drift apart.
        let mut tidy = Tidy::default();
        let out = times(&tidy.feed(&stream(0..60, |t| Some(100.0 + t + 5.0 * (t / 10.0).floor()), |t| Some(100.0 + t))));
        let (gap, step) = judge(&out, 0);
        assert!(gap < 0.5 && step < 0.5, "{gap} {step}");
    }

    #[test]
    fn notices_sound_that_was_left_out_without_a_word() {
        // Five seconds of pictures come alone, then the sound goes on as if nothing had happened.
        let sound = |t: f64| if t < 5.0 { Some(50.0 + t) } else if t < 10.0 { None } else { Some(45.0 + t) };
        let mut tidy = Tidy::default();
        let out = times(&tidy.feed(&stream(0..20, |t| Some(50.0 + t), sound)));
        assert!(judge(&out, out.len() - 100).0 < 0.2);
        assert_eq!(tidy.repairs().drifts, 1);
        // Lips match as they did before, whatever this source's habit is.
        for habit in [0.05, 0.3, 0.6] {
            let out = times(&Tidy::default().feed(&stream(0..30, |t| Some(50.0 + t), |t| sound(t).map(|s| s - habit))));
            assert!((trails(&out) - habit).abs() < 0.03, "{habit}: {}", trails(&out));
        }
    }

    #[test]
    fn keeps_lips_matching_through_all_of_it() {
        // As recorded: joined in a piece of sound without pictures, five seconds of
        // either missing now and then, and a source that starts over in between.
        let habit = 0.22;
        for joined_at in [0, 7, 13] {
            let mut data = Vec::new();
            let (mut lost, mut over) = (0.0, 0.0);
            for tick in 0..12_000 {
                let at = f64::from(tick) / 100.0;
                let piece = tick / 500;
                if tick % 500 == 0 && piece % 5 == 3 {
                    lost += 5.0;
                }
                if tick == 6000 {
                    over = -1300.0;
                }
                if tick / 100 < joined_at {
                    continue;
                }
                if tick % 4 == 0 && piece % 5 != 1 {
                    data.extend(entry(PICTURE, 5000.0 + at + over));
                }
                if tick % 15 == 0 && piece % 5 != 3 {
                    data.extend(entry(SOUND, 5000.0 + at - habit - 40.0 - lost + over));
                }
            }
            let out = times(&Tidy::default().feed(&data));
            // Sound sits where it did in the source, but for the second it takes to
            // notice each time. Sound that came without pictures has no place to check.
            let (mut picture, mut near, mut all) = (None, 0, 0);
            for (pid, at) in &out {
                if *pid == PICTURE {
                    picture = Some(*at);
                } else if let Some(beside) = picture.take() {
                    all += 1;
                    near += usize::from((beside - at - 0.2f64).abs() < 0.06);
                }
            }
            // Five pieces without sound, a new start, and joining: eight sounds or so each.
            assert!(all > 300 && all - near <= 7 * 9, "joined at {joined_at}: {near} of {all}");
        }
    }

    /// Sound and picture with a whole picture every second, on the source's own clock.
    fn joined_at(seconds: std::ops::Range<f64>, late: f64) -> Vec<u8> {
        let mut out = Vec::new();
        for tick in (seconds.start * 10.0) as i32..(seconds.end * 10.0) as i32 {
            let at = f64::from(tick) / 10.0;
            let mut picture = entry(PICTURE, at);
            if tick % 10 == 0 {
                picture[5] |= 0x40;
            }
            out.extend(picture);
            out.extend(entry(SOUND, at - 0.2 - late));
        }
        out
    }

    #[test]
    fn makes_one_stream_of_a_source_that_was_joined_again() {
        // The new connection starts before the old one ended, after it, or on another clock.
        for (from, late) in [(107.4, 0.0), (109.7, 0.0), (110.3, 0.0), (113.0, 0.0), (900.0, 0.0), (3.0, 0.0), (107.4, 40.0)] {
            let mut tidy = Tidy::default();
            let mut data = tidy.feed(&joined_at(100.0..110.0, late));
            let before = data.len() / PACKET;
            tidy.feed(&[MARK; 50]);
            tidy.rejoin();
            // Cut anywhere, as connections are.
            data.extend(joined_at(from..from + 10.0, late)[77..].chunks(1000).flat_map(|c| tidy.feed(c)));
            assert!(data[before * PACKET + 5] & 0x40 != 0, "{from}: goes on with a whole picture");
            let out = times(&data);
            let (gap, step) = judge(&out, 20);
            assert!(gap < 0.5 && step < 1.2, "{from}, {late}: {gap} {step}");
            assert!((trails(&out) - 0.2).abs() < 0.05, "{from}, {late}: {}", trails(&out));
            assert!(out.len() > before + 170, "{from}: nothing more is left out");
            assert_eq!((tidy.repairs().joins, tidy.repairs().jumps, tidy.repairs().edges), (1, 0, 0), "{from}");
        }
    }

    #[test]
    fn goes_on_after_joining_again_whatever_comes() {
        // Radio has no pictures to wait for.
        let radio = |from: f64| stream(0..5, |_| None, |t| Some(from + t));
        let mut tidy = Tidy::default();
        let mut data = tidy.feed(&radio(50.0));
        tidy.rejoin();
        data.extend(tidy.feed(&radio(52.0)));
        assert_eq!(data.len(), radio(0.0).len() * 2);
        assert!(times(&data).windows(2).all(|w| w[1].1 > w[0].1));
        // A source that never marks a whole picture is let through in the end.
        let mut tidy = Tidy::default();
        tidy.feed(&stream(0..5, Some, Some));
        tidy.rejoin();
        let minute = stream(5..65, Some, Some);
        let passed = (0..30).map(|_| tidy.feed(&minute).len()).sum::<usize>();
        assert_eq!(passed, minute.len() * 30 - SEARCH as usize * PACKET);
    }

    /// What `Tidy.kt` is checked against: streams, how they arrive, and what comes out.
    #[test]
    fn answers_as_the_android_app_does() {
        let sound = |t: f64| if t < 5.0 { Some(50.0 + t) } else if t < 10.0 { None } else { Some(45.0 + t) };
        let good = stream(0..10, Some, Some);
        let slipped = [&good[..PACKET * 60 + 40], &good[PACKET * 60 + 97..]].concat();
        let wrap = WRAP as f64 / SECOND as f64 - 3.0;
        let after = |t: f64| if t < 4.0 { t } else { t - 126.6 };
        let cases: Vec<Vec<Vec<u8>>> = vec![
            vec![stream(0..8, |t| Some(wrap + t), |t| Some(wrap + t - 0.3))],
            vec![stream(0..10, |t| Some(1013.9 + t), |t| Some(938.6 + t))],
            vec![stream(0..10, |t| Some(200.0 + after(t)), |t| Some(199.8 + after(t)))],
            vec![stream(0..40, |t| Some(100.0 + t + 5.0 * (t / 10.0).floor()), |t| Some(100.0 + t))],
            vec![stream(0..20, |t| Some(50.0 + t), sound)],
            vec![slipped],
            vec![joined_at(100.0..110.0, 40.0), joined_at(107.4..117.0, 40.0)[77..].to_vec(), joined_at(3.0..9.0, 0.0)],
        ];
        let mut said = Vec::new();
        let number = |out: &mut Vec<u8>, n: usize| out.extend((n as u32).to_be_bytes());
        number(&mut said, cases.len());
        for parts in &cases {
            let (mut tidy, mut out) = (Tidy::default(), Vec::new());
            number(&mut said, parts.len());
            for (i, part) in parts.iter().enumerate() {
                if i > 0 {
                    tidy.rejoin();
                }
                number(&mut said, part.len());
                said.extend(part);
                out.extend(part.chunks(1000).flat_map(|c| tidy.feed(c)));
            }
            number(&mut said, out.len());
            said.extend(out);
            let r = tidy.repairs();
            [r.edges, r.jumps, r.drifts, r.joins].iter().for_each(|n| number(&mut said, *n as usize));
        }
        let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests/vectors/tidy.gz");
        if std::env::var_os("COAX_VECTORS").is_some() {
            use std::io::Write;
            let mut gz = flate2::write::GzEncoder::new(std::fs::File::create(file).unwrap(), flate2::Compression::best());
            gz.write_all(&said).unwrap();
            gz.finish().unwrap();
        }
        let mut kept = Vec::new();
        std::io::Read::read_to_end(&mut flate2::read::GzDecoder::new(std::fs::File::open(file).unwrap()), &mut kept).unwrap();
        assert!(said == kept, "run this once with COAX_VECTORS=1, and bring Tidy.kt in line");
    }

    #[test]
    fn respects_streams_that_are_only_unusual() {
        // A still picture every eight seconds beside steady sound, and a hole in the picture alone.
        let still = |t: f64| (t % 8.0 == 0.0).then_some(t);
        let hole = |t: f64| (!(5.0..12.0).contains(&t)).then_some(t);
        // Sound and picture sent in turns, four seconds of each.
        let mut turns = Vec::new();
        for turn in 0..6 {
            for pid in [PICTURE, SOUND] {
                (0..40).for_each(|n| turns.extend(entry(pid, 10.0 + f64::from(turn * 4) + f64::from(n) / 10.0)));
            }
        }
        for data in [stream(0..40, still, Some), stream(0..20, hole, Some), turns] {
            let mut tidy = Tidy::default();
            assert!(tidy.feed(&data) == data);
            assert_eq!(tidy.repairs(), Repairs::default());
        }
    }

    #[test]
    fn finds_the_packets_again_after_a_slip() {
        let good = stream(0..10, Some, Some);
        for (cut, lost) in [(PACKET * 60 + 40, 57), (PACKET * 60, 1), (PACKET * 60 + 187, 188 * 3 + 5)] {
            for size in [64, 1000, good.len()] {
                let slipped: Vec<u8> = good[..cut].iter().chain(&good[cut + lost..]).copied().collect();
                let mut tidy = Tidy::default();
                let out: Vec<u8> = slipped.chunks(size).flat_map(|c| tidy.feed(c)).collect();
                assert!(out.chunks(PACKET).all(|p| p.len() == PACKET && p[0] == MARK));
                assert!(out.len() + PACKET * 7 >= good.len(), "only the spoilt packets go");
                assert!(out.ends_with(&good[good.len() - PACKET * 50..]), "cut {cut}, lost {lost}, in pieces of {size}");
                assert_eq!(tidy.repairs().edges, 1);
            }
        }
        // A single spoilt mark costs nothing.
        let mut spoilt = good.clone();
        spoilt[PACKET * 30] = 0;
        assert!(Tidy::default().feed(&spoilt) == good);
    }

    #[test]
    fn survives_anything() {
        let mut seed = 7u32;
        let noise: Vec<u8> = (0..60_000).map(|_| { seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); if seed >> 28 == 0 { MARK } else { (seed >> 16) as u8 } }).collect();
        let mut tidy = Tidy::default();
        for size in [1, 187, 188, 189, 5000] {
            for piece in noise.chunks(size) {
                tidy.feed(piece);
                assert!(tidy.rest.len() < 4 * PACKET + size, "nothing piles up");
            }
        }
    }
}
