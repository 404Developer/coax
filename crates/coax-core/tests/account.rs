//! When a plan ends and how many streams it allows, as the provider says.

use coax_core::catalog::Catalog;
use coax_core::m3u::PlaylistParser;
use coax_core::Core;
use serde_json::{json, Value};

const NOW: u32 = 1_800_000_000;
const PLAN: &str = r#"{"user_info":{"username":"lane","password":"pass-789","auth":1,"status":"Active","exp_date":"1802592000","is_trial":"0","max_connections":"4"}}"#;

fn save(core: &mut Core, source: Value) -> String {
    core.call("source.save", &json!({ "source": source }), NOW).unwrap()["id"].as_str().unwrap().to_string()
}

fn lane(auto: bool, streams: u32) -> Value {
    json!({ "name": "Lane", "adapter": "xtream", "autoConnections": auto, "maxConnections": streams,
        "settings": { "server": "http://lane.example", "username": "lane", "password": "pass-789" } })
}

fn source(core: &mut Core) -> Value {
    core.call("state", &Value::Null, NOW).unwrap()["providers"][0].clone()
}

#[test]
fn an_automatic_limit_follows_the_plan() {
    let mut core = Core::default();
    let id = save(&mut core, lane(true, 1));
    assert_eq!(core.refresh_plan(&id).unwrap().account.unwrap(), "http://lane.example/player_api.php?username=lane&password=pass-789");
    core.install_account(&id, Some(PLAN), NOW);
    let now = source(&mut core);
    assert_eq!(now["maxConnections"], 4);
    assert_eq!(now["status"]["account"], json!({ "state": "active", "expires": 1_802_592_000, "trial": false, "streams": 4 }));
    assert_eq!(now["status"]["accountAt"], NOW);
    assert!(!now.to_string().contains("pass-789"), "the answer repeats the password, which goes nowhere");

    // It is there after a restart, and a page that isn't one changes nothing.
    let mut again = Core::default();
    again.load_config(&core.save_config()).unwrap();
    again.install_account(&id, Some("<html>Down for maintenance</html>"), NOW + 60);
    assert_eq!(source(&mut again)["status"]["account"]["streams"], 4);
    // A refusal means what was known no longer holds.
    again.install_account(&id, Some(r#"{"user_info":{"auth":0}}"#), NOW + 120);
    assert_eq!(source(&mut again)["status"]["account"], Value::Null);
    assert_eq!(source(&mut again)["maxConnections"], 4);
}

#[test]
fn a_chosen_limit_stays() {
    let mut core = Core::default();
    let id = save(&mut core, lane(false, 2));
    core.install_account(&id, Some(PLAN), NOW);
    assert_eq!(source(&mut core)["maxConnections"], 2);
    // Choosing Automatic later takes the known number at once.
    let mut form = source(&mut core);
    form["autoConnections"] = true.into();
    save(&mut core, form);
    assert_eq!(source(&mut core)["maxConnections"], 4);

    // Settings saved by 0.3.0 have no such choice, and keep their number.
    let mut old: Value = serde_json::from_str(&core.save_config()).unwrap();
    old["providers"][0].as_object_mut().unwrap().remove("autoConnections");
    old["providers"][0]["maxConnections"] = 3.into();
    let mut updated = Core::default();
    updated.load_config(&old.to_string()).unwrap();
    updated.install_account(&id, Some(PLAN), NOW);
    assert_eq!(source(&mut updated)["maxConnections"], 3);
}

#[test]
fn another_login_is_another_plan() {
    let mut core = Core::default();
    let id = save(&mut core, lane(true, 1));
    core.install_account(&id, Some(PLAN), NOW);
    let mut form = source(&mut core);
    form["settings"]["username"] = "someone-else".into();
    save(&mut core, form);
    let now = source(&mut core);
    assert_eq!((&now["maxConnections"], &now["status"]["account"], &now["status"]["accountAt"]), (&json!(1), &Value::Null, &json!(0)));
}

#[test]
fn a_paired_tv_starts_with_the_computers_number() {
    let mut pc = Core::default();
    let id = save(&mut pc, lane(true, 1));
    pc.install_account(&id, Some(PLAN), NOW);
    let mut tv = Core::default();
    tv.receive(&pc.share(&pc.provider_ids()).unwrap(), NOW).unwrap();
    assert_eq!((&source(&mut tv)["maxConnections"], &source(&mut tv)["autoConnections"]), (&json!(4), &json!(true)));
}

#[test]
fn a_plain_playlist_link_is_asked_through_its_channels() {
    let mut core = Core::default();
    let id = save(&mut core, json!({ "name": "Short", "adapter": "m3u", "autoConnections": true, "settings": { "url": "https://short.example/abc" } }));
    assert_eq!(core.refresh_plan(&id).unwrap().account, None);
    // Nowhere to ask counts as asked, so it isn't tried every minute.
    core.install_account(&id, None, NOW);
    assert_eq!((&source(&mut core)["status"]["accountAt"], &source(&mut core)["maxConnections"]), (&json!(NOW), &json!(1)));

    let mut list = PlaylistParser::default();
    list.feed(b"#EXTM3U\n#EXTINF:-1,One\nhttp://lane.example:8080/lane/pass-789/1\n#EXTINF:-1,Two\nhttp://lane.example:8080/lane/pass-789/2\n").unwrap();
    core.install_catalog(&id, Catalog::build(&id, list.finish().unwrap()), NOW);
    assert_eq!(core.refresh_plan(&id).unwrap().account.unwrap(), "http://lane.example:8080/player_api.php?username=lane&password=pass-789");
}
