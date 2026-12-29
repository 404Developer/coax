# How it works

```
crates/coax-core    parsing, matching, search, guide, sources, redaction. No I/O.
crates/coax-wasm    the same core for the TV apps
ui                  interface, remote navigation, connection ledger, players
apps/desktop        Windows: Tauri host, encrypted storage, local stream proxy, FFmpeg
apps/android        Android TV: WebView shell with ExoPlayer
apps/webos          LG webOS: packaged page and a small relay service
tools/mock-provider demo provider with real connection limits
```

## Playback

| | Player | If that fails |
| --- | --- | --- |
| Windows | The web engine's Media Source player, fed through a proxy on 127.0.0.1 | FFmpeg converts only what the PC can't decode |
| Android TV | ExoPlayer in native views behind or above the page | A clear message |
| webOS | The TV's own video pipeline, fed by the relay | The Media Source player |

## Connection limits

Every open stream is a lease in `ui/src/playback/ledger.ts`.

- There is one main player and at most one preview.
- The main player comes first. Its room is made before it asks for a stream.
- A preview starts only if it fits the source's limit, minus the streams kept free for other devices.
- Moving on closes the old preview before the next one opens. Channels passed quickly are never opened.
- Selecting a channel that is being previewed keeps its connection.
- A lease ends when the stream has really closed, not when closing was asked for.
- If the source refuses a preview because other devices use the account, previews on it pause for five
  minutes. The main player tries once more, then explains.
- Previews stop when you leave the channel, after three idle minutes, and when a TV app is put aside.

## Private links

- The core masks everything after the host name before text reaches the interface or a log. Settings
  show dots in place of the hidden part, and saving them unchanged keeps the original.
- **Windows:** links, channels and guide are encrypted with AES-256-GCM. The key is protected by
  Windows for your user account. The page never sees stream links, only local addresses with a random token.
- **Android TV and webOS:** links are encrypted with a key the page can't export. That key lives in
  the app's own storage, so protection rests on the TV keeping apps apart. Someone with root access
  to the TV could recover them. Android backups are off.
- The webOS relay listens on 127.0.0.1 only and answers only requests that carry its random key. It
  swaps each link for a random address, so links don't end up in the TV's web cache. HLS channels are
  the exception: the TV loads those directly and may keep their links in the app's own cache.
- Many providers use plain `http`. Coax plays such links, but anyone on the network path can read them.

## Adding a kind of source

A source is one `impl SourceAdapter` in `crates/coax-core/src/adapter.rs`, plus one line in `all()`.
It declares its settings and turns them into playlist and guide links. The settings screen is
generated from those fields, and fields marked `secret` are encrypted and masked without further work.

No code is needed for another provider that offers an M3U link or an Xtream login.
