//! A computer's sources arriving on a TV.

use coax_core::pair::{Answer, Offer, RANDOM};
use coax_core::Core;
use serde_json::{json, Value};

const NOW: u32 = 1_800_000_000;
const LINK: &str = "https://harbour.example/u/key-123456/list.m3u";

fn add(core: &mut Core, source: Value, now: u32) -> String {
    core.call("source.save", &json!({ "source": source }), now).unwrap()["id"].as_str().unwrap().to_string()
}

fn m3u(name: &str, url: &str) -> Value {
    json!({ "name": name, "adapter": "m3u", "settings": { "url": url }, "epgUrls": ["https://harbour.example/u/key-123456/epg.xml"], "maxConnections": 2 })
}

fn computer() -> Core {
    let mut core = Core::default();
    add(&mut core, m3u("Harbour", LINK), NOW);
    add(&mut core, json!({ "name": "Lane", "adapter": "xtream", "settings": { "server": "http://lane.example", "username": "lane", "password": "pass-789" } }), NOW);
    core
}

fn sources(core: &mut Core) -> Vec<Value> {
    core.call("state", &Value::Null, NOW).unwrap()["providers"].as_array().unwrap().clone()
}

#[test]
fn a_tv_gets_every_source_ready_to_use() {
    let pc = computer();
    let offer = Offer::new(&[7; RANDOM]);
    let answer = Answer::new(&offer.code, &offer.message, &pc.share(), &[9; RANDOM]).unwrap();
    let (data, _) = offer.open(&answer.message, &answer.sealed).unwrap();

    let mut tv = Core::default();
    let saved = tv.receive(&data, NOW).unwrap();
    assert_eq!(saved.as_array().unwrap().iter().map(|s| s["name"].as_str().unwrap()).collect::<Vec<_>>(), ["Harbour", "Lane"]);
    assert!(saved[0]["playlistChanged"] == true && saved[0]["guideChanged"] == true);
    assert!(tv.take_dirty(), "the TV saves them");
    // Same ids, links and limits, so the TV loads exactly what the computer does.
    assert_eq!(tv.provider_ids(), pc.provider_ids());
    for id in pc.provider_ids() {
        assert_eq!(serde_json::to_value(tv.refresh_plan(&id).unwrap()).unwrap(), serde_json::to_value(pc.refresh_plan(&id).unwrap()).unwrap());
    }
    assert_eq!(sources(&mut tv)[0]["maxConnections"], 2);
    // And hides them just as well.
    assert!(!tv.call("state", &Value::Null, NOW).unwrap().to_string().contains("key-123456"));
}

#[test]
fn pairing_again_updates_instead_of_adding() {
    let mut pc = computer();
    let mut tv = Core::default();
    tv.receive(&pc.share(), NOW).unwrap();
    let again = tv.receive(&pc.share(), NOW + 60).unwrap();
    assert!(again.as_array().unwrap().iter().all(|s| s["playlistChanged"] == false && s["guideChanged"] == false), "nothing to load again");

    let id = pc.provider_ids()[0].clone();
    let mut moved = m3u("Harbour 2", "https://harbour.example/u/key-new-99/list.m3u");
    moved["id"] = id.clone().into();
    add(&mut pc, moved, NOW + 90);
    let saved = tv.receive(&pc.share(), NOW + 120).unwrap();
    assert_eq!((saved[0]["playlistChanged"].clone(), saved[1]["playlistChanged"].clone()), (true.into(), false.into()));
    assert_eq!(sources(&mut tv).len(), 2);
    assert!(tv.refresh_plan(&id).unwrap().playlists[0].contains("key-new-99"));
}

#[test]
fn the_tvs_own_sources_stay_and_are_not_doubled() {
    let mut tv = Core::default();
    let typed = add(&mut tv, m3u("Typed by hand", LINK), NOW - 500);
    let own = add(&mut tv, m3u("Only here", "https://other.example/list.m3u"), NOW - 400);
    let saved = tv.receive(&computer().share(), NOW).unwrap();
    assert_eq!(saved[0]["id"], typed.as_str(), "the same playlist is recognised");
    let ids = tv.provider_ids();
    assert!(ids.len() == 3 && ids.contains(&own));
}

#[test]
fn sources_that_are_turned_off_are_not_shared() {
    let mut pc = Core::default();
    let mut off = m3u("Off", LINK);
    off["enabled"] = false.into();
    add(&mut pc, off, NOW);
    assert_eq!(Core::default().receive(&pc.share(), NOW).unwrap(), json!([]));
}

#[test]
fn odd_sources_do_no_harm() {
    let mut tv = Core::default();
    for junk in ["", "[]", "{}", r#"{"sources":7}"#, r#"{"sources":[]}"#] {
        assert!(tv.receive(junk.as_bytes(), NOW).is_ok_and(|s| s == json!([])) || tv.receive(junk.as_bytes(), NOW).is_err());
    }
    let mut strange = m3u("Strange id", LINK);
    strange["id"] = "../../key|a:b".into();
    let sent = |list: Value| json!({ "sources": list }).to_string().into_bytes();
    // One that can't be used doesn't stop the rest.
    let mixed = sent(json!([m3u("Bad link", "file:///c:/windows"), { "adapter": "unknown" }, 5, strange]));
    let saved = tv.receive(&mixed, NOW).unwrap();
    assert_eq!(saved.as_array().unwrap().len(), 1);
    assert!(saved[0]["id"].as_str().unwrap().bytes().all(|b| b.is_ascii_alphanumeric()));
    assert!(tv.receive(&sent(json!([m3u("Bad link", "file:///c:/windows")])), NOW).is_err());
    assert_eq!(tv.provider_ids().len(), 1);
}
