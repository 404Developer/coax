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
    let answer = Answer::new(&offer.code, &offer.message, &pc.share(&pc.provider_ids()).unwrap(), &[9; RANDOM]).unwrap();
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
    tv.receive(&pc.share(&pc.provider_ids()).unwrap(), NOW).unwrap();
    let again = tv.receive(&pc.share(&pc.provider_ids()).unwrap(), NOW + 60).unwrap();
    assert!(again.as_array().unwrap().iter().all(|s| s["playlistChanged"] == false && s["guideChanged"] == false), "nothing to load again");

    let id = pc.provider_ids()[0].clone();
    let mut moved = m3u("Harbour 2", "https://harbour.example/u/key-new-99/list.m3u");
    moved["id"] = id.clone().into();
    add(&mut pc, moved, NOW + 90);
    let saved = tv.receive(&pc.share(&pc.provider_ids()).unwrap(), NOW + 120).unwrap();
    assert_eq!((saved[0]["playlistChanged"].clone(), saved[1]["playlistChanged"].clone()), (true.into(), false.into()));
    assert_eq!(sources(&mut tv).len(), 2);
    assert!(tv.refresh_plan(&id).unwrap().playlists[0].contains("key-new-99"));
}

#[test]
fn the_tvs_own_sources_stay_and_are_not_doubled() {
    let mut tv = Core::default();
    let typed = add(&mut tv, m3u("Typed by hand", LINK), NOW - 500);
    let own = add(&mut tv, m3u("Only here", "https://other.example/list.m3u"), NOW - 400);
    let saved = tv.receive(&{ let pc = computer(); pc.share(&pc.provider_ids()).unwrap() }, NOW).unwrap();
    assert_eq!(saved[0]["id"], typed.as_str(), "the same playlist is recognised");
    let ids = tv.provider_ids();
    assert!(ids.len() == 3 && ids.contains(&own));
}

#[test]
fn two_sources_with_one_link_both_arrive() {
    let mut pc = computer();
    // The same playlist twice, say with another guide or its own hidden categories.
    let mut second = m3u("Harbour again", LINK);
    second["epgUrls"] = json!(["https://guide.example/epg.xml"]);
    add(&mut pc, second, NOW + 5);
    let mut tv = Core::default();
    tv.receive(&pc.share(&pc.provider_ids()).unwrap(), NOW).unwrap();
    assert_eq!(tv.provider_ids(), pc.provider_ids());
    let names: Vec<String> = sources(&mut tv).iter().map(|s| s["name"].as_str().unwrap().into()).collect();
    assert_eq!(names, ["Harbour", "Lane", "Harbour again"]);

    // One of them was there already, and stays what it is.
    let mut tv = Core::default();
    let typed = add(&mut tv, m3u("Typed by hand", LINK), NOW - 500);
    tv.receive(&pc.share(&pc.provider_ids()).unwrap(), NOW).unwrap();
    assert!(tv.provider_ids().len() == 3 && tv.provider_ids().contains(&typed));
}

#[test]
fn only_the_chosen_sources_go() {
    let mut pc = computer();
    let mut off = m3u("Off", "https://third.example/list.m3u");
    off["enabled"] = false.into();
    let off = add(&mut pc, off, NOW + 9);
    let lane = pc.provider_ids()[1].clone();
    let mut tv = Core::default();
    let saved = tv.receive(&pc.share(&[off.clone(), lane.clone(), "gone".into()]).unwrap(), NOW).unwrap();
    assert_eq!(saved.as_array().unwrap().len(), 2);
    assert_eq!(tv.provider_ids(), [lane, off]);
    // Whoever chooses one that is turned off wants it there.
    assert!(sources(&mut tv).iter().all(|s| s["enabled"] == true));
    assert_eq!(sources(&mut pc)[2]["enabled"], false, "nothing changes here");
    assert!(pc.share(&[]).is_none() && pc.share(&["gone".into()]).is_none());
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

#[test]
fn a_tv_can_send_too() {
    let (mut tv, mut pc) = (computer(), Core::default());
    let lane = tv.provider_ids()[1].clone();
    let random = |seed: u8| format!("{seed:02x}").repeat(RANDOM);
    let shown = pc.call("pair.offer", &json!({ "random": random(1) }), NOW).unwrap();
    let mut give = |code: &str, seed: u8| tv.call("pair.give", &json!({ "code": code, "offer": shown["message"], "sources": [lane], "random": random(seed) }), NOW).unwrap();

    // A wrong code tells the receiver nothing and costs it this offer.
    let wrong = if shown["code"] == "000000" { "000001" } else { "000000" };
    let said = give(wrong, 2);
    assert_eq!(pc.call("pair.accept", &json!({ "message": said["answer"], "sealed": said["sealed"] }), NOW).unwrap(), Value::Null);

    // The same bytes make the same offer again, as a stand-in for a new one.
    let again = pc.call("pair.offer", &json!({ "random": random(1) }), NOW).unwrap();
    let said = give(again["code"].as_str().unwrap(), 3);
    assert!(!said.to_string().contains("pass-789"));
    let taken = pc.call("pair.accept", &json!({ "message": said["answer"], "sealed": said["sealed"] }), NOW).unwrap();
    assert_eq!(tv.call("pair.given", &json!({ "done": taken["reply"] }), NOW).unwrap(), json!(["Lane"]));
    assert_eq!(pc.provider_ids(), [lane]);
    assert!(tv.call("pair.given", &json!({ "done": taken["reply"] }), NOW).is_err(), "one reply for one answer");
    assert!(tv.call("pair.give", &json!({ "code": "1", "offer": "", "sources": [], "random": random(4) }), NOW).is_err());
}
