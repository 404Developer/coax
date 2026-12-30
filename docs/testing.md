# What was tested

Version 0.3.2, 30 December 2026, on one Windows 11 PC, and the Mac app on one
M3 Pro with macOS 27.2. The updates were tested while 0.3.1 was still numbered 0.4.0. **No physical TV has been tested properly yet.**
A build from between 0.3.1 and 0.3.2 has played on one LG C5, with sound and two channels at once.

| | Tested on | Not tested |
| --- | --- | --- |
| Windows | The app, and the new installer: install, update, reinstall, an older version over a newer one, removal with and without the saved data, and its silent modes, Windows 11. After 0.3.1 its new look went through the same, and a failed install and removal, the keyboard, and its layout at 150% and 200% | Windows 10, other graphics cards, the installer on a screen that really is scaled above 100%, a screen reader |
| Mac | The app, driven end to end with an invisible, muted window, macOS 27 on Apple silicon | Sound by ear, full screen, older versions of macOS, Intel Macs, installing from the disk image |
| Android TV | Android 14 TV emulator with remote key events, software video decoding. The signed release was also installed as an update to 0.2.0 and started. (0.2.0 was tested on Android 16.) | Real TVs and boxes, their hardware decoders, Dolby passthrough |
| LG webOS | The packaged files in Chromium 68 (webOS 5), Chromium 79 (webOS 6) and current Edge | LG's simulator, TVs that aren't rooted, installing the `.ipk` in Developer Mode. On the C5: sending, reconnecting and the held picture |

The two old Chromium builds have no H.264 or AAC, so they check the interface, storage, sources,
search and guide. Edge stands in for playback, with the relay service running in Node.

## Automated tests

- **Core, 87 tests:** M3U and XMLTV parsing (damaged and cut-off files, gzip, encodings, time zones,
  summer time), guide matching, two sources side by side, masking of private links, saved data,
  pairing with right, wrong and tampered codes, sending only the chosen sources, from a TV too, two sources with one link, finding the login in playlist and channel links,
  reading a provider's account page, and the PIN: a locked channel is looked for in all 13 places one can
  turn up, and guessing, changing, removing and forgetting the PIN are tried. Damaged streams: lost bytes,
  clocks that jump or drift apart, lips that still match afterwards, a second connection carried on from the first, and
  healthy or merely unusual streams left alone. Whether H.264 is interlaced, and which half comes first.
- **Playback, remote, Back, pairing, plan dates, the sleep timer and version numbers, 104 tests:** connection limits, previews and their sound, reconnecting, fallback
  players, several channels at once, sharing the screen, the last picture kept while a channel is away, trying on without end but not a source that refuses, how
  much to keep in hand, random-use tests that check the limit is never
  passed and never more than one channel is heard, key mapping, press against hold,
  remotes whose held keys look like new presses, when a slow start counts as a format problem, gathering
  a reserve after running dry, taking a transport stream apart for the
  second channel on an LG TV, the LG relay bringing sound back beside the picture, and a TV that sends: odd answers,
  wrong codes, refusals, silence, hanging up, and two TVs that find each other over real sockets.
- **Windows host, 9 tests:** nothing private on disk in plain text, damaged files rejected, conversion
  rules and the reasons given for them, FFmpeg's complaints logged once each, streams spread over the proxy's ports,
  finding devices and knowing them from anything else that answers.
- **Android, 8 tests:** its stream repair gives byte for byte what the core's gives, survives noise, the
  right screen mode is picked for a channel's rate, and two TVs find each other and talk over real sockets. GitHub's checks don't run these yet.

## The apps, driven end to end

Each scenario starts the app fresh against the demo provider, which counts connections and refuses
extra ones as real services do.

| Scenario | Windows | Android TV | webOS files in Edge | Chromium 68 and 79 |
| --- | --- | --- | --- | --- |
| First run, add a source, Home, guide, play from the guide | Pass | Pass | Pass | Pass, without video |
| Previews follow focus, one at a time, never past the limit; selecting one keeps its connection | Pass | Pass | Pass | Needs video |
| Hover previews, the corner player's buttons, and previews turned off | Pass | No mouse | Pass | Needs video |
| Several channels at once: the limit, one sound that follows the ring, enlarging without reconnecting, the corner, removing one | Pass, 8 channels | Pass, 2 channels. Also 4, with a test-only switch, as the emulator reports room for 2 | Pass, 2 channels, the second decoded by Coax with its sound | Not offered |
| The player's **TV guide** button opens the guide on the channel being watched | Pass | Pass | Pass | Pass |
| Back retraces every page to the same card, list position, programme and search | Pass | Pass | Pass | Pass |
| Long titles stay clear of the top bar | Pass | Pass | Pass | Pass |
| Title bar: buttons, maximise and restore, full screen. Resizing edges, double-click and minimise were checked separately. | Pass | No window | No window | No window |
| Picture in picture: on top according to the system, in the corner of the screen, mute, pause, changing channel, back to the player or the corner in the window as it was, and stopping. Nothing reconnects on the way in or out. The sleep timer's question shows there too | Pass. Also from a maximised and a full-screen window, 12 times in a row, and holding 16:9 while resized, all checked separately | Not offered, not run there | Not offered | Not run |
| Formats (below) | Pass | Pass | Pass | Needs video |
| A source whose sound and picture clocks are 40 seconds apart and drifting, and that loses bytes every 4 seconds: it starts within seconds and keeps playing with its sound, unconverted, on one connection | Pass | Pass, 16 of 430 pictures dropped | Pass. Without the repair it never starts | Not tried |
| **Explain conversions:** off to begin with, and the reason in the player once it is on | Pass | Not offered | Not offered | Not offered |
| A source that breaks off: joined again within about a second by the same player; one that goes quiet left after 12 to 14 seconds; the last picture held while it is away for longer; the other form of the link when the usual one stays dead. Never two connections. **Playback information** is off to begin with, counts this and shows no link | Pass | Pass. The held picture was checked on a screenshot | Pass | Not tried |
| An interlaced channel is smoothed: the comb falls from 6.2 to 1.0, with about 50 different pictures a second from 25 sent, and nothing in the corner player | Pass | Left to its player | Left to the TV | Not tried |
| Missing channel, a source that is down for maintenance, and a stream that drops and reconnects | Pass | Pass | Pass | Needs video |
| Other devices using the account's streams | Pass | Pass | Pass | Needs video |
| A second provider added in Settings, restart, edit, remove; no private links in the app's files | Pass | Pass | Pass | Pass |
| What a provider says about the plan: end date, a limit that follows the plan or stays as chosen, a plan that has ended. From an Xtream login and from the channel links of a playlist | Pass | Pass | Pass | Pass |
| Search, details, saving, channel keys, number keys | Pass | Pass | Pass | Pass |
| Last channel, by the button in the player, by 0 and by a remote's own Last button, also after a restart. The sleep timer: off by default, the question a minute before, a key that only answers it, and stopping, which gives the stream back. The page's clock was moved forward for this | Pass | Pass | Pass | Pass, without video |
| Coming back to the same channel after watching, saving or a data update, including far down a long list | Pass | Pass | Pass | Pass |
| A mistyped guide link is explained, also when storage is slow, and correcting it works | Pass | Pass | Pass | Pass |
| Filling in a form with only the remote | Edited directly | Pass, with the on-screen keyboard open | Pass | Pass |
| Pairing: choosing the sources, two at once to a TV that has none and then only one of them, found without typing an address, a wrong code, declining on the TV, pairing again, cancelling on the computer; links stay masked on the TV | Pass, with the webOS files | Pass, with the Windows app | Pass, with the Windows app | Pass, with the Windows app |
| Sending from a TV, with the remote alone: choosing the sources, wrong and right codes with number keys and with the keys on the screen, back to receiving afterwards, declining on the computer, only one of two sources, and leaving Coax in the middle | Pass, with the webOS files | Pass, with the Windows app calling. The emulator can't call out | Pass, with the Windows app calling and being called | |
| Sending to another computer, with a source that is turned off among them, both ways round: from a Mac to a Windows PC and back, a wrong code, declining, and two Windows PCs before and after it is allowed. Two copies of the app on one computer play the parts | Pass | A TV | A TV | A TV |
| A source turned off and on again with the remote: its channels go and come back, it stays off after a restart, and pages say why they are empty when every source is off | Pass | Pass | Pass | Pass |
| Locking, turning off or removing a source stops what is playing of it at once, in the corner and in multiview, and leaves other sources' channels playing | Pass | Pass | Pass | Pass, without video |
| The PIN: choosing one by number keys and by arrows, a locked category and a locked source, wrong PINs, locking again while a locked channel plays, number keys, restarting, half an hour unused, and a forgotten PIN | Pass | Pass, also after leaving the app | Pass, also after leaving the app | Pass, without video |
| 100,016 channels | Pass, loads in 0.4 s | Pass, 3 to 7 s | Pass, 0.7 s | Pass |
| Leaving the app gives its stream back; returning resumes | Not a TV | Pass | Pass, simulated | Needs video |

The Mac app passes the same scenarios, with 8 channels at once and 100,016 channels loaded in 0.4 s.
Three differ there: the title bar is only checked for its layout and the place of the system's buttons,
the mouse's Back button is a page event, and sound means that an unmuted track was accepted, since
Safari's engine doesn't count decoded sound. Dolby Digital and HEVC play without converting. Apple's decoder
gives up on a damaged picture, so lost bytes make a Mac reconnect, which takes about a second.
In one of two full runs there, right after a new build, two previews didn't start within 9 seconds and were given
up. Both passed in every run after that, and the cause isn't known.

Picture in picture came after 0.3.1. Nobody has used it by hand yet, so dragging it is untested. Nor was it
tried from full screen on a Mac, on a screen with scaling, or on a second screen.

## Sending between two machines

The Windows app and the Mac app sent sources to each other over a home network, both ways. The code
appeared about 1.5 seconds after the click from Windows to the Mac, and after 2.3 seconds the other way.
Windows didn't ask about its firewall and got no new rule. The Windows app also paired with the webOS
service running on that Mac.

Not tested: two real Windows PCs, where Windows has to ask, two real Macs, and a physical TV of either
kind. An emulator can't be reached from the network, so the Android test carries the computer's calls in
to it. On LG TVs the open question is whether webOS lets an app's service hear them.

## Updating from inside the app

| | Tested | Not tested |
| --- | --- | --- |
| Windows | An older test version updated itself from a pretend release and opened again. It refused a changed file, and an older version offered as a new one | The first real update, from 0.3.1 to the next version |
| Mac | The same, without a visible window. The new version waits until macOS is allowed to give it the saved key | What macOS asks, as seen by a person |
| Android TV | On the emulator, an older test version signed with the release key downloaded the real 0.3.0 from GitHub. Refused once, then allowed: it installed, and the sources were still there | A real TV, other versions of Android |
| LG, rooted | The screens and the request to the Homebrew Channel, with a stand-in for it | A real rooted TV |
| LG, not rooted | The notice | |

0.3.1 was the first release with `latest.json`, so 0.3.2 is the first version an installed app can find by itself.

## A real service

One account with 42,538 live channels, a 400 MB guide and two allowed streams.

| | Windows | Android TV emulator |
| --- | --- | --- |
| Channels ready | 1.6 s | 4.3 s |
| Guide ready | 5.1 s | 24.3 s |
| Restart to Home | 0.7 s | 2.5 s |
| Preview, then the main player on the same connection | Works | Works, 60 frames a second, none dropped |
| Main player and a preview together | Works | Not checked with this service |
| Access key on screen or in stored files | No | No |

Going past the real account's limit was not tried on purpose. The demo provider covers that.

## Formats

| | Windows | Android TV | webOS |
| --- | --- | --- | --- |
| H.264 with AAC, MPEG-TS | Plays | Plays | Plays in Edge |
| HLS | Plays | Plays | Plays in Edge |
| HEVC | Plays, or is converted if the PC can't decode it | Plays | Expected on the TV. Edge refused it with a message. |
| Dolby Digital sound | Plays, or is converted | Depends on the device. The emulator can't, and Coax said so. | Plays in Edge |
| MPEG-2 video | Converted | Picture plays. Sound (MP2) depends on the device. | Expected on the TV. Edge refused it with a message. |

"Expected" follows [LG's list of supported formats](https://webostv.developer.lge.com/develop/specifications/video-audio-240), not a test.

## A real channel that kept stopping

A viewer's channel was "converted", stopped all the time and showed magenta blocks in 0.3.1. Recordings of it, up
to 4½ minutes long, were played back to 0.3.1 and to the version after it, with the pauses they arrived with.

| Of 60 seconds | Pictures that arrived | Moving picture, 0.3.1 | Moving picture, after |
| --- | --- | --- | --- |
| Clocks apart, first part | 30 s | 14 s, converted | 20 s |
| Clocks apart, second part | 40.5 s | 24 s, converted | 40 s |
| Bytes lost while playing | Not counted | 34 s | 52 s |
| A long silence from the source | 13 s | 12 s | 11 s |

- The format was plain H.264 and AAC, which every PC plays. It was converted because nothing had started after
  7 seconds.
- The rest of the stopping is the source's: in one 4½-minute recording 51 seconds of pictures never came.
- **The magenta** wasn't caught in a recording. Damaging copies on purpose gave it with 0.3.1's way of
  converting, and not once with the new one.

## A source with gaps

The demo provider held a channel back every 9 seconds, for 2 to 8 seconds in turn. One run of 55 seconds each, on Windows.

| | 0.3.1 | After |
| --- | --- | --- |
| Never makes up for a gap, long gaps | 4 stops, 11.9 s in all | 2 stops, 8.9 s |
| Never makes up for a gap, shorter gaps | 3 stops, 10.6 s | 2 stops, 12.1 s |
| Sends what was held back afterwards, long gaps | 2 stops, 4.2 s | 3 stops, 3.2 s |
| Sends what was held back afterwards, mixed gaps | 1 stop, 3.3 s | 1 stop, 3.3 s |

So the larger buffer means fewer stops with a source that never catches up, and changes little with one that does.

## Known limits

- **All:** live channels only. On-demand titles in a playlist are counted and left out. No recording or catch-up.
- **Sending sources:** copies them once. Later changes need sending again. Favourites, hidden categories, locks and
  the PIN aren't copied. Networks that keep devices apart, such as guest Wi-Fi, stop it.
- **Sending from a TV** was never tried on a real one. Whether an LG TV lets an app call out to the network
  isn't known: if not, a Windows PC or Mac that waits still finds the TV, but other TVs don't.
- **Streams that arrive damaged** are put right everywhere, except HLS channels on the TVs.
- **Reconnecting:** Coax is told when the network is back. That was tested with a stand-in only, not by
  pulling a cable. Without it, it tries again within a minute. Whether an LG TV lets the last picture be
  copied isn't known: if not, a long break is black there, as before.
- **Windows and Mac:** converting decodes on the graphics card and encodes on the processor, or with Apple's own encoder on a Mac. Only interlaced H.264 is smoothed, or what is converted anyway.
- **Multiview:** eight channels were tested with 720p demo streams on one PC, not with a real service.
  Full HD channels need more bandwidth and a stronger graphics card.
- **Android TV:** matching the screen to the channel was never seen working: the emulator has one mode, 60 Hz.
  Raw MPEG-TS can be paused but not rewound. HLS can. The system may keep the Guide button.
- **webOS:** previews stop while a channel plays in the corner. LG removes Developer Mode apps when the
  mode runs out.
- **Multiview on webOS:** two channels, and the second has to be H.264 in one continuous stream, not HLS.
  Tried on an LG C5 (webOS 25) with two real 720p channels: both play in step with real time. The second showed
  about 42 of its 60 pictures a second; the timing was changed after that and hasn't been measured there again.
  With nothing else playing, the C5 decoded and drew 106 pictures a second at 720p and 48 at 1080p, so 1080p60 is
  too much for it.
- The Android emulator itself crashed several times: in its emulated hardware decoder on a real
  stream, and in its software graphics during long runs. With software decoding and the PC's graphics
  card (`-feature -HardwareDecoder -gpu host`) the whole set passed in one go. In the latest run the app did not open for the last of 29 scenarios, which then passed twice on its own. Coax reconnects if a
  picture freezes for ten seconds. Its network sometimes loses single bytes of a long download, also
  without Coax, so the test with 100,016 channels loads them over the debugging link.
