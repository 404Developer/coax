//! What a provider says about the account behind a source: when the plan ends
//! and how many streams it allows. Xtream panels answer at `player_api.php`.
//! Playlists have no place for this, but most playlist links and channel links
//! come from such a panel and carry the login it wants.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Account {
    /// The provider's own word in lower case, such as "active", "expired",
    /// "banned" or "disabled". Empty when it gives none.
    pub state: String,
    /// 0 when the provider names no end date.
    pub expires: u32,
    pub trial: bool,
    /// Streams the plan allows at once; 0 when the provider doesn't say.
    pub streams: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Answer {
    Known(Account),
    /// The page works, but not for this login.
    Refused,
}

/// Reads the account page. `None` when it is some other page.
pub fn read(body: &str) -> Option<Answer> {
    let page: Value = serde_json::from_str(body.trim_start_matches('\u{feff}')).ok()?;
    let user = page.get("user_info")?.as_object()?;
    // Panels disagree on whether numbers are text.
    let number = |key: &str| match user.get(key) {
        Some(Value::Number(n)) => n.as_u64(),
        Some(Value::String(s)) => s.trim().parse().ok(),
        Some(Value::Bool(b)) => Some(u64::from(*b)),
        _ => None,
    };
    if number("auth") == Some(0) {
        return Some(Answer::Refused);
    }
    let small = |key: &str| number(key).and_then(|n| u32::try_from(n).ok()).unwrap_or(0);
    let state = user.get("status").and_then(Value::as_str).unwrap_or("").trim().to_lowercase();
    Some(Answer::Known(Account { state, expires: small("exp_date"), trial: number("is_trial") == Some(1), streams: small("max_connections") }))
}

fn page(base: &str, user: &str, pass: &str) -> Option<String> {
    (!user.is_empty() && !pass.is_empty()).then(|| format!("{base}/player_api.php?username={user}&password={pass}"))
}

/// Splits a link into its host part and the rest of the path, without query.
fn split(url: &str) -> Option<(&str, &str, &str)> {
    let url = url.split('#').next()?;
    let (link, query) = url.split_once('?').unwrap_or((url, ""));
    let at = link.find("://")? + 3;
    let slash = at + link[at..].find('/')?;
    Some((&link[..slash], &link[slash + 1..], query))
}

/// A path part used as a query value. It may be percent-encoded already.
fn value(part: &str) -> String {
    part.replace('&', "%26").replace('+', "%2B").replace('=', "%3D")
}

/// The account page for a playlist link, if the link holds a login:
/// `get.php?username=…&password=…` or `/playlist/user/pass/…`.
pub fn of_playlist(url: &str) -> Option<String> {
    let (host, path, query) = split(url.trim())?;
    if let Some(folder) = path.strip_suffix("get.php") {
        let get = |key: &str| query.split('&').filter_map(|p| p.split_once('=')).find(|(k, _)| *k == key).map(|(_, v)| v);
        let base = format!("{host}/{folder}");
        return page(base.trim_end_matches('/'), get("username")?, get("password")?);
    }
    match path.split('/').collect::<Vec<_>>()[..] {
        ["playlist", user, pass, ..] => page(host, &value(user), &value(pass)),
        _ => None,
    }
}

/// Splits a live link such as `/user/pass/123` or `/live/user/pass/123.ts`
/// into host, user, password and channel number.
pub fn live(url: &str) -> Option<(&str, &str, &str, &str)> {
    let (host, path, query) = split(url)?;
    let (user, pass, last) = match path.split('/').collect::<Vec<_>>()[..] {
        ["live", user, pass, last] | [user, pass, last] => (user, pass, last),
        _ => return None,
    };
    let id = last.strip_suffix(".ts").unwrap_or(last);
    (query.is_empty() && !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit())).then_some((host, user, pass, id))
}

/// The account page for the login in a source's channel links. A playlist
/// put together from several accounts has no single answer.
pub fn of_channels<'a>(urls: impl DoubleEndedIterator<Item = &'a str> + Clone) -> Option<String> {
    let login = |url: &'a str| live(url.strip_suffix(".m3u8").unwrap_or(url)).map(|(host, user, pass, _)| (host, user, pass));
    let first = urls.clone().find_map(login)?;
    let last = urls.rev().find_map(login)?;
    (first == last).then(|| page(first.0, &value(first.1), &value(first.2)))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn known(body: &str) -> Account {
        match read(body) {
            Some(Answer::Known(account)) => account,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn reads_the_ways_panels_write_it() {
        let text = known(r#"{"user_info":{"auth":1,"status":"Active","exp_date":"1798761600","is_trial":"0","max_connections":"2"},"server_info":{}}"#);
        assert_eq!(text, Account { state: "active".into(), expires: 1798761600, trial: false, streams: 2 });
        let numbers = known(r#"{"user_info":{"auth":"1","status":"Active","exp_date":1798761600,"is_trial":1,"max_connections":4}}"#);
        assert_eq!(numbers, Account { state: "active".into(), expires: 1798761600, trial: true, streams: 4 });
        // No end date, and nothing usable about streams.
        assert_eq!(known(r#"{"user_info":{"auth":1,"status":"Active","exp_date":null,"max_connections":"many"}}"#).expires, 0);
        assert_eq!(known(r#"{"user_info":{"exp_date":""}}"#), Account::default());
    }

    #[test]
    fn tells_a_refusal_from_another_page() {
        assert_eq!(read(r#"{"user_info":{"auth":0}}"#), Some(Answer::Refused));
        for other in ["", "<html>Not found</html>", "[]", "{}", r#"{"user_info":[]}"#] {
            assert_eq!(read(other), None, "{other}");
        }
    }

    #[test]
    fn finds_the_login_in_playlist_links() {
        let of = |url| of_playlist(url);
        assert_eq!(of("http://h:80/get.php?username=a%20b&password=p%26q&type=m3u_plus&output=ts").unwrap(), "http://h:80/player_api.php?username=a%20b&password=p%26q");
        assert_eq!(of("https://h/panel/get.php?type=m3u&password=p&username=u#x").unwrap(), "https://h/panel/player_api.php?username=u&password=p");
        assert_eq!(of("http://h/playlist/u/p+1/m3u_plus").unwrap(), "http://h/player_api.php?username=u&password=p%2B1");
        for plain in ["http://h/list.m3u", "http://h", "http://h/get.php?username=u", "http://h/get.php?username=&password=", "http://h/harbour/key/playlist.m3u"] {
            assert_eq!(of(plain), None, "{plain}");
        }
    }

    #[test]
    fn finds_the_login_in_channel_links() {
        let page = Some("http://h:8080/player_api.php?username=u&password=p".to_string());
        assert_eq!(of_channels(["http://h:8080/u/p/1", "http://h:8080/live/u/p/2.ts", "http://h:8080/live/u/p/3.m3u8"].into_iter()), page);
        assert_eq!(of_channels(["http://cdn/a.m3u8", "http://h:8080/u/p/1", "http://cdn/b.m3u8"].into_iter()), page);
        assert_eq!(of_channels(["http://h/u/p/1", "http://h/other/p/2"].into_iter()), None);
        assert_eq!(of_channels(["http://cdn/a.m3u8", "http://h/x/y/z", "http://h/a/b/1?token=2"].into_iter()), None);
    }
}
