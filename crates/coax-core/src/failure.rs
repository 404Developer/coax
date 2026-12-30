//! Turns transport failures into something a viewer can act on.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// The account is already streaming on as many devices as it allows.
    Limit,
    Auth,
    Missing,
    Server,
    Offline,
    Format,
}

/// Providers signal "too many connections" in different ways; 403 is ambiguous,
/// so it only counts as a limit when the caller knows other streams are open or
/// the body says so.
pub fn classify(status: u16, body: &str, others_open: bool) -> Kind {
    let body = body.to_ascii_lowercase();
    let says_limit = ["max connection", "too many", "connection limit", "max_connections", "already in use", "concurrent"]
        .iter()
        .any(|needle| body.contains(needle));
    match status {
        0 => Kind::Offline,
        _ if says_limit => Kind::Limit,
        429 | 458 | 509 => Kind::Limit,
        403 if others_open => Kind::Limit,
        401 | 403 | 407 => Kind::Auth,
        404 | 410 => Kind::Missing,
        _ => Kind::Server,
    }
}

pub fn explain(kind: Kind) -> &'static str {
    match kind {
        Kind::Limit => "All connections on this source are in use. Another device may be watching.",
        Kind::Auth => "The source refused this. Its connections may be in use on other devices, or the link may have expired.",
        Kind::Missing => "This channel isn't available right now.",
        Kind::Server => "The source is having trouble with this channel.",
        Kind::Offline => "Coax couldn't reach the source. Check the connection.",
        Kind::Format => "This device can't play the channel's video format.",
    }
}

/// Some say so themselves, on the page they send in place of everything else.
/// Then nothing here will open, and it isn't the channel, the link or Coax.
pub fn upkeep(kind: Kind, body: &str) -> Option<&'static str> {
    (kind == Kind::Server && body.to_ascii_lowercase().contains("maintenance")).then_some("The source is down for maintenance. Try again later.")
}

/// The same failures when fetching a playlist or a guide instead of a channel.
pub fn explain_download(kind: Kind) -> &'static str {
    match kind {
        Kind::Missing => "Nothing was found at this link. Check that it's correct.",
        Kind::Server => "The source is having trouble right now. Try again later.",
        _ => explain(kind),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_connection_limits() {
        assert_eq!(classify(429, "", false), Kind::Limit);
        assert_eq!(classify(403, "", true), Kind::Limit);
        assert_eq!(classify(403, "Max connections reached", false), Kind::Limit);
        assert_eq!(classify(403, "", false), Kind::Auth);
        assert_eq!(classify(404, "", true), Kind::Missing);
        assert_eq!(classify(502, "", true), Kind::Server);
        assert_eq!(classify(0, "", false), Kind::Offline);
    }

    #[test]
    fn a_source_that_is_down_for_everyone_says_so() {
        let page = "<!DOCTYPE html><title>Maintenance in Progress</title>";
        assert!(upkeep(classify(503, page, false), page).is_some());
        assert!(upkeep(classify(503, "", false), "").is_none());
        // A channel can be called that, and a refusal is still a refusal.
        assert!(upkeep(classify(403, page, false), page).is_none());
    }

    #[test]
    fn downloads_are_not_described_as_channels() {
        for kind in [Kind::Limit, Kind::Auth, Kind::Missing, Kind::Server, Kind::Offline] {
            assert!(!explain_download(kind).contains("channel"), "{kind:?}");
        }
    }
}
