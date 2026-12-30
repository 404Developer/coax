# How it works

```
crates/coax-core    parsing, matching, search, guide, sources, redaction. No I/O.
crates/coax-wasm    the same core for the TV apps
ui                  interface, remote navigation, connection ledger, players
apps/desktop        Windows and Mac: Tauri host, encrypted storage, local stream proxy, FFmpeg
apps/android        Android TV: WebView shell with ExoPlayer
apps/webos          LG webOS: packaged page and a small relay service
tools/mock-provider demo provider with real connection limits
```

## Playback

| | Player | If that fails |
| --- | --- | --- |
| Windows, Mac | The web engine's Media Source player, fed through a proxy on 127.0.0.1 | FFmpeg converts only what the computer can't decode |
| Android TV | ExoPlayer in native views behind or above the page | A clear message |
| webOS | The TV's own video pipeline, fed by the relay | The Media Source player |

## Connection limits

Every open stream is a lease in `ui/src/playback/ledger.ts`.

- There are up to eight channels on screen and at most one preview. Each channel on screen has a slot in
  `ui/src/playback/manager.ts`, and the slot in front is the one that is heard.
- Channels on screen come before previews. Their room is made before they ask for a stream.
- The multiview picker refuses a channel that would pass the source's limit, and says why.
- A preview starts only if it fits the source's limit, minus the streams kept free for other devices.
- Moving on closes the old preview before the next one opens. Channels passed quickly are never opened.
- Selecting a channel that is being previewed keeps its connection.
- A lease ends when the stream has really closed, not when closing was asked for.
- If the source refuses a preview because other devices use the account, previews on it pause for five
  minutes. A channel on screen tries once more, then explains.
- Previews stop when you leave the channel, after three idle minutes, and when a TV app is put aside.

## What the plan allows

`crates/coax-core/src/account.rs` finds a source's account page and reads the end date and the number of
streams from it. Playlists have no field for either, but most come from an Xtream panel, which answers
at `player_api.php`. The login for it comes from, in this order:

1. the Xtream login itself
2. the playlist link: `get.php?username=…&password=…` or `/playlist/user/pass/…`
3. the channel links in the playlist (`/user/pass/123`), if the first and last such link agree

The page is asked at every refresh, beside loading the guide, and at least once a day, at the address the login already goes to.
Only the state, end date, trial mark and number of streams are kept. An error or another kind of page
changes nothing; a refused login clears what was known.

A source on **Automatic** takes its limit from there. A number chosen by hand stays, also for sources
saved before 0.3.1.

## Several channels at once

- One thing is heard at a time. What falls silent is told first, so a TV's audio is free for the next.
  On Android a silent channel also stops decoding its sound and gives up audio focus, because a second
  holder would pause the first.
- Enlarging a channel moves the others out of sight at their own size, so nothing reconnects.
- The web engine opens at most six connections to one address and every stream holds one, so the
  Windows proxy listens on three ports and spreads streams over them.
- Android reports how many videos its hardware decodes at once. Coax also leaves about 40 MB of the
  app's memory for each, and counts software decoders as two at most.

## Back

`ui/src/nav/trail.ts` keeps the places the viewer came through, each one once, so Back never goes in
circles and always ends at Home. The player is one of those places while something is on. A page calls
`recall` as it opens: it says what to keep when the viewer moves on (a category, a scroll position, a
search), and gets it back when Back returns there.

## The Windows title bar

The window has no system frame. `ui/src/platform/titlebar.tsx` draws the bar, and the page starts below
it. Windows still handles resizing, dragging, double-click to maximise and snapping to the edges. The
snap menu that appears over the system's own maximise button isn't available; Win+Z opens it.

On a Mac the system keeps its own three buttons and `titlebar.tsx` leaves room for them. Where they sit is
set in `tauri.macos.conf.json`, which is merged over `tauri.conf.json`. Safari's engine doesn't focus a
button that is clicked, so `ui/src/platform/mac.ts` does, or the arrow keys would lose their place.

## The Windows installer

`apps/desktop/installer/installer.nsi` is Tauri's own template with the pages swapped for the ones in
`coax.nsh`. What gets installed, registered and removed is unchanged, so updates over older versions and
the `/S` and `/P` switches work as before. The note at the top of the template says which Tauri version to
compare it with when updating Tauri. `node tools/installer-art.mjs` redraws its pictures.

Windows' own drawing leaves curves jagged, so `coax.nsh` draws text and buttons at four times their size and
shrinks them. Each is a picture lying over the real control, which still answers the mouse, the keyboard and
screen readers. The font is the app's, loaded for the installer's window only;
`python tools/installer-fonts.py` makes its files.

## Updates

A minute after it starts, and once a day after that, Coax reads `latest.json` from the newest release on
GitHub. A newer version puts a dot on Settings. Nothing is downloaded until the viewer chooses **Update
now** in **Settings > About Coax**, and the daily look can be turned off there. `ui/src/updates.ts` holds
what the apps share.

- **Windows and Mac:** `apps/desktop/src/update.rs`, on Tauri's updater. The file must be signed with the
  project's own key, for the version the list promises, so a changed file or an old version under a new
  name is refused. Windows runs our installer without questions. On a Mac the app is swapped in place.
- **Android TV:** `Updater.kt` accepts only files from this project's releases and hands them to Android,
  which accepts only the signature the installed app has. The first time, the TV asks the viewer to allow
  Coax to install apps.
- **Rooted LG TVs:** the [Homebrew Channel](https://github.com/webosbrew/webos-homebrew-channel) downloads
  the `.ipk`, checks its SHA-256 and installs it. `ui/src/platform/webos.ts` asks it to.
- **Other LG TVs:** an app can't replace itself there, so Coax only says that a new version is out.

GitHub sees the request, as with any download. Nothing about the viewer or their sources is in it.

## Private links

- The core masks everything after the host name before text reaches the interface or a log. Settings
  show dots in place of the hidden part, and saving them unchanged keeps the original.
- **Windows:** links, channels and guide are encrypted with AES-256-GCM. The key is protected by
  Windows for your user account. The page never sees stream links, only local addresses with a random token.
- **Mac:** the same files, with the key in the login keychain. If the keychain doesn't open, Coax doesn't
  start: making a new key would lose the saved sources.
- **Android TV and webOS:** links are encrypted with a key the page can't export. That key lives in
  the app's own storage, so protection rests on the TV keeping apps apart. Someone with root access
  to the TV could recover them. Android backups are off.
- The webOS relay listens on 127.0.0.1 only and answers only requests that carry its random key. It
  swaps each link for a random address, so links don't end up in the TV's web cache. HLS channels are
  the exception: the TV loads those directly and may keep their links in the app's own cache.
- Many providers use plain `http`. Coax plays such links, but anyone on the network path can read them.

## The PIN

`crates/coax-core/src/lock.rs` keeps the PIN and `api.rs` applies it, so every app and every screen gets
the same answer. Locks are ids in `Config::locks`: a source's own id, or `source|category`. They sit beside
the sources, not in them, so saving, sending or receiving a source can't drop one.

- While locked, `locate` finds no locked channel, and the lists, number keys and search skip them. That
  covers streams and previews too: the core gives no address for a locked channel.
- A locked source needs the PIN to be edited, turned off or removed. One with only a locked category needs
  it to show its link, to be removed and to be sent, since adding it again would leave the lock behind.
- Whether the PIN was given is never saved, so every start is locked. `lockUp` in `ui/src/store.ts` closes
  it again and stops what is playing of it.
- Only a salted hash is stored. Four digits can be guessed by anyone who can read the settings, which are
  encrypted like the links above.

## Pairing

A computer copies its sources to a TV or another computer on the same network.

1. The sender broadcasts `coax-pair-1` to UDP port 26290 once a second while its panel is open.
2. A TV with Coax on screen answers with its name and a TCP port. The sender connects to it.
3. The receiver shows a six-digit code, the viewer types it on the sender, and the sources are sent.

Windows blocks programs that wait for a connection unless the viewer allows them, but lets answers to a
broadcast in for a few seconds. So Windows PCs only call out, and between computers it works both ways round:

| Sends | Receives | Who finds whom |
| --- | --- | --- |
| Windows or Mac | TV | The sender calls and the TV answers |
| Windows | Mac | The sender calls and the Mac answers |
| Mac | Windows | The receiver broadcasts `coax-take-1`, the Mac answers, and the receiver connects and waits to be chosen |
| Mac | Mac | Both of the above; whichever is first |
| Windows | Windows | Neither may wait, until the viewer lets the receiver. Windows then asks, and it works like a Mac |

Whoever connects, the conversation is the same. A computer listens only while the viewer has the panel open.

The code is never sent. Both sides turn it into a key with SPAKE2 (`crates/coax-core/src/pair.rs`), and
the sources travel under AES-256-GCM. So:

- Someone who records the network traffic can't read the links, or work out the code afterwards.
- Someone posing as either side gets one guess in a million per code. After five wrong codes the
  receiver refuses for ten minutes.
- Anyone on the network can make the code appear on a TV that has Coax open. Without seeing the screen
  they get no further.

The receiving shells carry lines of text and know nothing else: `Pairing.kt` on Android, `pair.js` in the
webOS service and `receive.rs` on computers. `PairDesk` in `ui/src/pair.ts` holds the receiver's side of
the conversation for all of them. The messages are listed in `apps/desktop/src/pair.rs`, and
`near.rs` beside it does the finding. TVs listen only while Coax is on screen.

Sources keep their ids, so sending them again updates them. Sources that are turned off aren't sent.

## Adding a kind of source

A source is one `impl SourceAdapter` in `crates/coax-core/src/adapter.rs`, plus one line in `all()`.
It declares its settings and turns them into playlist and guide links. The settings screen is
generated from those fields, and fields marked `secret` are encrypted and masked without further work.

No code is needed for another provider that offers an M3U link or an Xtream login.
