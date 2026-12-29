<p align="center"><img src="docs/images/wordmark.png" alt="Coax" width="280"></p>

<p align="center">Live TV from your own sources, on Windows, Mac, Android TV and LG webOS TV.</p>

![Home, with a live preview playing behind the programme details](docs/images/home.png)

Coax plays channels from playlists you add yourself. It comes with no channels, no accounts and no
links, and it isn't tied to any provider.

- **Home** with what's on now by theme, your saved channels and where you left off
- **TV guide** in local time, about three days ahead, with details and a preview of the chosen channel
- **Multiview:** up to eight channels side by side. You hear the one with the ring around it
- **Live previews**, with sound, when you hover or focus a channel. Set the delay, mute them or turn them off
- **Connection limits per source**, so previews never use up the streams your plan allows
- **Search** across channels and the next 24 hours of programmes
- **Several sources at once**, each with its own guide links, refresh times and limits
- **Pair a TV** to copy your sources from the computer, with no typing on the remote

![Multiview, with eight channels playing and a ring around the one you hear](docs/images/multiview.jpg)

| Guide | Player |
| --- | --- |
| ![TV guide](docs/images/guide.png) | ![Player](docs/images/player.png) |

The pictures show the bundled demo provider, not a real service.

## Install

Get the files from the [latest release](https://github.com/404Developer/coax/releases/latest).

### Windows 10 or 11

Run `Coax_*_x64-setup.exe`. It installs for your user only and needs no administrator rights. The
installer isn't signed with a paid certificate, so Windows may say it protected your PC: choose
**More info**, then **Run anyway**. Compare the file with `SHA256SUMS.txt` first if you like.

### Mac with Apple silicon (macOS 12 or newer)

Open `Coax_*_aarch64.dmg` and drag Coax to **Applications**. The app isn't notarised by Apple yet, so macOS
stops it the first time: open **System Settings > Privacy & Security** and choose **Open Anyway**. When you
first pair a TV, allow Coax to find devices on your local network.

### Android TV and Google TV (Android 7 or newer)

1. On the TV, open **Settings > System > About** and select **Build** seven times to turn on developer options.
2. In **Developer options**, turn on **USB debugging** (or **Wireless debugging**).
3. From a computer with [Android platform tools](https://developer.android.com/tools/releases/platform-tools):

   ```
   adb connect <TV address>
   adb install coax-android-tv.apk
   ```

A sideloading app such as Downloader works too.

### LG webOS TV (webOS 5 or newer, 2020 models onwards)

LG only allows apps from outside its store in Developer Mode.

1. Create an account at [webostv.developer.lge.com](https://webostv.developer.lge.com), install **Developer Mode** from the TV's store, sign in and turn it on.
2. On a computer: `npm install -g @webos-tools/cli`
3. Add the TV with `ares-setup-device`, then fetch its key with `ares-novacom --device <name> --getkey`.
4. `ares-install --device <name> app.coaxtv.player_*_all.ipk`

Developer Mode runs out after a while and removes such apps. Extend it in the Developer Mode app.

> The webOS app has been tested in the browser engines those TVs use, but not yet on a TV.
> [Testing](docs/testing.md) says exactly what was and wasn't checked.

## Add a source

Choose **M3U playlist** and paste the playlist link and, if you have one, the guide (EPG) link. Or
choose **Xtream login** for a server address, username and password.

Leave **Streams allowed at once** on **Automatic** and Coax asks your provider what your plan allows. If
it doesn't say, Coax keeps to 1, which plays channels but leaves no room for a preview beside them, so
choose the number yourself. Under **More options** you can keep streams free for other
devices, change refresh times, correct guide times and pick a stream format.

**Settings > Sources** shows when your plan ends, if your provider says. That works for Xtream logins and
for most M3U links, because the link or the channels in it usually hold the same login. A plain playlist
file has no end date to show.

Links are as good as passwords. Coax stores them encrypted, shows them masked and leaves them out of
logs and error messages. [How that works](docs/architecture.md#private-links).

### Copy sources to a TV

![The TV showing a six-digit code to type on the computer](docs/images/pair-tv.jpg)

1. Open Coax on the TV. Any screen will do.
2. On the computer, open **Settings > Sources** and choose **Pair a TV**.
3. The TV shows a six-digit code. Type it on the computer.

The TV then loads the channels by itself. Both need to be on the same network, and to run versions of
Coax that have pairing. Later changes aren't sent by themselves: pair again and the TV's copy is
updated. Sources you added on the TV stay. [How links are protected on the way](docs/architecture.md#pairing).

## Updates

Coax looks for a new version once a day and puts a dot on **Settings** when there is one. Open
**Settings > About Coax** and choose **Update now**. Nothing is installed before that, and the daily look
can be turned off there.

![A TV with a new version to install](docs/images/update.jpg)

- **Windows and Mac:** Coax closes, updates and opens again. A Mac then asks to let Coax use its saved
  key: choose **Always Allow**.
- **Android TV:** the first time, the TV asks you to allow Coax to install apps.
- **LG TVs:** on a rooted TV the Homebrew Channel does the update. On others Coax tells you there is a new
  version, and you install it the way you did the first time.

Versions up to 0.3.0 can't do this: install 0.3.1 over them by hand.

## Watch several channels at once

Choose **Multiview** in the top bar or in the player, pick your channels, then **Watch together**.
A channel's details also have **Add to multiview**.

- Arrows or a click move the ring, and the sound goes with it.
- OK, Enter or a double-click enlarges a channel. Back shows them all again.
- Down from the last row reaches the controls. Browsing keeps every channel playing in the corner.
- Picking a channel while you browse swaps out the one with the ring.

Each channel uses one of the streams your source allows. With a limit of 2 you can watch two channels
from it, or more by adding channels from another source. How many fit also depends on the device: eight
on Windows, fewer on most Android TVs, and one on LG TVs, where multiview isn't offered.

## Controls

| | Remote | Keyboard |
| --- | --- | --- |
| Move, select | Arrows, OK | Arrows, Enter |
| Programme details | Hold OK, or Info | Hold Enter, right-click or I |
| Back to where you were | Back | Esc, Backspace, the arrow button or the mouse’s Back button |
| Change channel | CH up and down, or number keys | Page Up and Page Down, or number keys |
| Pause, stop | Play/Pause, Stop | Space |
| Guide, search | Guide, or **TV guide** in the player | G, / |
| Guide: options, search, day before, day after | Red, green, yellow, blue | |
| Volume, mute, full screen | the TV's own | + and -, M, F |

Android TV may keep the Guide button for its own guide. Coax's is always in the top bar.

## More

- [Building and running](docs/building.md)
- [What was tested, and what each platform can play](docs/testing.md)
- [How it works, and adding a new kind of source](docs/architecture.md)
- [Third-party software](THIRD-PARTY.md)

No licence has been chosen for Coax's own code yet, so all rights are reserved for now.
