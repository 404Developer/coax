//! `cargo run --release -p coax-core --example inspect -- playlist.m3u [guide.xml]`
//! Prints counts and timings for real files. Never prints links.

use coax_core::{catalog::Catalog, epg::{EpgParser, Limits}, m3u::PlaylistParser, snapshot, Core};
use serde_json::json;
use std::{fs::File, io::Read, time::{Instant, SystemTime}};

fn stream(path: &str, mut f: impl FnMut(&[u8])) {
    let mut file = File::open(path).expect("open");
    let mut buf = vec![0; 256 * 1024];
    loop {
        match file.read(&mut buf).expect("read") {
            0 => return,
            n => f(&buf[..n]),
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_secs() as u32;
    let mut core = Core::default();
    let id = core.call("source.save", &json!({ "source": { "settings": { "url": "https://x.example/list" } } }), now).unwrap()["id"].as_str().unwrap().to_string();

    let t = Instant::now();
    let mut p = PlaylistParser::default();
    stream(&args[0], |b| p.feed(b).unwrap());
    core.install_catalog(&id, Catalog::build(&id, p.finish().unwrap()), now);
    let c = core.catalog(&id).unwrap();
    println!("playlist  {:?}: {} channels, {} groups, {} on demand", t.elapsed(), c.channels.len(), c.groups.len(), c.on_demand);

    if let Some(path) = args.get(1) {
        let hours: u32 = args.get(2).and_then(|h| h.parse().ok()).unwrap_or(72);
        let t = Instant::now();
        let mut g = EpgParser::new(core.wanted(&id), Limits { from: now - 3 * 3600, to: now + hours * 3600, desc_chars: 400, shift_min: 0 });
        stream(path, |b| g.feed(b).unwrap());
        g.end_document().unwrap();
        let guide = g.finish();
        println!("guide     {:?}: {} channels, {} programmes, {} MB text", t.elapsed(), guide.channels.len(), guide.programmes.len(), guide.strings.bytes() >> 20);
        core.install_guide(&id, guide, now);
        println!("snapshot  {} MB", (snapshot::save_guide(core.guide(&id).unwrap()).len() + snapshot::save_catalog(core.catalog(&id).unwrap()).len()) >> 20);
    }
    for (name, params) in [
        ("state", json!({})), ("categories", json!({})), ("home", json!({ "region": "US" })),
        ("channels", json!({ "offset": 20000 })), ("guide", json!({ "offset": 5000, "limit": 30, "from": now, "to": now + 10800 })),
        ("search", json!({ "q": "news" })),
    ] {
        let t = Instant::now();
        let reply = core.call(name, &params, now).unwrap();
        println!("{name:<10}{:?}, {} KB", t.elapsed(), reply.to_string().len() >> 10);
        if name == "state" {
            println!("          matched {}", reply["providers"][0]["stats"]["linked"]);
        }
        if name == "home" {
            for row in reply["rows"].as_array().unwrap() {
                println!("          {} ({})", row["title"], row["items"].as_array().unwrap().len());
            }
        }
    }
}
