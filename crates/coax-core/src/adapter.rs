//! Source adapters. An adapter declares the settings it needs and turns them
//! into playlist and guide links. The settings screen is generated from
//! [`SourceAdapter::fields`], so a new kind of source needs one `impl` and one
//! line in [`all`], and no interface work.

use crate::account;
use crate::config::{Settings, StreamFormat};
use serde::Serialize;

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub key: &'static str,
    pub label: &'static str,
    pub help: &'static str,
    pub placeholder: &'static str,
    pub kind: &'static str,
    /// Shown masked, encrypted at rest and stripped from every log.
    pub secret: bool,
    pub required: bool,
}

pub trait SourceAdapter: Sync {
    fn id(&self) -> &'static str;
    fn label(&self) -> &'static str;
    fn about(&self) -> &'static str;
    fn fields(&self) -> &'static [Field];
    fn playlists(&self, settings: &Settings) -> Vec<String>;
    fn guides(&self, _settings: &Settings) -> Vec<String> {
        Vec::new()
    }
    /// Where the provider says when the plan ends, if the settings hold a login.
    fn account(&self, _settings: &Settings) -> Option<String> {
        None
    }
    /// Links to try for a channel, best first, honouring the preferred format.
    fn streams(&self, url: &str, format: StreamFormat) -> Vec<String> {
        account_streams(url, format)
    }
    /// Links to turn to when one that worked stops answering.
    fn spares(&self, url: &str, format: StreamFormat) -> Vec<String> {
        if format == StreamFormat::Auto { account_streams(url, StreamFormat::Hls).into_iter().filter(|link| link != url).collect() } else { Vec::new() }
    }
    fn validate(&self, settings: &Settings) -> Result<(), String> {
        for field in self.fields() {
            let value = settings.get(field.key).map(|v| v.trim()).unwrap_or("");
            if field.required && value.is_empty() {
                return Err(format!("{} is required.", field.label));
            }
            if field.kind == "url" && !value.is_empty() {
                check_url(value).map_err(|why| format!("{}: {why}", field.label))?;
            }
        }
        Ok(())
    }
}

pub fn check_url(value: &str) -> Result<(), &'static str> {
    let lower = value.to_ascii_lowercase();
    let rest = lower.strip_prefix("http://").or_else(|| lower.strip_prefix("https://"));
    match rest {
        None => Err("the link must start with http:// or https://"),
        Some(r) if r.is_empty() || r.starts_with('/') || r.contains(char::is_whitespace) => {
            Err("the link is not complete")
        }
        Some(_) => Ok(()),
    }
}

/// Account style live links (`/user/pass/123`) usually also exist as HLS.
fn account_streams(url: &str, format: StreamFormat) -> Vec<String> {
    let hls = || account::live(url).map(|(host, user, pass, id)| format!("{host}/live/{user}/{pass}/{id}.m3u8"));
    match (format, hls()) {
        (StreamFormat::Hls, Some(hls)) => vec![hls, url.to_string()],
        _ => vec![url.to_string()],
    }
}

struct M3u;

impl SourceAdapter for M3u {
    fn id(&self) -> &'static str {
        "m3u"
    }
    fn label(&self) -> &'static str {
        "M3U playlist"
    }
    fn about(&self) -> &'static str {
        "Any service that gives you a playlist link"
    }
    fn fields(&self) -> &'static [Field] {
        &[Field {
            key: "url",
            label: "Playlist link",
            help: "Kept encrypted on this device. Treat it like a password.",
            placeholder: "https://example.com/playlist.m3u",
            kind: "url",
            secret: true,
            required: true,
        }]
    }
    fn playlists(&self, settings: &Settings) -> Vec<String> {
        settings.get("url").map(|u| u.trim().to_string()).into_iter().collect()
    }
    fn account(&self, settings: &Settings) -> Option<String> {
        account::of_playlist(settings.get("url")?)
    }
}

struct Xtream;

impl Xtream {
    fn link(settings: &Settings, file: &str, extra: &str) -> Vec<String> {
        let get = |key: &str| settings.get(key).map(|v| v.trim()).unwrap_or("");
        let server = get("server").trim_end_matches('/');
        let (user, pass) = (encode(get("username")), encode(get("password")));
        vec![format!("{server}/{file}?username={user}&password={pass}{extra}")]
    }
}

impl SourceAdapter for Xtream {
    fn id(&self) -> &'static str {
        "xtream"
    }
    fn label(&self) -> &'static str {
        "Xtream login"
    }
    fn about(&self) -> &'static str {
        "Server address, username and password"
    }
    fn fields(&self) -> &'static [Field] {
        &[
            Field {
                key: "server",
                label: "Server address",
                help: "Include the port if your provider gave you one.",
                placeholder: "http://example.com:8080",
                kind: "url",
                secret: false,
                required: true,
            },
            Field { key: "username", label: "Username", help: "", placeholder: "", kind: "text", secret: true, required: true },
            Field { key: "password", label: "Password", help: "", placeholder: "", kind: "password", secret: true, required: true },
        ]
    }
    fn playlists(&self, settings: &Settings) -> Vec<String> {
        Self::link(settings, "get.php", "&type=m3u_plus&output=ts")
    }
    fn guides(&self, settings: &Settings) -> Vec<String> {
        Self::link(settings, "xmltv.php", "")
    }
    fn account(&self, settings: &Settings) -> Option<String> {
        Self::link(settings, "player_api.php", "").pop()
    }
}

fn encode(value: &str) -> String {
    let mut out = String::new();
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn all() -> &'static [&'static dyn SourceAdapter] {
    &[&M3u, &Xtream]
}

pub fn get(id: &str) -> Option<&'static dyn SourceAdapter> {
    all().iter().copied().find(|a| a.id() == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(pairs: &[(&str, &str)]) -> Settings {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn builds_xtream_links() {
        let s = settings(&[("server", "http://h:8080/"), ("username", "a b"), ("password", "p&q")]);
        let x = get("xtream").unwrap();
        x.validate(&s).unwrap();
        assert_eq!(x.playlists(&s), ["http://h:8080/get.php?username=a%20b&password=p%26q&type=m3u_plus&output=ts"]);
        assert_eq!(x.guides(&s), ["http://h:8080/xmltv.php?username=a%20b&password=p%26q"]);
        assert_eq!(x.account(&s).unwrap(), "http://h:8080/player_api.php?username=a%20b&password=p%26q");
    }

    #[test]
    fn rejects_incomplete_settings() {
        let m = get("m3u").unwrap();
        assert!(m.validate(&settings(&[])).unwrap_err().contains("required"));
        assert!(m.validate(&settings(&[("url", "tv.example/list")])).is_err());
        assert!(m.validate(&settings(&[("url", "https://")])).is_err());
        assert!(m.validate(&settings(&[("url", "https://tv.example/list")])).is_ok());
    }

    #[test]
    fn offers_hls_only_when_asked_and_possible() {
        let m = get("m3u").unwrap();
        assert_eq!(m.streams("http://h/u/p/12", StreamFormat::Auto), ["http://h/u/p/12"]);
        assert_eq!(m.streams("http://h/u/p/12.ts", StreamFormat::Hls)[0], "http://h/live/u/p/12.m3u8");
        assert_eq!(m.streams("http://h/x/y.m3u8", StreamFormat::Hls), ["http://h/x/y.m3u8"]);
    }
}
