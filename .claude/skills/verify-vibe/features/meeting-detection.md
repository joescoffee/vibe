# Meeting detection

Vibe can watch for a call on Zoom, Teams or Google Meet and offer to record it. One opt-in switch in
`Settings -> Recording`; when a call opens the microphone, a small panel offers `Record` and `Not now`.

> **Not yet driven.** Seeded from source reading; nothing here has been executed. The switch is
> drivable. The detection is not, ever: the signals come from CoreAudio, `NSWorkspace` and the
> on-screen window list (`crates/meeting-detect/src/mic.rs:300`, `process.rs:146-148`,
> `window_title.rs:170,212`), and the only producers of a `MeetingState` are `apply_detection`,
> called solely from the poll thread (`desktop/src-tauri/src/meeting_prompt.rs:264,309`), and
> `meeting_prompt_ready`, which shows the window only when a state already exists (`:400-403`). The
> prompt renders in a second webview the harness cannot reach. The first run must settle which AX
> node `Meeting detection` resolves to: the group heading and switch share the string.

Classifier defect: the mic API names no owning process (`mic.rs:301-304`), so `poll` substitutes
every *merely running* Zoom, Teams or browser (`crates/meeting-detect/src/lib.rs:132-136`) and Zoom
outranks everything (`lib.rs:152-157`), so an idle Zoom plus any mic user reports a Zoom meeting.

## Sub-features

- `meeting-toggle-read` — drivable. The switch is present and readable from a `dump`.
- `meeting-toggle-config` — config-only, the preferred driver. `config-set` reaches Rust via
  `config_watcher.rs`, the `config-changed` event, the `app.tsx:43-45` effect, then
  `set_meeting_detection_enabled` (`meeting_prompt.rs:363-374`).
- `meeting-toggle-press` — drivable but hazardous; it can raise a system dialog. See Gotchas.
- `meeting-classify-rules` — headless. `cargo test -p meeting-detect` proves matching and debounce
  (`lib.rs:355-579`, `process.rs:194-316`, `mic.rs:317-366`, `window_title.rs:241-291`), not CoreAudio.
- `meeting-prompt-logic` — headless. `cargo test -p vibe meeting_prompt` proves dismissal lifetime and
  suppression while Vibe records (`meeting_prompt.rs:447-483`).
- `meeting-detected-live` — **not drivable**, mechanism in the banner. `BLOCKED` every run; headless
  tests must never be reported as covering it.
- `meeting-prompt-window` — **not drivable.** Built `focusable(false)` and `visible(false)`
  (`meeting_prompt.rs:157,164`), a `nonactivating_panel` (`:184-193`), created hidden (`:350`), while
  the harness resolves the web area from `window 1` (`ax.py:98-103`). `BLOCKED` every run. Names, in
  `desktop/src/windows/meeting-prompt-window.tsx`: `m.meetingPromptTitle` (`:196`,
  `i18n/desktop/en-US.json:224`), `m.meetingPromptDismiss()` "Not now" (`:212`, en-US:231),
  `m.meetingPromptStart()` "Record" (`:215`, en-US:230).

## How to get to it (user POV)

Click `Toggle recents`, then `Settings`, then `Recording`; the first row of `Meeting detection` is the switch.

## Driving it with verify-vibe

Preconditions: gate 2 green, `general.displayLanguage` `"en-US"`, and the key at its default `false`
(`desktop/src/providers/preference.tsx:312`): `start_worker` returns early when already running
(`meeting_prompt.rs:293-295`), so the log line appears only on a false-to-true transition. Oracles:
that line after the write, not before; the flat key `false` after the second `config-set`; both
`cargo test` runs exit 0.

```bash
V=./.claude/skills/verify-vibe/verify_vibe.py
CFG="$HOME/Library/Application Support/github.com.thewh1teagle.vibe/app_config.json"
for n in "Toggle recents" "Settings" "Recording"; do $V press --run "$RUN" --name "$n"; done
$V dump  --run "$RUN" --step 30-recording   # read which node carries "Meeting detection"
$V config-set --run "$RUN" --key recording.meetingDetectionEnabled --json true
for p in "reloaded app_config.json after an external edit" "starting meeting detector"; do
  $V wait-log --run "$RUN" --pattern "$p" --timeout 20; done
$V dump       --run "$RUN" --step 31-detection-on
$V config-set --run "$RUN" --key recording.meetingDetectionEnabled --json false
python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['recording.meetingDetectionEnabled'])" "$CFG"
cargo test -p meeting-detect && cargo test -p vibe meeting_prompt
```

## Gotchas

- **The heading and the switch share the string.** The `<h3>` title
  (`desktop/src/pages/settings/sections/shared.tsx:31`) renders `m.meetingDetection()`
  (`recording.tsx:156`), the same message as the switch's `aria-label` (`recording.tsx:158`, en-US:219).
  `findMatch` returns the first depth-first hit (`ax.py:124-141`) on `AXTitle` then `AXDescription`
  (`ax.py:115-122`), so `press --name "Meeting detection"` may press the heading and still PASS.
  `dump` first, or `--class-contains "scale-90"`: only the active section mounts
  (`desktop/src/pages/settings/page.tsx:241`) and the switch is first of its three (`recording.tsx:158,165,172`).
- **Prefer `config-set` over pressing the switch.** `MeetPermissionRow` invokes
  `request_screen_recording_permission` while mounted with the toggle on and status `not_determined`
  (`recording.tsx:128-133`); nothing here can answer that dialog. It mounts only inside
  `Settings -> Recording` (`recording.tsx:160`, `page.tsx:241`). Never press its link
  `m.openSystemSettings()` (en-US:247, `recording.tsx:139-146`); it steals focus for the run. The row
  `m.meetPermission()` (en-US:236) renders only in some states (`recording.tsx:135`), so its absence
  proves nothing. If you must press the switch, report the dialog may appear, and stop.
- **`meeting detector state changed` is not evidence of a meeting.** The initial state is always sent
  (`meeting_prompt.rs:265`, `crates/meeting-detect/src/lib.rs:307-313`). Only `showing meeting prompt`
  proves a prompt appeared (`meeting_prompt.rs:254`), skipped when the store key is false (`:251-253`).
- **Never wait on the Meet permission warning** (`window_title.rs:208`). It logs on target
  `meeting_detect::window_title`, which the `vibe=DEBUG` filter misses (`desktop/src-tauri/src/config.rs:3`,
  `verify_vibe.py:455,157`): a false RED. Launch with `--rust-log "vibe=DEBUG,meeting_detect=DEBUG"` or skip it.
- **Two silences that are not failures.** `stop_worker` emits no line (`meeting_prompt.rs:324-340`),
  so assert the config key when switching off; a no-op write skips the watcher
  (`config_watcher.rs:39-41`), so no `reloaded app_config.json ...` line (`config_watcher.rs:46`).
- **A retry inside one session proves nothing.** Dismissal is sticky until the mic session ends, and
  a Vibe recording suppresses the prompt for it (`meeting_prompt.rs:57-96`).
- **Report, do not fix here.** `set_meeting_detection_enabled` does a non-atomic `store.save()`
  (`meeting_prompt.rs:365-366`) and `app.tsx:43-45` calls it on every mount: a save at every launch.
- `cargo test` needs the sidecars staged, per `CLAUDE.md`. `cargo run -p meeting-detect --example
  basic` (`crates/meeting-detect/examples/basic.rs:3-8`) loops forever on the real mic: use a timeout.
