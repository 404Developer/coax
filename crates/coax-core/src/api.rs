//! One JSON entry point, [`Core::call`], used unchanged by the Tauri commands
//! and the WebAssembly build, so every app answers queries the same way.

use crate::account::{self, Answer};
use crate::adapter::{self, SourceAdapter};
use crate::catalog::{Catalog, Channel};
use crate::config::{Config, Prefs, Provider, Status};
use crate::guide::{Genre, Guide, Programme};
use crate::lock::{Check, Pin};
use crate::matcher::{self, Wanted, NONE};
use crate::pair::{self, Offer, RANDOM};
use crate::{failure, names, redact};
use rustc_hash::{FxHashMap, FxHashSet};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

type Reply = Result<Value, String>;

#[derive(Default)]
struct Source {
    catalog: Catalog,
    guide: Option<Guide>,
    links: Vec<u32>,
}

impl Source {
    fn relink(&mut self) {
        self.links = self.guide.as_ref().map(|g| matcher::link(&self.catalog, g)).unwrap_or_default();
    }

    fn guide_of(&self, at: usize) -> Option<(&Guide, u32)> {
        let link = *self.links.get(at)?;
        (link != NONE).then_some(())?;
        self.guide.as_ref().map(|g| (g, link))
    }

    fn now(&self, at: usize, now: u32) -> Option<(&Guide, &Programme)> {
        let (guide, link) = self.guide_of(at)?;
        guide.now_next(link, now).0.map(|p| (guide, p))
    }
}

#[derive(Default)]
pub struct Core {
    config: Config,
    sources: FxHashMap<String, Source>,
    dirty: bool,
    /// The code on screen while a computer is sending its sources.
    offer: Option<Offer>,
    /// The other side of that: what was sent, until the device replies.
    answer: Option<pair::Answer>,
    /// The PIN was given. Never saved, so every start is locked.
    open: bool,
}

const SHUT: &str = "Type your PIN first.";
const NONSENSE: &str = "The other device’s answer made no sense.";

/// A channel address: source id plus stable channel key, as `source:hexkey`.
type Spot<'a> = (&'a str, &'a Source, usize);

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Filter {
    /// Group id as produced by `categories`.
    group: Option<String>,
    /// `favourites` or `recents`.
    list: Option<String>,
    provider: Option<String>,
    /// Only channels with guide data.
    guided: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamInfo {
    pub provider: String,
    pub channel: String,
    pub name: String,
    pub urls: Vec<String>,
    /// Other forms of the link, for when the usual one has stopped working.
    pub spares: Vec<String>,
    pub user_agent: Option<String>,
    pub referer: Option<String>,
    /// 0 means the source has no limit.
    pub max_connections: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshPlan {
    pub playlists: Vec<String>,
    pub guides: Vec<String>,
    /// Where to ask about the account.
    pub account: Option<String>,
    pub user_agent: String,
    pub shift_min: i32,
}

fn group_id(provider: &str, group: &str) -> String {
    format!("{provider}|{group}")
}

fn channel_id(provider: &str, channel: &Channel) -> String {
    format!("{provider}:{:016x}", channel.key)
}

fn programme_json(guide: &Guide, p: &Programme) -> Value {
    let s = &guide.strings;
    let mut out = json!({ "title": s.get(p.title), "start": p.start, "stop": p.stop });
    let map = out.as_object_mut().unwrap();
    for (key, at) in [("subtitle", p.subtitle), ("desc", p.desc), ("category", p.category), ("icon", p.icon), ("episode", p.episode)] {
        if at != 0 {
            map.insert(key.into(), s.get(at).into());
        }
    }
    if p.is_new {
        map.insert("isNew".into(), true.into());
    }
    if s.get(p.title).is_empty() {
        map.insert("title".into(), "Untitled programme".into());
    }
    out
}

fn arg<'a>(params: &'a Value, key: &str) -> Result<&'a str, String> {
    params.get(key).and_then(Value::as_str).ok_or_else(|| format!("Missing \"{key}\"."))
}

/// The host's random bytes for pairing.
fn drawn(params: &Value) -> Result<[u8; RANDOM], String> {
    pair::unhex(arg(params, "random")?).and_then(|r| r.try_into().ok()).ok_or_else(|| "Pairing needs random numbers.".into())
}

fn number(params: &Value, key: &str, default: u32) -> u32 {
    params.get(key).and_then(Value::as_u64).map_or(default, |n| n.min(u64::from(u32::MAX)) as u32)
}

impl Core {
    // ---- persistence -----------------------------------------------------

    pub fn load_config(&mut self, json: &str) -> Result<(), String> {
        self.config = serde_json::from_str(json).map_err(|_| "Saved settings could not be read.".to_string())?;
        Ok(())
    }

    pub fn save_config(&self) -> String {
        serde_json::to_string(&self.config).unwrap_or_default()
    }

    /// True once after each change that hosts should persist.
    pub fn take_dirty(&mut self) -> bool {
        std::mem::take(&mut self.dirty)
    }

    pub fn provider_ids(&self) -> Vec<String> {
        self.config.providers.iter().map(|p| p.id.clone()).collect()
    }

    pub fn install_catalog(&mut self, provider: &str, catalog: Catalog, at: u32) {
        let source = self.sources.entry(provider.to_string()).or_default();
        source.catalog = catalog;
        source.relink();
        if at > 0 {
            let status = self.status(provider);
            (status.playlist_at, status.playlist_error) = (at, None);
        }
    }

    pub fn install_guide(&mut self, provider: &str, guide: Guide, at: u32) {
        let source = self.sources.entry(provider.to_string()).or_default();
        source.guide = Some(guide);
        source.relink();
        if at > 0 {
            let status = self.status(provider);
            (status.epg_at, status.epg_error) = (at, None);
        }
    }

    pub fn catalog(&self, provider: &str) -> Option<&Catalog> {
        self.sources.get(provider).map(|s| &s.catalog)
    }

    pub fn guide(&self, provider: &str) -> Option<&Guide> {
        self.sources.get(provider)?.guide.as_ref()
    }

    pub fn wanted(&self, provider: &str) -> Wanted {
        self.catalog(provider).map(Wanted::from_catalog).unwrap_or_default()
    }

    /// Records a refresh failure. The previous data stays in use.
    pub fn refresh_failed(&mut self, provider: &str, guide: bool, error: &str) {
        let error = self.redact(error);
        let status = self.status(provider);
        if guide {
            status.epg_error = Some(error);
        } else {
            status.playlist_error = Some(error);
        }
    }

    /// Takes in what the provider answered about the account. `None` when there
    /// was nowhere to ask. Anything but a real answer leaves what was known.
    pub fn install_account(&mut self, id: &str, body: Option<&str>, at: u32) {
        let Some(provider) = self.config.providers.iter_mut().find(|p| p.id == id) else { return };
        let answer = body.and_then(account::read);
        if let Some(Answer::Known(account)) = &answer {
            if provider.auto_connections && account.streams > 0 {
                provider.max_connections = account.streams;
            }
        }
        let status = self.status(id);
        status.account_at = at;
        match answer {
            Some(Answer::Known(account)) => status.account = Some(account),
            Some(Answer::Refused) => status.account = None,
            None => {}
        }
    }

    fn status(&mut self, provider: &str) -> &mut Status {
        self.dirty = true;
        self.config.status.entry(provider.to_string()).or_default()
    }

    // ---- host-side lookups (contain private links) -----------------------

    fn provider(&self, id: &str) -> Result<&Provider, String> {
        self.config.providers.iter().find(|p| p.id == id).ok_or_else(|| "That source no longer exists.".into())
    }

    fn adapter(provider: &Provider) -> Result<&'static dyn SourceAdapter, String> {
        adapter::get(&provider.adapter).ok_or_else(|| "This version of Coax doesn't know that kind of source.".into())
    }

    pub fn refresh_plan(&self, id: &str) -> Result<RefreshPlan, String> {
        let provider = self.provider(id)?;
        let adapter = Self::adapter(provider)?;
        let mut guides = provider.epg_urls.clone();
        guides.extend(adapter.guides(&provider.settings));
        if provider.use_playlist_epg {
            guides.extend(self.catalog(id).map(|c| c.epg_urls.clone()).unwrap_or_default());
        }
        let mut seen = FxHashSet::default();
        guides.retain(|g| !g.is_empty() && seen.insert(g.clone()));
        Ok(RefreshPlan {
            playlists: adapter.playlists(&provider.settings),
            guides,
            account: adapter.account(&provider.settings).or_else(|| {
                let channels = &self.catalog(id)?.channels;
                account::of_channels(channels.iter().map(|c| &*c.url))
            }),
            user_agent: provider.user_agent.clone(),
            shift_min: provider.epg_shift_min,
        })
    }

    pub fn stream(&self, id: &str) -> Result<StreamInfo, String> {
        if self.find(id).is_some_and(|spot| self.shuts(spot)) {
            return Err("This channel is locked. Type your PIN to watch it.".into());
        }
        let (pid, source, at) = self.locate(id).ok_or("This channel is no longer in the playlist.")?;
        let provider = self.provider(pid)?;
        let channel = &source.catalog.channels[at];
        let own_agent = (!provider.user_agent.is_empty()).then(|| provider.user_agent.clone());
        Ok(StreamInfo {
            provider: pid.to_string(),
            channel: id.to_string(),
            name: channel.title.to_string(),
            urls: Self::adapter(provider)?.streams(&channel.url, provider.stream_format),
            spares: Self::adapter(provider)?.spares(&channel.url, provider.stream_format),
            user_agent: channel.user_agent.as_deref().map(str::to_string).or(own_agent),
            referer: channel.referer.as_deref().map(str::to_string),
            max_connections: provider.max_connections,
        })
    }

    /// The chosen sources with their private links, for a device being paired,
    /// or `None` if nothing is left of them. One that is turned off here arrives
    /// turned on, as somebody asked for it. Locks stay here, so whatever has one
    /// needs the PIN to go.
    pub fn share(&self, chosen: &[String]) -> Option<Vec<u8>> {
        let going = self.config.providers.iter().filter(|p| chosen.contains(&p.id) && !(self.shut() && self.guarded(&p.id)));
        let sources: Vec<Provider> = going.map(|p| Provider { enabled: true, ..p.clone() }).collect();
        (!sources.is_empty()).then(|| json!({ "sources": sources }).to_string().into_bytes())
    }

    /// Locks the chosen sources with the code another device shows. Returns the
    /// `answer` and `sealed` to send there.
    pub fn give(&mut self, code: &str, offer: &str, chosen: &[String], random: &[u8; RANDOM]) -> Result<(String, String), String> {
        let sources = self.share(chosen).ok_or("Those sources are locked again. Start over and type your PIN.")?;
        let mut answer = pair::Answer::new(&pair::digits(code), offer, &sources, random).ok_or(NONSENSE)?;
        let said = (std::mem::take(&mut answer.message), std::mem::take(&mut answer.sealed));
        self.answer = Some(answer);
        Ok(said)
    }

    /// Reads the reply to [`Core::give`]: the names of the sources that device
    /// has now. Only one that showed the code can have written it.
    pub fn given(&mut self, done: &str) -> Result<Vec<String>, String> {
        let answer = self.answer.take().ok_or(NONSENSE)?;
        let reply: Value = answer.open(done).and_then(|data| serde_json::from_slice(&data).ok()).ok_or(NONSENSE)?;
        if let Some(error) = reply["error"].as_str() {
            return Err(format!("The other device couldn’t use the sources: {error}"));
        }
        Ok(reply["sources"].as_array().into_iter().flatten().filter_map(|n| n.as_str().map(str::to_string)).collect())
    }

    /// Takes over what [`Core::share`] made on another device. Sources keep
    /// their ids, so pairing again updates them. Anything else here stays.
    pub fn receive(&mut self, data: &[u8], now: u32) -> Reply {
        let shared: Value = serde_json::from_slice(data).map_err(|_| "The sources could not be read.".to_string())?;
        let (mut saved, mut problem) = (Vec::new(), None);
        let arrived: Vec<&Value> = shared["sources"].as_array().into_iter().flatten().take(50).collect();
        // Two of them can have the same link, so none is taken for another one.
        let mut theirs: FxHashSet<String> = arrived.iter().filter_map(|s| s["id"].as_str().map(str::to_string)).collect();
        for source in arrived {
            let mut source = source.clone();
            let id = source["id"].as_str().unwrap_or("");
            // Ids name stored data and are part of channel and category ids.
            let usable = id.len() <= 32 && id.bytes().all(|b| b.is_ascii_alphanumeric());
            let known = self.config.providers.iter().any(|p| usable && p.id == id);
            // The same playlist may have been typed in here before.
            let twin = self.config.providers.iter().find(|p| {
                !theirs.contains(&p.id) && source["adapter"] == p.adapter.as_str() && serde_json::to_value(&p.settings).is_ok_and(|s| s == source["settings"])
            });
            if let (false, Some(twin)) = (known, twin) {
                source["id"] = twin.id.clone().into();
            } else if !usable {
                source["id"] = "".into();
            }
            match self.store_source(&json!({ "source": source }), now) {
                Ok(mut done) => {
                    let stored = self.provider(done["id"].as_str().unwrap_or(""))?;
                    theirs.insert(stored.id.clone());
                    done["name"] = stored.name.clone().into();
                    saved.push(done);
                }
                Err(error) => problem = Some(error),
            }
        }
        match problem {
            Some(error) if saved.is_empty() => Err(error),
            _ => Ok(saved.into()),
        }
    }

    /// Makes a code to show, and the message that goes to the computer.
    fn pair_offer(&mut self, params: &Value) -> Reply {
        let random = drawn(params)?;
        let made = self.offer.insert(Offer::new(&random));
        Ok(json!({ "code": made.code, "message": made.message }))
    }

    /// Takes the sources that came with a code. Null when it was another code.
    fn pair_accept(&mut self, params: &Value, now: u32) -> Reply {
        let offer = self.offer.take().ok_or("No code is on screen.")?;
        let Some((data, reply)) = offer.open(arg(params, "message")?, arg(params, "sealed")?) else { return Ok(Value::Null) };
        Ok(match self.receive(&data, now) {
            Ok(sources) => {
                let names: Vec<&Value> = sources.as_array().into_iter().flatten().map(|s| &s["name"]).collect();
                let reply = reply.seal(json!({ "sources": names }).to_string().as_bytes());
                json!({ "sources": sources, "reply": reply })
            }
            Err(error) => json!({ "sources": [], "reply": reply.seal(json!({ "error": error }).to_string().as_bytes()) }),
        })
    }

    pub fn redact(&self, text: &str) -> String {
        let mut secrets = Vec::new();
        for provider in &self.config.providers {
            let fields = Self::adapter(provider).map(|a| a.fields()).unwrap_or(&[]);
            for field in fields.iter().filter(|f| f.secret) {
                if let Some(value) = provider.settings.get(field.key) {
                    if value.contains("://") {
                        secrets.extend(redact::secrets_in(value));
                    } else {
                        secrets.push(value.clone());
                    }
                }
            }
            secrets.extend(provider.epg_urls.iter().flat_map(|u| redact::secrets_in(u)));
        }
        secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
        redact::text(text, &secrets)
    }

    // ---- queries ---------------------------------------------------------

    pub fn call(&mut self, method: &str, params: &Value, now: u32) -> Reply {
        match method {
            "state" => Ok(self.state()),
            "source.save" => {
                if self.shut() && self.locked(params["source"]["id"].as_str().unwrap_or("")) {
                    return Err(SHUT.into());
                }
                self.store_source(params, now)
            }
            "source.remove" => {
                let id = arg(params, "id")?;
                // Its locked categories would lose their locks with it.
                if self.shut() && self.guarded(id) {
                    return Err(SHUT.into());
                }
                self.remove_source(id)
            }
            "source.reveal" => self.reveal_source(arg(params, "id")?),
            "prefs.set" => self.set_prefs(params),
            "favourite" => self.toggle_favourite(arg(params, "id")?),
            "recent" => self.add_recent(arg(params, "id")?),
            "categories" => Ok(self.categories()),
            "channels" => self.channels(params, now),
            "cards" => Ok(self.cards(params, now)),
            "number" => Ok(self.by_number(params, now)),
            "home" => Ok(self.home(params, now)),
            "guide" => self.guide_window(params),
            "schedule" => self.schedule(params, now),
            "search" => Ok(self.search(params, now)),
            "redact" => Ok(self.redact(arg(params, "text")?).into()),
            "lock.pin" => self.set_pin(params, now),
            "lock.open" => Ok(self.unlock(arg(params, "pin")?, now)),
            "lock.shut" => {
                self.open = false;
                Ok(Value::Null)
            }
            "lock.put" => self.put_lock(params),
            "lock.off" => {
                let answer = self.unlock(arg(params, "pin")?, now);
                if answer["ok"] == true {
                    self.drop_pin();
                }
                Ok(answer)
            }
            "lock.forget" => self.forget_pin(),
            "pair.offer" => self.pair_offer(params),
            "pair.accept" => self.pair_accept(params, now),
            "pair.give" => {
                let chosen: Vec<String> = serde_json::from_value(params["sources"].clone()).map_err(|_| "No sources were chosen.")?;
                let (answer, sealed) = self.give(arg(params, "code")?, arg(params, "offer")?, &chosen, &drawn(params)?)?;
                Ok(json!({ "answer": answer, "sealed": sealed }))
            }
            "pair.given" => Ok(json!(self.given(arg(params, "done")?)?)),
            "failure" => {
                let others = params.get("othersOpen").and_then(Value::as_bool).unwrap_or(false);
                let body = params.get("body").and_then(Value::as_str).unwrap_or("");
                let kind = failure::classify(number(params, "status", 0) as u16, body, others);
                let download = params.get("download").and_then(Value::as_bool).unwrap_or(false);
                let message = failure::upkeep(kind, body).unwrap_or(if download { failure::explain_download(kind) } else { failure::explain(kind) });
                Ok(json!({ "kind": kind, "message": message }))
            }
            _ => Err(format!("Unknown request \"{method}\".")),
        }
    }

    fn state(&self) -> Value {
        let providers: Vec<Value> = self
            .config
            .providers
            .iter()
            .map(|p| {
                let source = self.sources.get(&p.id);
                let linked = source.map_or(0, |s| s.links.iter().filter(|l| **l != NONE).count());
                let mut out = serde_json::to_value(p).unwrap_or_default();
                let map = out.as_object_mut().unwrap();
                map.insert("settings".into(), Value::Object(Self::masked_settings(p)));
                map.insert("epgUrls".into(), p.epg_urls.iter().map(|u| redact::url(u)).collect());
                map.insert(
                    "stats".into(),
                    json!({
                        "channels": source.map_or(0, |s| s.catalog.channels.len()),
                        "groups": source.map_or(0, |s| s.catalog.groups.len()),
                        "onDemand": source.map_or(0, |s| s.catalog.on_demand),
                        "programmes": source.and_then(|s| s.guide.as_ref()).map_or(0, |g| g.programmes.len()),
                        "linked": linked,
                        "hasPlaylistEpg": source.is_some_and(|s| !s.catalog.epg_urls.is_empty()),
                    }),
                );
                map.insert("status".into(), serde_json::to_value(self.config.status.get(&p.id).cloned().unwrap_or_default()).unwrap());
                out
            })
            .collect();
        let adapters: Vec<Value> = adapter::all()
            .iter()
            .map(|a| json!({ "id": a.id(), "label": a.label(), "about": a.about(), "fields": a.fields() }))
            .collect();
        json!({
            "providers": providers,
            "adapters": adapters,
            "prefs": self.config.prefs,
            "favourites": self.config.favourites,
            "recents": self.config.recents,
            "lock": { "pin": self.config.pin.is_some(), "open": self.open, "on": self.config.locks },
        })
    }

    // ---- the PIN ---------------------------------------------------------

    /// Whether locked things are out of reach right now.
    fn shut(&self) -> bool {
        self.config.pin.is_some() && !self.open
    }

    fn locked(&self, id: &str) -> bool {
        self.config.locks.iter().any(|l| l == id)
    }

    /// A source that is locked, or has something locked in it.
    fn guarded(&self, provider: &str) -> bool {
        let group = group_id(provider, "");
        self.config.locks.iter().any(|l| l == provider || l.starts_with(&group))
    }

    fn shuts(&self, (pid, source, at): Spot) -> bool {
        let group = &source.catalog.groups[source.catalog.channels[at].group as usize];
        self.shut() && (self.locked(pid) || self.locked(&group_id(pid, group)))
    }

    /// Too many wrong PINs mean waiting: `wait` has the seconds.
    fn unlock(&mut self, pin: &str, now: u32) -> Value {
        let Some(own) = &mut self.config.pin else { return json!({ "ok": true, "wait": 0 }) };
        let answer = own.check(pin, now);
        self.dirty = true;
        self.open |= answer == Check::Right;
        json!({ "ok": answer == Check::Right, "wait": if let Check::Wait(seconds) = answer { seconds } else { 0 } })
    }

    /// Sets the first PIN, or another one for whoever knows the `old` one.
    fn set_pin(&mut self, params: &Value, now: u32) -> Reply {
        let next = Pin::new(arg(params, "pin")?, arg(params, "random")?)?;
        if self.config.pin.is_some() {
            let answer = self.unlock(params["old"].as_str().unwrap_or(""), now);
            if answer["ok"] != true {
                return Ok(answer);
            }
        }
        self.config.pin = Some(next);
        self.open = true;
        self.dirty = true;
        Ok(json!({ "ok": true, "wait": 0 }))
    }

    fn put_lock(&mut self, params: &Value) -> Reply {
        let id = arg(params, "id")?;
        if self.config.pin.is_none() {
            return Err("Choose a PIN first.".into());
        }
        if self.shut() {
            return Err(SHUT.into());
        }
        self.provider(id.split_once('|').map_or(id, |(provider, _)| provider))?;
        self.config.locks.retain(|l| l != id);
        if params["on"] == true {
            self.config.locks.push(id.to_string());
        }
        self.dirty = true;
        Ok(Value::Null)
    }

    fn drop_pin(&mut self) {
        self.config.pin = None;
        self.config.locks.clear();
        self.open = false;
        self.dirty = true;
    }

    /// The way out for a forgotten PIN: it goes, and so does every source it
    /// guarded, so nobody gets to see what was locked.
    fn forget_pin(&mut self) -> Reply {
        let gone: Vec<String> = self.provider_ids().into_iter().filter(|id| self.guarded(id)).collect();
        for id in &gone {
            self.remove_source(id)?;
        }
        self.drop_pin();
        Ok(gone.into())
    }

    fn masked_settings(provider: &Provider) -> Map<String, Value> {
        let fields = Self::adapter(provider).map(|a| a.fields()).unwrap_or(&[]);
        provider
            .settings
            .iter()
            .map(|(key, value)| {
                let secret = fields.iter().find(|f| f.key == key).is_none_or(|f| f.secret);
                let shown = match (secret, value.contains("://")) {
                    (false, _) => value.clone(),
                    (true, true) => redact::url(value),
                    (true, false) => redact::MASK.to_string(),
                };
                (key.clone(), shown.into())
            })
            .collect()
    }

    /// Saves a source. Secret settings and guide links the form did not touch
    /// come back masked, and a masked value means "keep what is stored".
    fn store_source(&mut self, params: &Value, now: u32) -> Reply {
        let input = params.get("source").ok_or("Missing \"source\".")?;
        let mut next: Provider = serde_json::from_value(input.clone()).map_err(|_| "Those settings are not valid.".to_string())?;
        let old = self.config.providers.iter().find(|p| p.id == next.id && !next.id.is_empty()).cloned();
        if let Some(old) = &old {
            let masked = Self::masked_settings(old);
            for (key, value) in next.settings.iter_mut() {
                if masked.get(key).and_then(Value::as_str) == Some(value.as_str()) {
                    *value = old.settings[key].clone();
                }
            }
            for url in next.epg_urls.iter_mut().filter(|u| u.contains(redact::MASK)) {
                let kept = old.epg_urls.iter().find(|o| redact::url(o) == *url);
                *url = kept.cloned().unwrap_or_default();
            }
            // Two links on one host mask alike; pair them up by position instead.
            if old.epg_urls.len() == next.epg_urls.len() {
                let shown = input.get("epgUrls").and_then(Value::as_array).cloned().unwrap_or_default();
                for (at, url) in next.epg_urls.iter_mut().enumerate() {
                    if shown.get(at).and_then(Value::as_str) == Some(redact::url(&old.epg_urls[at]).as_str()) {
                        *url = old.epg_urls[at].clone();
                    }
                }
            }
        }
        for value in next.settings.values_mut() {
            *value = value.trim().to_string();
        }
        if next.settings.values().any(|v| v.contains(redact::MASK)) {
            return Err("Enter the hidden values again to change this source.".into());
        }
        next.epg_urls = next.epg_urls.iter().map(|u| u.trim().to_string()).filter(|u| !u.is_empty()).collect();
        for url in &next.epg_urls {
            adapter::check_url(url).map_err(|why| format!("Guide link: {why}."))?;
        }
        Self::adapter(&next)?.validate(&next.settings)?;
        next.playlist_refresh_min = next.playlist_refresh_min.clamp(30, 30 * 24 * 60);
        next.epg_refresh_min = next.epg_refresh_min.clamp(30, 30 * 24 * 60);
        next.epg_shift_min = next.epg_shift_min.clamp(-24 * 60, 24 * 60);
        next.name = next.name.trim().to_string();
        if next.name.is_empty() {
            next.name = format!("Source {}", self.config.providers.len() + 1);
        }
        let playlist_changed = old.as_ref().is_none_or(|o| o.settings != next.settings || o.adapter != next.adapter);
        if playlist_changed {
            // Another login is another plan.
            if let Some(status) = self.config.status.get_mut(&next.id) {
                (status.account_at, status.account) = (0, None);
            }
        }
        if next.auto_connections {
            let plan = self.config.status.get(&next.id).and_then(|s| s.account.as_ref()).map_or(0, |a| a.streams);
            if plan > 0 {
                next.max_connections = plan;
            } else if playlist_changed && old.is_some() {
                next.max_connections = 1;
            }
        }
        let guide_changed = playlist_changed
            || old.as_ref().is_none_or(|o| {
                o.epg_urls != next.epg_urls || o.epg_shift_min != next.epg_shift_min || o.use_playlist_epg != next.use_playlist_epg
            });
        if next.id.is_empty() {
            let mut n = now;
            while next.id.is_empty() || self.config.providers.iter().any(|p| p.id == next.id) {
                next.id = format!("s{n:x}");
                n = n.wrapping_add(1);
            }
        }
        let id = next.id.clone();
        match self.config.providers.iter_mut().find(|p| p.id == id) {
            Some(slot) => *slot = next,
            None => self.config.providers.push(next),
        }
        self.dirty = true;
        Ok(json!({ "id": id, "playlistChanged": playlist_changed, "guideChanged": guide_changed }))
    }

    fn remove_source(&mut self, id: &str) -> Reply {
        self.provider(id)?;
        self.config.providers.retain(|p| p.id != id);
        self.config.status.remove(id);
        let (channel, group) = (format!("{id}:"), format!("{id}|"));
        self.config.favourites.retain(|f| !f.starts_with(&channel));
        self.config.recents.retain(|f| !f.starts_with(&channel));
        self.config.prefs.hidden_groups.retain(|g| !g.starts_with(&group));
        self.config.prefs.pinned_groups.retain(|g| !g.starts_with(&group));
        self.config.locks.retain(|l| l != id && !l.starts_with(&group));
        self.sources.remove(id);
        self.dirty = true;
        Ok(Value::Null)
    }

    fn reveal_source(&self, id: &str) -> Reply {
        let p = self.provider(id)?;
        // With its link, somebody could add the same source again without locks.
        if self.shut() && self.guarded(id) {
            return Err(SHUT.into());
        }
        Ok(json!({ "settings": p.settings, "epgUrls": p.epg_urls }))
    }

    fn set_prefs(&mut self, params: &Value) -> Reply {
        let mut merged = serde_json::to_value(&self.config.prefs).unwrap_or_default();
        for (key, value) in params.as_object().into_iter().flatten() {
            merged[key] = value.clone();
        }
        let mut prefs: Prefs = serde_json::from_value(merged).map_err(|_| "That setting is not valid.".to_string())?;
        prefs.preview_delay_ms = prefs.preview_delay_ms.clamp(300, 5000);
        prefs.volume = prefs.volume.clamp(0.0, 1.0);
        prefs.sleep_after_min = prefs.sleep_after_min.min(24 * 60);
        self.config.prefs = prefs;
        self.dirty = true;
        serde_json::to_value(&self.config.prefs).map_err(|e| e.to_string())
    }

    fn toggle_favourite(&mut self, id: &str) -> Reply {
        let before = self.config.favourites.len();
        self.config.favourites.retain(|f| f != id);
        let added = self.config.favourites.len() == before;
        if added {
            self.config.favourites.push(id.to_string());
        }
        self.dirty = true;
        Ok(added.into())
    }

    fn add_recent(&mut self, id: &str) -> Reply {
        self.config.recents.retain(|f| f != id);
        self.config.recents.insert(0, id.to_string());
        self.config.recents.truncate(20);
        self.dirty = true;
        Ok(Value::Null)
    }

    /// A channel the viewer may see.
    fn locate(&self, id: &str) -> Option<Spot<'_>> {
        self.find(id).filter(|spot| !self.shuts(*spot))
    }

    fn find(&self, id: &str) -> Option<Spot<'_>> {
        let (provider, key) = id.rsplit_once(':')?;
        let (provider, source) = self.sources.get_key_value(provider)?;
        let at = source.catalog.find(u64::from_str_radix(key, 16).ok()?)?;
        Some((provider, source, at))
    }

    fn enabled(&self) -> impl Iterator<Item = (&str, &Source)> {
        self.config
            .providers
            .iter()
            .filter(|p| p.enabled)
            .filter_map(|p| self.sources.get(&p.id).map(|s| (p.id.as_str(), s)))
    }

    fn hidden(&self) -> FxHashSet<&str> {
        self.config.prefs.hidden_groups.iter().map(String::as_str).collect()
    }

    /// Which groups of a source are out of reach without the PIN, by group index.
    fn shut_groups(&self, provider: &str, source: &Source) -> Vec<bool> {
        let whole = self.shut() && self.locked(provider);
        let locks: FxHashSet<&str> = if self.shut() { self.config.locks.iter().map(String::as_str).collect() } else { FxHashSet::default() };
        source.catalog.groups.iter().map(|g| whole || locks.contains(group_id(provider, g).as_str())).collect()
    }

    /// Which groups of a source are visible, by group index.
    fn visible_groups(&self, provider: &str, source: &Source) -> Vec<bool> {
        let hidden = self.hidden();
        let shut = self.shut_groups(provider, source);
        source.catalog.groups.iter().zip(shut).map(|(g, shut)| !shut && !hidden.contains(group_id(provider, g).as_str())).collect()
    }

    fn select(&self, filter: &Filter) -> Vec<Spot<'_>> {
        if let Some(list) = &filter.list {
            let ids = if list == "recents" { &self.config.recents } else { &self.config.favourites };
            return ids.iter().filter_map(|id| self.locate(id)).filter(|(p, _, _)| self.provider(p).is_ok_and(|p| p.enabled)).collect();
        }
        let mut out = Vec::new();
        for (pid, source) in self.enabled() {
            if filter.provider.as_deref().is_some_and(|p| p != pid) {
                continue;
            }
            let allowed: Vec<bool> = match &filter.group {
                Some(id) => source.catalog.groups.iter().zip(self.shut_groups(pid, source)).map(|(g, shut)| !shut && group_id(pid, g) == *id).collect(),
                None => self.visible_groups(pid, source),
            };
            for (at, channel) in source.catalog.channels.iter().enumerate() {
                if allowed[channel.group as usize] && (!filter.guided || source.guide_of(at).is_some()) {
                    out.push((pid, source, at));
                }
            }
        }
        out
    }

    fn card(&self, (pid, source, at): Spot, now: u32) -> Value {
        let c = &source.catalog.channels[at];
        let id = channel_id(pid, c);
        let mut out = json!({
            "id": id, "provider": pid, "name": c.name, "title": c.title, "number": c.number,
            "group": source.catalog.groups[c.group as usize],
        });
        let map = out.as_object_mut().unwrap();
        if self.config.favourites.contains(&id) {
            map.insert("favourite".into(), true.into());
        }
        for (key, value) in [("region", &c.region), ("quality", &c.quality)] {
            if let Some(value) = value {
                map.insert(key.into(), value.to_string().into());
            }
        }
        let guide = source.guide_of(at);
        let logo = if c.logo.is_empty() { guide.map_or("", |(g, l)| g.channels[l as usize].icon.as_str()) } else { &c.logo };
        if !logo.is_empty() {
            map.insert("logo".into(), logo.into());
        }
        if let Some((guide, link)) = guide {
            map.insert("guided".into(), true.into());
            let (current, next) = guide.now_next(link, now);
            for (key, p) in [("now", current), ("next", next)] {
                if let Some(p) = p {
                    map.insert(key.into(), programme_json(guide, p));
                }
            }
        }
        out
    }

    fn categories(&self) -> Value {
        let hidden = self.hidden();
        let pinned: FxHashSet<&str> = self.config.prefs.pinned_groups.iter().map(String::as_str).collect();
        let mut out = Vec::new();
        for (pid, source) in self.enabled() {
            // A locked source gives away its name and nothing else.
            if self.shut() && self.locked(pid) {
                let name = self.provider(pid).map_or("", |p| &p.name);
                out.push(json!({
                    "id": pid, "name": name, "provider": pid, "count": 0,
                    "hidden": false, "pinned": false, "locked": true, "shut": true, "whole": true,
                }));
                continue;
            }
            let mut counts = vec![0u32; source.catalog.groups.len()];
            for c in &source.catalog.channels {
                counts[c.group as usize] += 1;
            }
            for (group, count) in source.catalog.groups.iter().zip(counts) {
                let id = group_id(pid, group);
                let locked = self.locked(&id);
                out.push(json!({
                    "name": group, "provider": pid, "count": count,
                    "hidden": hidden.contains(id.as_str()), "pinned": pinned.contains(id.as_str()),
                    "locked": locked, "shut": locked && self.shut(), "id": id,
                }));
            }
        }
        out.into()
    }

    fn channels(&self, params: &Value, now: u32) -> Reply {
        let filter: Filter = serde_json::from_value(params.clone()).unwrap_or_default();
        let (offset, limit) = (number(params, "offset", 0) as usize, number(params, "limit", 60).min(500) as usize);
        let spots = self.select(&filter);
        let items: Vec<Value> = spots.iter().skip(offset).take(limit).map(|s| self.card(*s, now)).collect();
        Ok(json!({ "total": spots.len(), "items": items }))
    }

    fn cards(&self, params: &Value, now: u32) -> Value {
        let ids = params.get("ids").and_then(Value::as_array).cloned().unwrap_or_default();
        ids.iter().filter_map(Value::as_str).filter_map(|id| self.locate(id)).map(|s| self.card(s, now)).collect()
    }

    /// Channel typed on a remote's number keys, preferring the current source.
    fn by_number(&self, params: &Value, now: u32) -> Value {
        let wanted = number(params, "number", 0);
        let current = params.get("provider").and_then(Value::as_str).unwrap_or("");
        let mut hits: Vec<Spot> = self
            .enabled()
            .flat_map(|(pid, s)| (0..s.catalog.channels.len()).map(move |at| (pid, s, at)))
            .filter(|spot| spot.1.catalog.channels[spot.2].number == wanted && !self.shuts(*spot))
            .collect();
        hits.sort_by_key(|(pid, _, _)| *pid != current);
        hits.first().map_or(Value::Null, |spot| self.card(*spot, now))
    }

    fn guide_window(&self, params: &Value) -> Reply {
        let filter: Filter = serde_json::from_value(params.clone()).unwrap_or_default();
        let (offset, limit) = (number(params, "offset", 0) as usize, number(params, "limit", 20).min(200) as usize);
        let (from, to) = (number(params, "from", 0), number(params, "to", 0));
        if to <= from {
            return Err("The guide needs a time range.".into());
        }
        let spots = self.select(&filter);
        let rows: Vec<Value> = spots
            .iter()
            .skip(offset)
            .take(limit)
            .map(|spot| {
                // `now` is irrelevant here: the row carries its own programmes.
                let mut row = self.card(*spot, 0);
                let list: Vec<Value> = match spot.1.guide_of(spot.2) {
                    Some((g, link)) => g.between(link, from, to).iter().map(|p| programme_json(g, p)).collect(),
                    None => Vec::new(),
                };
                let map = row.as_object_mut().unwrap();
                map.remove("now");
                map.remove("next");
                map.insert("programmes".into(), list.into());
                row
            })
            .collect();
        // Where one channel sits in this list, for opening the guide on it.
        let at = params.get("find").and_then(Value::as_str).and_then(|id| self.locate(id)).and_then(|(pid, _, channel)| spots.iter().position(|s| s.0 == pid && s.2 == channel));
        Ok(json!({ "total": spots.len(), "rows": rows, "at": at }))
    }

    fn schedule(&self, params: &Value, now: u32) -> Reply {
        let spot = self.locate(arg(params, "id")?).ok_or("This channel is no longer in the playlist.")?;
        let list: Vec<Value> = match spot.1.guide_of(spot.2) {
            Some((g, link)) => g.between(link, now, u32::MAX).iter().map(|p| programme_json(g, p)).collect(),
            None => Vec::new(),
        };
        Ok(json!({ "channel": self.card(spot, now), "programmes": list }))
    }

    /// Discovery rows. Alternative feeds of one channel share a guide entry, so
    /// each row shows a guide entry once.
    fn home(&self, params: &Value, now: u32) -> Value {
        const ROW: usize = 24;
        let region = params.get("region").and_then(Value::as_str).map(names::normal_region);
        let max_groups = number(params, "groups", 14) as usize;
        let mut rows: Vec<Value> = Vec::new();
        let mut push = |id: String, title: &str, group: Option<String>, spots: &[Spot]| {
            let mut seen = FxHashSet::default();
            let unique = spots.iter().filter(|(p, s, at)| match s.guide_of(*at) {
                Some((_, link)) => seen.insert(format!("{p}/{link}")),
                None => seen.insert(format!("{p}/{}", s.catalog.channels[*at].title)),
            });
            let items: Vec<Value> = unique.take(ROW).map(|s| self.card(*s, now)).collect();
            if !items.is_empty() {
                rows.push(json!({ "id": id, "title": title, "group": group, "items": items }));
            }
        };
        let list = |name: &str| self.select(&Filter { list: Some(name.into()), ..Default::default() });
        push("recents".into(), "Jump back in", None, &list("recents"));
        push("favourites".into(), "Your channels", None, &list("favourites"));

        // One pass over the visible channels fills every themed row. Each keeps
        // the viewer's own region apart, so other countries only fill gaps.
        let mut themed: [[Vec<Spot>; 2]; 3] = Default::default();
        let [sport, films, soon] = &mut themed;
        let mut by_group: Vec<(String, String, Vec<Spot>)> = Vec::new();
        for (pid, source) in self.enabled() {
            let visible = self.visible_groups(pid, source);
            let base = by_group.len();
            by_group.extend(source.catalog.groups.iter().map(|g| (group_id(pid, g), g.clone(), Vec::new())));
            for (at, channel) in source.catalog.channels.iter().enumerate() {
                if !visible[channel.group as usize] {
                    continue;
                }
                let spot = (pid, source, at);
                let slot = &mut by_group[base + channel.group as usize].2;
                if slot.len() < ROW * 8 {
                    slot.push(spot);
                }
                let local = match (&region, &channel.region) {
                    (Some(want), Some(has)) => *want == names::normal_region(has),
                    _ => true,
                };
                let side = usize::from(!local);
                let Some((guide, link)) = source.guide_of(at) else { continue };
                let (current, next) = guide.now_next(link, now);
                match current.map(|p| p.genre) {
                    Some(Genre::Sports) if sport[side].len() < ROW * 4 => sport[side].push(spot),
                    Some(Genre::Movie) if films[side].len() < ROW * 4 => films[side].push(spot),
                    _ => {}
                }
                if soon[side].len() < ROW * 4 && next.is_some_and(|p| p.icon != 0 && p.start > now && p.start - now <= 1800) {
                    soon[side].push(spot);
                }
            }
        }
        let [mut sport, mut films, soon] = themed.map(|[mut near, far]| {
            if near.len() < 6 {
                near.extend(far);
            }
            near
        });
        // Programmes with artwork first; the sort is stable, so playlist order holds.
        let art = |spots: &mut Vec<Spot>| {
            spots.sort_by_key(|(_, s, at)| s.now(*at, now).is_none_or(|(_, p)| p.icon == 0));
        };
        art(&mut sport);
        art(&mut films);
        push("sport".into(), "Sport on now", None, &sport);
        push("films".into(), "Films on now", None, &films);

        let pinned = &self.config.prefs.pinned_groups;
        let mut chosen: Vec<&(String, String, Vec<Spot>)> =
            pinned.iter().filter_map(|id| by_group.iter().find(|(g, _, _)| g == id)).collect();
        if chosen.is_empty() {
            chosen = by_group.iter().filter(|(_, _, spots)| spots.len() >= 3).take(max_groups).collect();
            // Small playlists have small categories: show them all.
            if chosen.len() < 6 {
                chosen = by_group.iter().take(max_groups).collect();
            }
        }
        for (at, (id, name, spots)) in chosen.into_iter().enumerate() {
            // Channels with something on now lead, in playlist order.
            let mut spots = spots.clone();
            spots.sort_by_key(|(_, s, at)| s.now(*at, now).is_none());
            push(format!("group:{id}"), name, Some(id.clone()), &spots);
            if at == 1 {
                push("soon".into(), "Starting soon", None, &soon);
            }
        }

        let hero: Vec<Value> = {
            let mut seen = FxHashSet::default();
            let mut picks = Vec::new();
            for row in &rows {
                for item in row["items"].as_array().into_iter().flatten().take(6) {
                    let rich = item["now"]["icon"].is_string() && item["now"]["desc"].is_string();
                    let title = item["now"]["title"].as_str().unwrap_or("").to_string();
                    if rich && seen.insert(title) {
                        picks.push(item.clone());
                        break;
                    }
                }
            }
            picks.truncate(5);
            if picks.is_empty() {
                picks.extend(rows.iter().filter_map(|r| r["items"].get(0)).take(1).cloned());
            }
            picks
        };
        json!({ "hero": hero, "rows": rows })
    }

    fn search(&self, params: &Value, now: u32) -> Value {
        let query = params.get("q").and_then(Value::as_str).unwrap_or("").to_lowercase();
        let terms: Vec<&str> = query.split_whitespace().collect();
        let limit = number(params, "limit", 40) as usize;
        if terms.is_empty() {
            return json!({ "channels": [], "programmes": [] });
        }
        // Lower is better; None means some term is missing.
        let score = |text: &str| -> Option<u8> {
            let text = text.to_lowercase();
            let mut worst = 0;
            for term in &terms {
                let at = text.find(term)?;
                let boundary = at == 0 || !text[..at].ends_with(char::is_alphanumeric);
                worst = worst.max(if text == *term { 0 } else if at == 0 { 1 } else if boundary { 2 } else { 3 });
            }
            Some(worst)
        };
        let spots = self.select(&Filter::default());
        let mut channels: Vec<(u8, Spot)> = spots
            .iter()
            .filter_map(|s| {
                let c = &s.1.catalog.channels[s.2];
                score(&c.title).or_else(|| score(&c.name)).map(|n| (n, *s))
            })
            .collect();
        channels.sort_by_key(|(n, (_, s, at))| (*n, s.guide_of(*at).is_none()));

        let mut programmes: Vec<(u8, u32, Spot, &Guide, &Programme)> = Vec::new();
        let mut done: FxHashSet<(&str, u32)> = FxHashSet::default();
        let mut memo: FxHashMap<(&str, u32), Option<u8>> = FxHashMap::default();
        for spot in &spots {
            let Some((guide, link)) = spot.1.guide_of(spot.2) else { continue };
            if !done.insert((spot.0, link)) {
                continue;
            }
            for p in guide.between(link, now, now.saturating_add(24 * 3600)) {
                let hit = *memo.entry((spot.0, p.title)).or_insert_with(|| score(guide.strings.get(p.title)));
                if let Some(n) = hit {
                    programmes.push((n, p.start.max(now), *spot, guide, p));
                }
            }
        }
        programmes.sort_by_key(|(n, start, ..)| (*start > now, *n / 2, *start));
        // One result per title and start, however many feeds carry it.
        let mut shown = FxHashSet::default();
        let programmes: Vec<Value> = programmes
            .into_iter()
            .filter(|(_, _, spot, _, p)| shown.insert((spot.0, p.title, p.start)))
            .take(limit)
            .map(|(_, _, spot, guide, p)| json!({ "channel": self.card(spot, now), "programme": programme_json(guide, p) }))
            .collect();
        let channels: Vec<Value> = channels.into_iter().take(limit).map(|(_, s)| self.card(s, now)).collect();
        json!({ "channels": channels, "programmes": programmes })
    }
}
