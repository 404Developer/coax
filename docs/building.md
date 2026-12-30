# Building and running

All the apps share one core in Rust (`crates/coax-core`) and one interface (`ui`).

## You need

- Node.js 22 or newer
- Rust stable with the WebAssembly target: `rustup target add wasm32-unknown-unknown`
- **Windows app:** Visual Studio Build Tools with the C++ workload. WebView2 is part of Windows 11.
- **Mac app:** a Mac with Apple's command line tools (`xcode-select --install`).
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

## Mac

```
npm run mac:build        # target/release/bundle/dmg/Coax_*_aarch64.dmg
```

It builds for the kind of Mac it runs on. The first run compiles FFmpeg from its official source, under
the LGPL, and checks the download's SHA-256; that takes about a minute.

Set `APPLE_SIGNING_IDENTITY` to a "Developer ID Application" certificate to sign it, and
`APPLE_API_KEY`, `APPLE_API_ISSUER` and `APPLE_API_KEY_PATH` to have Apple notarise it too. Without a
certificate, macOS stops the app until the viewer allows it, and asks again for the keychain and the
local network after every update, because each build counts as a different app.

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
node tools/android.mjs testDebugUnitTest # Android's own stream repair against the core's
npx tsc --noEmit
npm run test:e2e -- windows            # drives the real app: windows, mac, android, webos or web
npm run test:e2e -- android previews   # one scenario
```

End-to-end tests start their own demo provider and use a throwaway data folder. **On Android they
clear the installed app's data first**, so run them on an emulator or a TV without your sources on it.
The pairing scenario runs the Windows app together with a TV app, so build both first. For an emulator it
carries the computer's calls in, as an emulator can't be reached from the network.
On a Mac the tests need a build they can drive, as its web engine has no debugging port:

```
CARGO_TARGET_DIR=target/drive APPLE_SIGNING_IDENTITY=- npx tauri build --features drive --bundles app
npm run test:e2e -- mac
```

Its window stays invisible and silent. Never release that build; `npm run mac:build` refuses to make one.
Pairing also needs the webOS page (`npm run ui:webos`) and Chrome.
`webos5` and `webos6` need `CHROMIUM_68` and `CHROMIUM_79` to point at those browser versions.

## Releasing

Set the version in `package.json`, `Cargo.toml` and `apps/desktop/tauri.conf.json`, run `npm install`
to update the lock file, run
`npm run licenses` if dependencies changed, then build all the apps.

Put these in `release/`, named as below, and run `node tools/release.mjs`. It signs the files that
Windows and Macs install by themselves, and writes `latest.json` and `SHA256SUMS.txt`.

| File | From |
| --- | --- |
| `Coax_<version>_x64-setup.exe` | `target/release/bundle/nsis/` |
| `Coax_<version>_aarch64.dmg` | `target/release/bundle/dmg/` |
| `Coax_<version>_aarch64.app.tar.gz` | `target/release/bundle/macos/Coax.app.tar.gz` |
| `coax-android-tv.apk` | `apps/android/app/build/outputs/apk/release/app-release.apk` |
| `app.coaxtv.player_<version>_all.ipk` | `apps/webos/build/` |

Publish them all in one release tagged `v<version>`, and mark it as the latest. Installed apps look for
`latest.json` there: a latest release without it stops them from finding updates.

The signing key is `~/.coax/updater.key`, outside the repository, or wherever `COAX_UPDATER_KEY` points.
**Keep a copy somewhere safe.** Its public half is built into every app. If the key is lost, people have to
install the next version by hand; if it leaks, someone else could sign an update.
