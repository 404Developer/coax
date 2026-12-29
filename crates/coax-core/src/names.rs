//! Channel names in the wild carry region prefixes and quality tags
//! ("US: ESPN FHD [VIP]"). Split them for display and normalise for matching.

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CleanName {
    pub title: String,
    pub region: Option<String>,
    pub quality: Option<String>,
}

const QUALITY: &[(&str, &str)] = &[
    ("8K", "8K"), ("4K", "4K"), ("UHD", "4K"), ("FHD", "FHD"), ("1080P", "FHD"), ("HD", "HD"),
    ("720P", "HD"), ("SD", "SD"), ("HEVC", ""), ("H265", ""), ("H.265", ""), ("H264", ""), ("RAW", ""),
    ("VIP", ""), ("BACKUP", ""),
];

fn quality_of(token: &str) -> Option<&'static str> {
    let t = token.trim_matches(|c: char| "[]()|".contains(c));
    QUALITY.iter().find(|(k, _)| k.eq_ignore_ascii_case(t)).map(|(_, v)| *v)
}

fn is_region(s: &str) -> bool {
    (2..=4).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_uppercase())
}

/// "US: ESPN", "|US| ESPN", "[US] ESPN", "US | ESPN", "US - ESPN"
fn split_region(name: &str) -> (Option<&str>, &str) {
    let s = name.trim();
    for (open, close) in [('|', '|'), ('[', ']'), ('(', ')')] {
        if let Some(rest) = s.strip_prefix(open) {
            if let Some(end) = rest.find(close) {
                let (code, tail) = (rest[..end].trim(), rest[end + 1..].trim());
                if is_region(code) && !tail.is_empty() {
                    return (Some(code), tail);
                }
            }
        }
    }
    if let Some(at) = s.find([':', '|', '-']) {
        let (code, sep, tail) = (s[..at].trim(), s.as_bytes()[at], s[at + 1..].trim());
        // "A-Z" style names must not lose their first word: '-' needs spaces around it.
        let spaced = sep != b'-' || (s[..at].ends_with(' ') && s[at + 1..].starts_with(' '));
        if is_region(code) && spaced && !tail.is_empty() {
            return (Some(code), tail);
        }
    }
    (None, s)
}

pub fn clean(name: &str) -> CleanName {
    let (region, rest) = split_region(name);
    let mut words: Vec<&str> = rest.split_whitespace().collect();
    let mut quality = None;
    while words.len() > 1 {
        let last = words[words.len() - 1];
        if last == "|" || last == "-" {
            words.pop();
        } else if let Some(q) = quality_of(last) {
            if quality.is_none() && !q.is_empty() {
                quality = Some(q.to_string());
            }
            words.pop();
        } else {
            break;
        }
    }
    CleanName { title: words.join(" "), region: region.map(str::to_string), quality }
}

/// Comparison key: region and quality removed, letters and digits only.
pub fn match_key(name: &str) -> String {
    let cleaned = clean(name).title;
    let mut out = String::with_capacity(cleaned.len());
    for c in cleaned.chars() {
        match c {
            '&' => out.push_str("and"),
            '+' => out.push_str("plus"),
            c if c.is_alphanumeric() => out.extend(c.to_lowercase()),
            _ => {}
        }
    }
    out
}

/// Two-letter country hinted by a guide id such as `CNN.HD.us2@es_all` or `sky.uk`.
pub fn region_of_id(id: &str) -> Option<String> {
    let base = id.split('@').next().unwrap_or(id);
    let tail = base.rsplit('.').next()?.trim_end_matches(|c: char| c.is_ascii_digit());
    (tail.len() == 2 && base.contains('.') && tail.bytes().all(|b| b.is_ascii_alphabetic()))
        .then(|| normal_region(tail))
}

pub fn normal_region(code: &str) -> String {
    match code.to_ascii_uppercase().as_str() {
        "GB" => "UK".into(),
        "USA" => "US".into(),
        "CAN" => "CA".into(),
        "GER" => "DE".into(),
        "FRA" => "FR".into(),
        "ESP" => "ES".into(),
        "ITA" => "IT".into(),
        other => other.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_region_and_quality() {
        let c = clean("US: ESPN FHD [VIP]");
        assert_eq!((c.title.as_str(), c.region.as_deref(), c.quality.as_deref()), ("ESPN", Some("US"), Some("FHD")));
        assert_eq!(clean("|UK| Sky News HD").title, "Sky News");
        assert_eq!(clean("DE: ZDF HD | RAW").title, "ZDF");
        assert_eq!(clean("France  LCI HD").title, "France LCI");
    }

    #[test]
    fn keeps_names_that_only_look_tagged() {
        assert_eq!(clean("HD").title, "HD");
        assert_eq!(clean("4K").title, "4K");
        assert_eq!(clean("NBA 01: Pelicans @ Raptors").title, "NBA 01: Pelicans @ Raptors");
        assert_eq!(clean("A-Z Kids").title, "A-Z Kids");
        assert_eq!(clean("US:").title, "US:");
    }

    #[test]
    fn match_keys_ignore_noise() {
        assert_eq!(match_key("US: A&E HD"), match_key("a & e"));
        assert_ne!(match_key("BBC One"), match_key("BBC Two"));
        assert_eq!(match_key("Canal+ FHD"), "canalplus");
    }

    #[test]
    fn reads_region_from_guide_ids() {
        assert_eq!(region_of_id("CNN.HD.us2@es_all").as_deref(), Some("US"));
        assert_eq!(region_of_id("skynews.gb").as_deref(), Some("UK"));
        assert_eq!(region_of_id("DE19000024P@mjh_samsung"), None);
    }
}
