# Building and running

All three apps share one core in Rust (`crates/coax-core`) and one interface (`ui`).

## You need

- Node.js 22 or newer
- Rust stable with the WebAssembly target: `rustup target add wasm32-unknown-unknown`
- **Windows app:** Visual Studio Build Tools with the C++ workload. WebView2 is part of Windows 11.
- **Android app:** JDK 21 and the Android SDK (platform 36). Set `JAVA_HOME` and `ANDROID_HOME`.
- **Demo provider and end-to-end tests:** `ffmpeg` on the path

Then:

```
npm install
```

## Windows

```
npm run desktop:dev      # run with live reload
npm run desktop:build    # target/release/bundle/nsis/Coax_*_x64-setup.exe
```

The first run downloads a pinned LGPL build of FFmpeg and checks its SHA-256.

## Android TV

```
npm run android:build    # apps/android/app/build/outputs/apk/release/app-release.apk
adb install apps/android/app/build/outputs/apk/release/app-release.apk
```

Release builds are signed with the key described in `~/.coax/signing.properties`, or in the file
named by `COAX_SIGNING`:

```
storeFile=C:/path/to/key.p12
storePassword=...
keyAlias=...
keyPassword=...
```

Without that file the debug key is used. Keep the key safe: Android only accepts updates signed with
the same one.

## LG webOS

```
npm run webos:build      # apps/webos/build/app.coaxtv.player_*_all.ipk
npx ares-install --device <name> apps/webos/build/app.coaxtv.player_*_all.ipk
npx ares-launch --device <name> app.coaxtv.player
```

## Demo provider

`npm run mock` serves invented channels with guide data, artwork, deliberately awkward formats and
real connection limits:

- M3U: `http://127.0.0.1:8787/harbour/demo-key-123456/playlist.m3u`, guide `http://127.0.0.1:8787/epg.xml`, two streams
- Xtream login: server `http://127.0.0.1:8787`, user `lane`, password `lane-pass-789`, one stream

## Tests

```
npm run test:core                      # playlist and guide parsing, matching, secrets
npm test                               # connection limits, playback decisions, remote keys
npx tsc --noEmit
npm run test:e2e -- windows            # drives the real app: windows, android, webos or web
npm run test:e2e -- android previews   # one scenario
```

End-to-end tests start their own demo provider and use a throwaway data folder. **On Android they
clear the installed app's data first**, so run them on an emulator or a TV without your sources on it.
The pairing scenario runs the Windows app together with a TV app, so build both first. For an emulator it
carries the computer's calls in, as an emulator can't be reached from the network.
`webos5` and `webos6` need `CHROMIUM_68` and `CHROMIUM_79` to point at those browser versions.

## Releasing

Set the version in `package.json`, `Cargo.toml` and `apps/desktop/tauri.conf.json`, run `npm install`
to update the lock file, run
`npm run licenses` if dependencies changed, then build all three apps.
