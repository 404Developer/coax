//! The PIN: whatever it covers must be out of reach everywhere, not only in
//! the lists that show it.

use coax_core::catalog::Catalog;
use coax_core::epg::{EpgParser, Limits};
use coax_core::m3u::PlaylistParser;
use coax_core::Core;
use serde_json::{json, Value};

const NOW: u32 = 1_798_489_860; // 2026-12-28 20:31 UTC
const SALT: &str = "00112233445566778899aabbccddeeff";

fn add(core: &mut Core, source: Value, playlist: &str, guide: &str) -> String {
    let id = core.call("source.save", &json!({ "source": source }), NOW).unwrap()["id"].as_str().unwrap().to_string();
    let mut p = PlaylistParser::default();
    p.feed(playlist.as_bytes()).unwrap();
    core.install_catalog(&id, Catalog::build(&id, p.finish().unwrap()), NOW);
    let mut g = EpgParser::new(core.wanted(&id), Limits { from: 0, to: u32::MAX, desc_chars: 300, shift_min: 0 });
    g.feed(guide.as_bytes()).unwrap();
    g.end_document().unwrap();
    core.install_guide(&id, g.finish(), NOW);
    id
}

fn setup() -> (Core, String, String) {
    let mut core = Core::default();
    let a = add(&mut core, json!({ "name": "Harbour", "adapter": "m3u", "settings": { "url": "https://tv.example/iptv/SeCrEtKeY99/list" } }), include_str!("fixtures/harbour.m3u"), include_str!("fixtures/harbour.xml"));
    let b = add(&mut core, json!({ "name": "Lane", "adapter": "xtream", "settings": { "server": "http://x.example:8080", "username": "viewer", "password": "hunter2hunter2" } }), include_str!("fixtures/lane.m3u"), include_str!("fixtures/lane.xml"));
    (core, a, b)
}

fn ask(core: &mut Core, method: &str, params: Value) -> Value {
    core.call(method, &params, NOW).unwrap()
}

fn lock(core: &mut Core, id: &str) {
    if ask(core, "state", json!({}))["lock"]["pin"] == false {
        ask(core, "lock.pin", json!({ "pin": "2580", "random": SALT }));
    }
    ask(core, "lock.put", json!({ "id": id, "on": true }));
}

/// Every place a channel can turn up, asked for one channel by id and number.
fn traces(core: &mut Core, id: &str, card: &Value) -> Vec<&'static str> {
    let key = Value::from(id);
    let has = |list: &Value| list.as_array().into_iter().flatten().any(|c| c["id"] == key);
    let group = format!("{}|{}", card["provider"].as_str().unwrap(), card["group"].as_str().unwrap());
    let title = card["title"].as_str().unwrap();
    let window = json!({ "from": NOW, "to": NOW + 3600, "limit": 200, "find": id });
    let mut inside = window.clone();
    inside["group"] = group.clone().into();
    let mut found = Vec::new();
    let mut note = |place, there: bool| if there { found.push(place) };
    note("all channels", has(&ask(core, "channels", json!({}))["items"]));
    note("its category", has(&ask(core, "channels", json!({ "group": group }))["items"]));
    note("its source", has(&ask(core, "channels", json!({ "provider": card["provider"] }))["items"]));
    note("saved", has(&ask(core, "channels", json!({ "list": "favourites" }))["items"]));
    note("recent", has(&ask(core, "channels", json!({ "list": "recents" }))["items"]));
    note("cards", has(&ask(core, "cards", json!({ "ids": [id] }))));
    note("number keys", ask(core, "number", json!({ "number": card["number"], "provider": card["provider"] }))["id"] == key);
    let home = ask(core, "home", json!({}));
    note("home", has(&home["hero"]) || home["rows"].as_array().unwrap().iter().any(|r| has(&r["items"])));
    note("guide", has(&ask(core, "guide", window.clone())["rows"]) || !ask(core, "guide", window)["at"].is_null());
    note("guide by category", has(&ask(core, "guide", inside)["rows"]));
    let search = ask(core, "search", json!({ "q": title }));
    note("search", has(&search["channels"]) || search["programmes"].as_array().unwrap().iter().any(|p| p["channel"]["id"] == key));
    note("details", core.call("schedule", &json!({ "id": id }), NOW).is_ok());
    note("playing it", core.stream(id).is_ok());
    found
}

const EVERYWHERE: usize = 13;

fn pick(core: &mut Core, provider: &str) -> (String, Value) {
    let card = ask(core, "channels", json!({ "provider": provider }))["items"][0].clone();
    let id = card["id"].as_str().unwrap().to_string();
    ask(core, "favourite", json!({ "id": id }));
    ask(core, "recent", json!({ "id": id }));
    (id, card)
}

#[test]
fn a_locked_category_is_out_of_reach_everywhere() {
    let (mut core, a, _) = setup();
    let (id, card) = pick(&mut core, &a);
    assert_eq!(traces(&mut core, &id, &card).len(), EVERYWHERE, "the check itself looks everywhere");
    lock(&mut core, &format!("{a}|{}", card["group"].as_str().unwrap()));
    assert_eq!(traces(&mut core, &id, &card).len(), EVERYWHERE, "still open for whoever set the PIN");

    ask(&mut core, "lock.shut", json!({}));
    assert_eq!(traces(&mut core, &id, &card), Vec::<&str>::new());
    assert!(core.stream(&id).err().unwrap().contains("locked"));
    let categories = ask(&mut core, "categories", json!({}));
    let own = categories.as_array().unwrap().iter().find(|c| c["name"] == card["group"] && c["provider"] == a.as_str()).unwrap();
    assert!(own["locked"] == true && own["shut"] == true, "it is listed, so that there is a way in");
    assert!(ask(&mut core, "channels", json!({}))["total"].as_u64().unwrap() > 0, "the rest stays");

    assert_eq!(ask(&mut core, "lock.open", json!({ "pin": "2580" })), json!({ "ok": true, "wait": 0 }));
    assert_eq!(traces(&mut core, &id, &card).len(), EVERYWHERE);
}

#[test]
fn a_locked_source_shows_only_its_name() {
    let (mut core, a, b) = setup();
    let (id, card) = pick(&mut core, &b);
    lock(&mut core, &b);
    ask(&mut core, "lock.shut", json!({}));
    assert_eq!(traces(&mut core, &id, &card), Vec::<&str>::new());
    let categories = ask(&mut core, "categories", json!({}));
    let own: Vec<&Value> = categories.as_array().unwrap().iter().filter(|c| c["provider"] == b.as_str()).collect();
    assert_eq!(own.len(), 1);
    assert!(own[0]["name"] == "Lane" && own[0]["whole"] == true);
    // It can't be changed, read or taken away, and the other one still can.
    let source = ask(&mut core, "state", json!({}))["providers"][1].clone();
    assert!(core.call("source.save", &json!({ "source": source }), NOW).is_err());
    assert!(core.call("source.reveal", &json!({ "id": b }), NOW).is_err());
    assert!(core.call("source.remove", &json!({ "id": b }), NOW).is_err());
    assert!(core.call("lock.put", &json!({ "id": b, "on": false }), NOW).is_err());
    assert!(core.call("source.reveal", &json!({ "id": a }), NOW).is_ok());
}

#[test]
fn nothing_guarded_is_sent_to_another_device_without_the_pin() {
    let (mut core, a, b) = setup();
    let group = ask(&mut core, "categories", json!({}))[0]["name"].as_str().unwrap().to_string();
    lock(&mut core, &format!("{a}|{group}"));
    let names = |core: &Core| {
        let sent: Value = serde_json::from_slice(&core.share(&core.provider_ids()).unwrap()).unwrap();
        sent["sources"].as_array().unwrap().iter().map(|s| s["name"].as_str().unwrap().to_string()).collect::<Vec<_>>()
    };
    assert_eq!(names(&core), ["Harbour", "Lane"]);
    ask(&mut core, "lock.shut", json!({}));
    assert_eq!(names(&core), ["Lane"], "its link would open what is locked");
    assert!(core.call("source.reveal", &json!({ "id": a }), NOW).is_err());
    assert!(core.call("source.remove", &json!({ "id": a }), NOW).is_err(), "adding it again would drop the lock");

    // Receiving a source again keeps the lock it has here.
    let mut other = Core::default();
    other.load_config(&core.save_config()).unwrap();
    ask(&mut other, "lock.open", json!({ "pin": "2580" }));
    lock(core_open(&mut core), &b);
    ask(&mut core, "lock.shut", json!({}));
    core.receive(&other.share(&other.provider_ids()).unwrap(), NOW).unwrap();
    assert!(ask(&mut core, "state", json!({}))["lock"]["on"].as_array().unwrap().contains(&b.clone().into()));
    assert_eq!(ask(&mut core, "channels", json!({ "provider": b }))["total"], 0);
}

fn core_open(core: &mut Core) -> &mut Core {
    ask(core, "lock.open", json!({ "pin": "2580" }));
    core
}

#[test]
fn every_start_is_locked_and_the_pin_itself_is_not_kept() {
    let (mut core, a, _) = setup();
    lock(&mut core, &a);
    let saved = core.save_config();
    assert!(!saved.contains("2580"));
    assert!(!ask(&mut core, "state", json!({})).to_string().contains("hash"));
    let mut again = Core::default();
    again.load_config(&saved).unwrap();
    assert_eq!(ask(&mut again, "state", json!({}))["lock"], json!({ "pin": true, "open": false, "on": [a] }));
}

#[test]
fn guessing_gets_slow() {
    let (mut core, a, _) = setup();
    lock(&mut core, &a);
    ask(&mut core, "lock.shut", json!({}));
    let at = |core: &mut Core, pin: &str, now: u32| core.call("lock.open", &json!({ "pin": pin }), now).unwrap();
    for _ in 0..4 {
        assert_eq!(at(&mut core, "0000", NOW), json!({ "ok": false, "wait": 0 }));
    }
    assert_eq!(at(&mut core, "0000", NOW), json!({ "ok": false, "wait": 60 }));
    // Not even the right one, and a restart doesn't help.
    let mut again = Core::default();
    again.load_config(&core.save_config()).unwrap();
    assert_eq!(at(&mut again, "2580", NOW + 20), json!({ "ok": false, "wait": 40 }));
    assert_eq!(at(&mut again, "1111", NOW + 60), json!({ "ok": false, "wait": 60 }), "each further miss waits again");
    assert_eq!(at(&mut again, "2580", NOW + 120), json!({ "ok": true, "wait": 0 }));
    // A clock set back by years waits a minute, not years.
    for _ in 0..5 {
        at(&mut core, "0000", NOW + 120);
    }
    assert_eq!(at(&mut core, "2580", 1000)["wait"], 60);
    assert_eq!(at(&mut core, "2580", 1060)["ok"], true);
}

#[test]
fn changing_and_removing_the_pin_takes_the_old_one() {
    let (mut core, a, _) = setup();
    assert!(core.call("lock.put", &json!({ "id": a, "on": true }), NOW).is_err(), "a lock needs a PIN");
    for bad in ["123", "12345", "12a4", ""] {
        assert!(core.call("lock.pin", &json!({ "pin": bad, "random": SALT }), NOW).is_err());
    }
    lock(&mut core, &a);
    // Even while everything is open.
    assert_eq!(ask(&mut core, "lock.pin", json!({ "pin": "1111", "random": SALT }))["ok"], false);
    assert_eq!(ask(&mut core, "lock.pin", json!({ "pin": "1111", "old": "2580", "random": SALT }))["ok"], true);
    ask(&mut core, "lock.shut", json!({}));
    assert_eq!(ask(&mut core, "lock.off", json!({ "pin": "2580" }))["ok"], false);
    assert_eq!(ask(&mut core, "lock.off", json!({ "pin": "1111" }))["ok"], true);
    assert_eq!(ask(&mut core, "state", json!({}))["lock"], json!({ "pin": false, "open": false, "on": [] }));
    assert_eq!(ask(&mut core, "channels", json!({}))["total"], 7);
}

#[test]
fn a_forgotten_pin_takes_what_it_guarded_with_it() {
    let (mut core, a, b) = setup();
    let group = ask(&mut core, "categories", json!({}))[0]["name"].as_str().unwrap().to_string();
    lock(&mut core, &format!("{a}|{group}"));
    ask(&mut core, "lock.shut", json!({}));
    assert_eq!(ask(&mut core, "lock.forget", json!({})), json!([a]));
    let state = ask(&mut core, "state", json!({}));
    assert_eq!(state["lock"], json!({ "pin": false, "open": false, "on": [] }));
    assert_eq!(state["providers"].as_array().unwrap().len(), 1);
    assert_eq!(state["providers"][0]["id"], b.as_str());
}
