# Scripted release-acceptance cases

Each script runs the release-acceptance cases of one platform on a development build and judges them
without a person: it drives the app, reads the result back from independent sources and writes a
verdict per criterion with evidence. Case ids and criteria come from the product acceptance
checklist; check names repeat its wording. The website and Stripe cases are described in
[web/README.md](web/README.md).

| Platform        | Command                                        | Directory                               |
| --------------- | ---------------------------------------------- | --------------------------------------- |
| macOS, Windows  | `pnpm acceptance:desktop`                      | `desktop/`                              |
| iOS, iPadOS     | `pnpm acceptance:ios -- --device <udid>`       | `ios/` (device driver in `ios/driver/`) |
| Android         | `pnpm acceptance:android -- --device <serial>` | `android/`                              |
| HarmonyOS       | `pnpm acceptance:harmony -- --device <id>`     | `harmony/`                              |
| Website, Stripe | `pnpm acceptance:web`                          | `web/`                                  |

iOS, Android and HarmonyOS share the cases and criteria in `mobile/`; each platform host implements
the [host contract](mobile/host-contract.md) and declares what it cannot do, and the cases mark
those criteria as not judged.

## Common options and results

- Run from the product repository root, against a running development stack. Scripts only accept
  development hosts and the development test accounts.
- `--list` prints the scripted cases for the platform, `--only D10,T14` runs selected cases and
  `--skip` leaves some out; both filter by platform. `--account` runs as another development test
  account and switches back at the end.
- Results go to `artifacts/acceptance/<platform>/<commit>-<time>/`: `results.md` lists the verdicts,
  `results.json` holds every criterion, and each case directory keeps its evidence. Exit code 0
  means every criterion passed, 3 means no failure but some criteria not judged, 1 means a failure.
- "Not judged" never counts as a pass; that criterion is still done by hand from the checklist. When
  a tap on the behaviour under test is swallowed, the script does not tap again and pass: it records
  the criterion as not judged and counts the retaps in `retaps.json`.

## Speech input

The scripts do not play audio through a speaker. Utterances are rendered offline with the system
voice and fed in as a file, while recognition and the backend stay real:

- Desktop starts the shell with Chromium's fake capture device reading the WAV file, so each
  recording starts from the file's beginning. Restarting the shell normally restores the microphone.
- Mobile Debug builds replace the captured samples with `acceptance-microphone.wav` in the app's
  private directory when that file exists (iOS: `Documents/`, Android: `files/`). Release builds do
  not contain this hook. The file stays after a run; delete it or reinstall to use the microphone
  again.

Because of this, microphone release and the acoustic cases (D13, which needs `--speaker`, and the
real-microphone smoke run) are not proven by the file path.

## Desktop

```bash
pnpm acceptance:desktop -- --voice-key <key> --translate-modifier <modifier>
```

- The script restarts only the desktop shell, with the fake capture device and a local debugging
  port, and routes it to the backend through `fault-proxy.mjs`. Network cases switch the proxy
  (pass-through, refuse, hang, throttle, answer 401); the machine's network is not touched.
- It owns the foreground and synthesizes keys while it runs. Before a synthesized Esc it checks the
  frontmost app.
- Criteria come from the target app's text read back, the desktop diagnostic log's task and delivery
  events, and the app's own history, dictionary and settings.
- macOS uses TextEdit (Script Editor as the second target). Windows uses Notepad and a small host
  tool (`host-tool.cs`) compiled with the system C# compiler; it must run in a signed-in interactive
  session, so remote runs start it through an interactive scheduled task. Windows defaults: voice
  key right Alt, translation modifier right Shift.

## iOS

- The device runs the Debug build, signed in, with the Pressay keyboard and full access enabled.
- The driver is a UI test runner outside the app:
  `node scripts/toolchain/scripts/acceptance/ios/driver.mjs build|serve --device <udid>`. Building
  needs `DF_DEVELOPMENT_TEAM`; the first start needs the owner to enter the device passcode for
  XCTest on the device.
- The target app is Notes. Criteria come from the text read back, keyboard button state and the
  newest Pressay history entry.

## Android

- Needs Node and adb only (`--adb <path>` when adb is not on PATH). The device runs the Debug build,
  signed in, with Pressay as the current input method, and stays unlocked.
- The default target is the plain text field of the acceptance input host; `--target
<package/Activity>` chooses another app.

## HarmonyOS

- Needs hdc only. The target app is the system Notes app. Keyboard buttons have no accessibility
  labels on HarmonyOS, so the host finds them by status text and position.
- Command recording is captured by the input method's own microphone, which cannot read the corpus
  file in the host app's private directory, so instruction cases are not judged on HarmonyOS.
