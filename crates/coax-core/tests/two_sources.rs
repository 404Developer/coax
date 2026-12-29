//! End to end through the public API: two different kinds of source, added at
//! run time, with no code specific to either.

use coax_core::catalog::Catalog;
use coax_core::epg::{EpgParser, Limits};
use coax_core::m3u::PlaylistParser;
use coax_core::{snapshot, Core};
use serde_json::{json, Value};

const NOW: u32 = 1_798_489_860; // 2026-12-28 20:31 UTC

fn load(core: &mut Core, id: &str, playlist: &str, guide: &str) {
    let mut p = PlaylistParser::default();
    p.feed(playlist.as_bytes()).unwrap();
    core.install_catalog(id, Catalog::build(id, p.finish().unwrap()), NOW);
    let mut g = EpgParser::new(core.wanted(id), Limits { from: 0, to: u32::MAX, desc_chars: 300, shift_min: 0 });
    g.feed(guide.as_bytes()).unwrap();
    g.end_document().unwrap();
    core.install_guide(id, g.finish(), NOW);
}

fn setup() -> (Core, String, String) {
    let mut core = Core::default();
    let first = core
        .call("source.save", &json!({ "source": {
            "name": "Harbour", "adapter": "m3u", "maxConnections": 2,
            "settings": { "url": "https://tv.example/iptv/424242/SeCrEtKeY99/list" },
            "epgUrls": ["https://guide.example/epg.xml?token=GuideToken77"],
        }}), NOW)
        .unwrap();
    let second = core
        .call("source.save", &json!({ "source": {
            "name": "Lane", "adapter": "xtream", "maxConnections": 1,
            "settings": { "server": "http://x.example:8080", "username": "viewer", "password": "hunter2hunter2" },
        }}), NOW)
        .unwrap();
    let (a, b) = (first["id"].as_str().unwrap().to_string(), second["id"].as_str().unwrap().to_string());
    load(&mut core, &a, include_str!("fixtures/harbour.m3u"), include_str!("fixtures/harbour.xml"));
    load(&mut core, &b, include_str!("fixtures/lane.m3u"), include_str!("fixtures/lane.xml"));
    (core, a, b)
}

fn titles(list: &Value) -> Vec<&str> {
    list.as_array().unwrap().iter().map(|c| c["title"].as_str().unwrap()).collect()
}

#[test]
fn both_sources_show_up_everywhere() {
    let (mut core, a, b) = setup();
    let all = core.call("channels", &json!({}), NOW).unwrap();
    assert_eq!(all["total"], 7);
    let only = core.call("channels", &json!({ "provider": b }), NOW).unwrap();
    assert_eq!(titles(&only["items"]), ["Cinema Lane", "Retro Reel"]);
    let found = core.call("search", &json!({ "q": "moon" }), NOW).unwrap();
    assert_eq!(found["programmes"][0]["programme"]["title"], "Moonlit Horizon");
    let plan = core.refresh_plan(&b).unwrap();
    assert!(plan.playlists[0].starts_with("http://x.example:8080/get.php?") && plan.guides.len() == 1);
    assert_ne!(a, b);
}

#[test]
fn matches_guide_by_id_then_name_without_crossing_countries() {
    let (mut core, a, _) = setup();
    let list = core.call("channels", &json!({ "provider": a }), NOW).unwrap();
    let now = |title: &str| {
        let item = list["items"].as_array().unwrap().iter().find(|c| c["title"] == title).unwrap().clone();
        item["now"]["title"].as_str().map(str::to_string)
    };
    assert_eq!(now("Meridian One").as_deref(), Some("Wild Highlands"), "exact id");
    assert_eq!(now("Harbour News").as_deref(), Some("Coastal Focus"), "id in another case");
    assert_eq!(now("Northline Sport").as_deref(), Some("Saturday Night Football"), "name only");
    assert_eq!(now("Little Acorns"), None, "same name in another country");
    assert_eq!(now("Event 1: Rovers v United"), None, "no guide data");
}

#[test]
fn guide_window_is_clipped_and_paged() {
    let (mut core, a, _) = setup();
    let half_past = NOW - 60;
    let g = core
        .call("guide", &json!({ "provider": a, "offset": 1, "limit": 1, "from": half_past, "to": half_past + 1800 }), NOW)
        .unwrap();
    assert_eq!((g["total"].as_u64(), g["rows"].as_array().unwrap().len()), (Some(5), 1));
    let titles: Vec<_> = g["rows"][0]["programmes"].as_array().unwrap().iter().map(|p| p["title"].clone()).collect();
    assert_eq!(titles, ["Coastal Focus"]);
    assert!(core.call("guide", &json!({ "from": 5, "to": 5 }), NOW).is_err());
    // The guide can open on a channel: its place in the list, or nothing if it isn't there.
    let all = core.call("guide", &json!({ "limit": 50, "from": half_past, "to": half_past + 1800 }), NOW).unwrap();
    for (at, row) in all["rows"].as_array().unwrap().iter().enumerate() {
        let found = core.call("guide", &json!({ "find": row["id"], "limit": 0, "from": half_past, "to": half_past + 1800 }), NOW).unwrap();
        assert_eq!(found["at"], at);
        assert_eq!(found["rows"].as_array().unwrap().len(), 0);
    }
    assert!(core.call("guide", &json!({ "find": "nobody", "from": half_past, "to": half_past + 1800 }), NOW).unwrap()["at"].is_null());
}

#[test]
fn home_offers_themed_rows_favourites_and_hidden_groups() {
    let (mut core, a, _) = setup();
    let id = core.call("channels", &json!({}), NOW).unwrap()["items"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(core.call("favourite", &json!({ "id": id }), NOW).unwrap(), true);
    core.call("prefs.set", &json!({ "hiddenGroups": [format!("{a}|Kids")] }), NOW).unwrap();
    let home = core.call("home", &json!({ "region": "GB" }), NOW).unwrap();
    let rows: Vec<_> = home["rows"].as_array().unwrap().iter().map(|r| r["title"].as_str().unwrap().to_string()).collect();
    assert!(rows.contains(&"Your channels".to_string()) && rows.contains(&"Sport on now".to_string()), "{rows:?}");
    assert!(!rows.contains(&"Kids".to_string()), "{rows:?}");
    assert_eq!(home["hero"][0]["now"]["title"], "Wild Highlands");
}

#[test]
fn the_sleep_timer_is_off_until_someone_chooses_it() {
    let (mut core, _, _) = setup();
    let after = |core: &mut Core| core.call("state", &json!({}), NOW).unwrap()["prefs"]["sleepAfterMin"].as_u64().unwrap();
    assert_eq!(after(&mut core), 0);
    // Settings saved before there was one, too.
    let old: coax_core::config::Config = serde_json::from_value(json!({ "prefs": { "volume": 0.5 } })).unwrap();
    assert_eq!((old.prefs.sleep_after_min, old.prefs.volume), (0, 0.5));
    core.call("prefs.set", &json!({ "sleepAfterMin": 30 }), NOW).unwrap();
    core.call("prefs.set", &json!({ "volume": 0.4 }), NOW).unwrap();
    assert_eq!(after(&mut core), 30);
}

#[test]
fn private_links_never_leave_through_state_or_logs() {
    let (mut core, a, b) = setup();
    let state = core.call("state", &json!({}), NOW).unwrap().to_string();
    for secret in ["SeCrEtKeY99", "424242", "GuideToken77", "hunter2hunter2"] {
        assert!(!state.contains(secret), "{secret} leaked");
        assert!(!core.redact(&format!("upstream said {secret}")).contains(secret), "{secret} not redacted");
    }
    core.refresh_failed(&a, false, "GET https://tv.example/iptv/424242/SeCrEtKeY99/list -> 403");
    let state = core.call("state", &json!({}), NOW).unwrap();
    let error = state["providers"][0]["status"]["playlistError"].as_str().unwrap();
    assert!(error.contains("tv.example") && !error.contains("SeCrEt"), "{error}");
    let list = core.call("channels", &json!({ "provider": b }), NOW).unwrap().to_string();
    assert!(!list.contains("hunter2") && !list.contains("/viewer/"), "stream links stay in the host");
}

#[test]
fn editing_keeps_hidden_values_unless_replaced() {
    let (mut core, a, _) = setup();
    let mut form = core.call("state", &json!({}), NOW).unwrap()["providers"][0].clone();
    form["name"] = "Renamed".into();
    form["maxConnections"] = 3.into();
    let saved = core.call("source.save", &json!({ "source": form }), NOW).unwrap();
    assert_eq!((saved["playlistChanged"].as_bool(), saved["guideChanged"].as_bool()), (Some(false), Some(false)));
    let real = core.call("source.reveal", &json!({ "id": a }), NOW).unwrap();
    assert_eq!(real["settings"]["url"], "https://tv.example/iptv/424242/SeCrEtKeY99/list");
    assert_eq!(real["epgUrls"][0], "https://guide.example/epg.xml?token=GuideToken77");

    form["settings"]["url"] = "https://tv.example/new".into();
    form["epgUrls"] = json!([]);
    let saved = core.call("source.save", &json!({ "source": form }), NOW).unwrap();
    assert_eq!(saved["playlistChanged"], true);
    assert!(core.refresh_plan(&a).unwrap().guides.is_empty());
}

#[test]
fn removing_a_source_removes_everything_about_it() {
    let (mut core, a, _) = setup();
    let id = core.call("channels", &json!({ "provider": a }), NOW).unwrap()["items"][0]["id"].as_str().unwrap().to_string();
    core.call("favourite", &json!({ "id": id }), NOW).unwrap();
    core.call("recent", &json!({ "id": id }), NOW).unwrap();
    core.call("source.remove", &json!({ "id": a }), NOW).unwrap();
    let saved = core.save_config();
    assert!(!saved.contains(&a) && !saved.contains("SeCrEtKeY99"));
    assert_eq!(core.call("channels", &json!({}), NOW).unwrap()["total"], 2);
    assert!(core.stream(&id).is_err());
}

#[test]
fn config_and_snapshots_round_trip() {
    let (mut core, a, _) = setup();
    assert!(core.take_dirty() && !core.take_dirty());
    let mut again = Core::default();
    again.load_config(&core.save_config()).unwrap();
    again.install_catalog(&a, snapshot::load_catalog(&snapshot::save_catalog(core.catalog(&a).unwrap())).unwrap(), 0);
    again.install_guide(&a, snapshot::load_guide(&snapshot::save_guide(core.guide(&a).unwrap())).unwrap(), 0);
    let ask = json!({ "provider": a });
    assert_eq!(core.call("channels", &ask, NOW), again.call("channels", &ask, NOW));
    assert!(snapshot::load_catalog(&[0, 1, 2]).is_none());
    assert!(again.load_config("{broken").is_err());
}
