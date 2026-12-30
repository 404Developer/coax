<p align="center"><img src="docs/images/wordmark.png" alt="Coax" width="280"></p>

<p align="center">Live TV from your own sources, on Windows, Mac, Android TV and LG webOS TV.</p>

![Home, with a live preview playing behind the programme details](docs/images/home.png)

Coax plays channels from playlists you add yourself. It comes with no channels, no accounts and no
links, and it isn't tied to any provider.

- **Home** with what's on now by theme, your saved channels and where you left off
- **TV guide** in local time, about three days ahead, with details and a preview of the chosen channel
- **Multiview:** up to eight channels side by side. You hear the one with the ring around it
- **Picture in picture** on a computer: a small window that stays on top while you do something else
- **Live previews**, with sound, when you hover or focus a channel. Set the delay, mute them or turn them off
- **Connection limits per source**, so previews never use up the streams your plan allows
- **Search** across channels and the next 24 hours of programmes
- **Several sources at once**, each with its own guide links, refresh times and limits
- **Send your sources** from any device to another, TV or computer, with no typing there
- **PIN lock** for whole sources or single categories
- **Last channel:** one press flips between two channels
- **Sleep timer** that stops playing when you've dozed off. It's off until you turn it on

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
first copy sources to or from another device, allow Coax to find devices on your local network.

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

> The webOS app has been tested in the browser engines those TVs use. On a real TV it has only been tried briefly.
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

### Copy sources to another device

![The TV showing a six-digit code to type on the computer](docs/images/pair-tv.jpg)

1. On a TV, open Coax. Any screen will do. On a computer, open **Settings > Sources** and choose
   **Get from a device**. A new Coax has that button on its first screen, too.
2. On the TV or computer that has the sources, open **Settings > Sources** and choose **Send to a device**. With
   more than one source, tick those you want to send. Then pick the other device.
3. The other one shows a six-digit code. Type it where the sources are.

It then loads the channels by itself, and the guides after them. Sources that are turned off aren't ticked to
begin with; one you send anyway is turned on at the other end. Every version can send to every other, TVs
included. On a TV you type the code with the number keys or on the screen.

![Choosing which sources to send](docs/images/send.png)

**From one Windows PC to another,** also choose **Let Windows PCs find this one** on the PC that gets the
sources. Windows asks once whether to allow that, which can need an administrator.

Both devices need to be on the same network. Copying to a computer needs Coax 0.3.1 or newer on both, and
copying from a TV needs 0.3.2 on the TV.
Later changes aren't sent by themselves: send again and the copy is updated. Sources that were added on
the other device stay. [How links are protected on the way](docs/architecture.md#pairing).

## Lock with a PIN

![The PIN prompt over the channel list, where one category has a lock](docs/images/pin.jpg)

- **A whole source:** in **Settings > Sources**, choose **Lock** below it.
- **One category:** in **Settings > Categories**, choose **Lock** beside it.

The first time, Coax asks you to choose a PIN with 4 digits. That one PIN covers everything you lock on
this device. Locked channels stay out of Home, the guide, search, previews, your saved channels and the
channel numbers. In the lists you see a locked category, or the name of a locked source, with a padlock:
choose it and type the PIN.

Locking something that is playing stops it at once.

The PIN opens everything at once. It all closes again when you press the padlock in the top bar, close
Coax or put the TV on something else, or leave Coax alone for 30 minutes with nothing playing. If you
typed the PIN in Settings, it closes when you leave Settings.

- After 5 wrong PINs in a row, each further try has to wait a minute.
- **Forgotten it?** in the prompt removes the PIN, and with it every source that has something locked in
  it. You then add those sources again.
- A lock goes by the category's name. If your provider renames a category, lock it again. Locking the
  whole source avoids that.
- Locks and the PIN stay on the device. After sending your sources to another one, set a PIN there too.

The PIN keeps others in the house out of those channels. It is no protection from someone who can read
the device's files.

## Sleep timer

Off until you choose a time in **Settings > Viewing**: 30 minutes, 1 hour, 90 minutes or 2 hours. It counts
from the last time anyone pressed a button or moved the mouse, so it doesn't cut you off while you're using
Coax. A minute before, Coax asks whether you're still watching, and any button keeps it playing. Volume
buttons that the TV handles itself don't count, because Coax can't see them.

When it stops, your provider's stream is free again and the TV can go to its own screensaver or standby.
Coax doesn't switch the TV off.

## Converted channels

Windows and Macs can't play every format, so Coax converts what yours can't. The player then says
**Converted for this PC** or **Converted for this Mac**.

To see the reason as well, turn on **Explain conversions** in **Settings > Viewing**. It's off to begin with.

## When a channel stutters or breaks off

Coax joins the channel again by itself. A short break goes unseen, because Coax plays what it has in hand
meanwhile. In a longer one the last picture stays up for half a minute, and Coax keeps trying, less and less
often, until the channel is back or you choose another. A channel that never starts is given up after a few tries.

A channel that keeps running dry gets a larger buffer, so it plays up to ten seconds further behind live.
Coax forgets that when the channel behaves again.

Two settings under **Settings > Viewing** are off to begin with:

- **Playback information** shows the picture rate, dropped pictures, buffer and reconnections over the
  channel. It never shows your links, so a photo of it is safe to share.
- **Match the screen to the channel** (Android TV) sets the TV to the channel's own picture rate in full
  screen, for smoother motion. The screen goes black for a moment when it changes.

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

Versions up to 0.3.0 can't do this: install the newest one over them by hand.

## Watch several channels at once

Choose **Multiview** in the top bar or in the player, pick your channels, then **Watch together**.
A channel's details also have **Add to multiview**.

- Arrows or a click move the ring, and the sound goes with it.
- OK, Enter or a double-click enlarges a channel. Back shows them all again.
- Down from the last row reaches the controls. Browsing keeps every channel playing in the corner.
- Picking a channel while you browse swaps out the one with the ring.

Each channel uses one of the streams your source allows. With a limit of 2 you can watch two channels
from it, or more by adding channels from another source. How many fit also depends on the device: eight
on Windows, fewer on most Android TVs, and two on newer LG TVs. Older LG TVs can only show one, so
multiview isn't offered there.

On an LG TV, Coax decodes the second channel itself, because the TV's own player only does one. That
works for ordinary H.264 channels up to 720p60 or 1080p30. Others may stutter or not start beside another channel.

## Picture in picture

On Windows and Mac, press **P** or choose **Picture in picture** in the player or the corner player. Coax
shrinks to a small window in the corner of the screen that stays on top of your other programs.

![The small window, with its controls showing](docs/images/picture-in-picture.png)

- Drag the picture to move it, or an edge to resize it. Coax remembers both until you close it.
- Point at it to change channel, pause, mute, stop or go back to the full window.
- With multiview on, it shows every channel you're watching.
- Stopping it leaves Coax out of the way: minimised on Windows, hidden on a Mac.

The **mini player** is something else: it stays inside Coax while you browse.

## Controls

| | Remote | Keyboard |
| --- | --- | --- |
| Move, select | Arrows, OK | Arrows, Enter |
| Programme details | Hold OK, or Info | Hold Enter, right-click or I |
| Back to where you were | Back | Esc, Backspace, the arrow button or the mouse’s Back button |
| Change channel | CH up and down, or number keys | Page Up and Page Down, or number keys |
| Last channel | 0, or the two arrows in the player. On Android TV also the remote's own Last button, if it has one | 0 |
| Pause, stop | Play/Pause, Stop | Space |
| Guide, search | Guide, or **TV guide** in the player | G, / |
| Guide: options, search, day before, day after | Red, green, yellow, blue | |
| Volume, mute, full screen | the TV's own | + and -, M, F |
| Picture in picture | | P |

Android TV may keep the Guide button for its own guide. Coax's is always in the top bar.

## More

- [Building and running](docs/building.md)
- [What was tested, and what each platform can play](docs/testing.md)
- [How it works, and adding a new kind of source](docs/architecture.md)
- [Third-party software](THIRD-PARTY.md)

No licence has been chosen for Coax's own code yet, so all rights are reserved for now.
