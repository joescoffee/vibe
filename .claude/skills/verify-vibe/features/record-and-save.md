# Record and save

Recording from the machine's own microphone and speakers, then keeping that audio as a durable project.
Transcription is optional, so a failed one never costs the user the audio.

> **Not yet driven.** Seeded from source reading. Nothing below has been executed and no value here
> was observed. The first run must settle two things source cannot: whether `aria-pressed` on the
> source switcher is readable in a `dump`, and what the two device pickers' trigger text says on this
> machine.

This earns a map entry because the recording save is a **third, distinct call into `saveTranscript`**
(`desktop/src/pages/main/session.tsx:190-199`) with `moveSourceMedia: true` (`:194`), `segments: []`
(`:195`) and **no `saveTranscripts` gate**, deliberately (`session.tsx:169-179`, commit `82ed39e5`).
`desktop/src-tauri/src/cmd/audio.rs` writes the capture into `get_vibe_temp_folder()`
(`desktop/src-tauri/src/ffmpeg.rs:41-45`), and `clean_old_files` deletes all but today's
(`desktop/src-tauri/src/cleaner.rs:36-52`, from `setup.rs:45`), so this save rescues the audio. Coverage is
`desktop/src/lib/recording-session.test.ts`, 37 lines over `recording-session.ts:15-16`.

**The save is not vacuous under silence**: `best_raw_capture` takes the capture with the most samples
without requiring any (`desktop/src-tauri/src/cmd/audio.rs:134-139`) and the save is unconditional
(`session.tsx:190-199`). The **content** is unreachable. Assert the folder and the media copy, never the text.

## Sub-features

- `record-panel-select` — drivable. `Record` opens the panel and enumerates devices (`idle-hero.tsx:105-110` -> `use-recording.ts:55-57`).
- `record-start` / `record-stop` — drivable, but a press on a **disabled** Start looks like a working one.
- `record-save` — the point. A `Record-*/` folder with `transcript.vibe.json` and `audio.wav` under
  `transcription.projectsPath`, and the staged temp wav gone.
- `record-segments-empty` — `.segments` is `[]` (`session.tsx:195,214`), unlike the other two saves.
- `record-save-failure-is-loud` — a failed save reaches the log through `reportFailure`
  (`desktop/src/lib/transcripts-store.ts:31-34` -> `desktop/src-tauri/src/cmd/app.rs:97-101`).
- `record-content` — **not drivable.** No audio can be injected into a microphone. Report `BLOCKED`
  every run; never let `record-save` stand in for it.
- `record-shortcut` — **not drivable.** `recording.shortcutEnabled` registers an OS-wide hotkey
  (`desktop/src/providers/recording-shortcut.tsx:146-170`) the harness cannot fire.
- `record-device-choice` — config-only, not portable. `record-meeting-detection` — see `meeting-detection.md`.

## How to get to it (user POV)

- Idle screen: microphone key in the source switcher, pick a microphone, `Record and transcribe`, `Stop recording`.

## Driving it with verify-vibe

Preconditions: gate 2 green, README baseline, `model.path` set (Start is disabled without it,
`idle-hero.tsx:142`), `transcription.projectsPath` at `$RUN/projects`, microphone access already granted,
`recording.outputDeviceId` unset so no second prompt is possible.

```bash
$V press    --run "$RUN" --name "Record"                  # m.record(), idle-hero.tsx:339
$V dump     --run "$RUN" --step 31-record-panel           # read the device picker triggers here
$V wait-log --run "$RUN" --pattern "Default Input Device:" --timeout 30
$V press    --run "$RUN" --name "Record and transcribe"   # m.startRecord(), idle-hero.tsx:145
$V wait-log --run "$RUN" --pattern "Stream started playing" --timeout 30
$V press    --run "$RUN" --name "Stop recording"          # m.stopRecording(), idle-hero.tsx:122
$V wait-log --run "$RUN" --pattern "Emitting record_finish event" --timeout 120
PROJ="$(pwd)/$RUN/projects"                               # then poll: the save has no log line
$V fs-snapshot     --run "$RUN" --step 33-saved --projects "$PROJ" --expect-records 1
$V frontend-errors --run "$RUN"
jq -e '.segments == [] and (.audioFile | length) > 0' "$PROJ"/Record-*/transcript.vibe.json
# also: audio.wav beside it (transcripts-store.ts:270-277); the `WAV file path:` file gone (audio.rs:180)
```

## Gotchas

- **Pressing Start records the operator's real room.** The wav lands in `$TMPDIR/vibe_temp_<date>/`, then is
  copied out (`transcripts-store.ts:318-325`). Press Stop promptly; never attach `Record-*/audio.wav` anywhere.
- **A `dump` carries no enabled state** (`ax.py:187-192`), so a press on a disabled `Record and transcribe`
  (`idle-hero.tsx:142`) looks like a success. **`Stream started playing` (`audio.rs:190`) is the real oracle.**
  Source buttons are `<button aria-pressed>` (`idle-hero.tsx:88-98`); the switcher ignores clicks while recording (`idle-hero.tsx:325`).
- **`Emitting record_finish event` is not "saved".** It comes from Rust (`audio.rs:251`) and `saveTranscript`
  runs after it with no success log, so poll the filesystem. The listener returns early while the
  dictation flag is set (`session.tsx:182`, `recording-session.ts:22-24`): capture, no save, no error.
- "Record and transcribe" (`m.startRecord()`, `i18n/desktop/en-US.json:278`) does not transcribe by default:
  `recording.autoTranscribeAfterRecording` is **false** (`desktop/src/providers/preference.tsx:313`, `session.tsx:218`).
- **The project folder name contains a space.** `recordingName` is sent as `null` (`use-recording.ts:24,77`),
  so Rust names it `"%Y-%m-%d %H-%M-%S"` (`ffmpeg.rs:10-13`); `autoProjectName` prefixes `Record-`
  (`desktop/src/lib/project-name.ts:5,19-20`) and `toFileStem` keeps the space (`transcripts-store.ts:132-142`).
  Quote every expansion; glob, since `reserveProjectFolder` inserts `-2-` on a collision (`transcripts-store.ts:249-263`).
- **Permission prompts cannot be answered.** `ensureMicrophonePermission` (`desktop/src/lib/permissions.ts:40-53`) raises the
  macOS dialog via `request_microphone_permission` (`desktop/src-tauri/src/cmd/permissions.rs:45`) and on denial steals focus
  (`permissions.ts:50`). An output device adds a second prompt (`permissions.ts:17-27`; never-asked reads as denied,
  `permissions.rs:103-110`). Do not press `m.requestPermission()` = "Request access" (`en-US.json:246`,
  `sections/recording.tsx:90`) or `m.openSystemSettings()` (`en-US.json:247`, `recording.tsx:95,143`), macOS-only
  (`recording.tsx:186-191`). Meeting detection raises Screen Recording (`recording.tsx:128-133`).
- **Device names are machine-specific.** The pickers are Radix `Select`s in a portal with an unassociated
  `<label>` (`desktop/src/components/audio-device-input.tsx:19-41`); `dump` them. Ids are the cpal index
  (`audio.rs:30-61`). The one portable option is `m.noRecord()` = "None" (`en-US.json:190`, `audio-device-input.tsx:34`). `m.microphone()` (`en-US.json:179`) collides with
  `m.microphonePermission()` (`en-US.json:238`, `recording.tsx:188`); `press` takes the first match
  (`ax.py:124-141`). `get_audio_devices` errors with no default input **or** output (`audio.rs:34-41`),
  leaving an empty list and a disabled Start; `Default Input Device:` (`audio.rs:42`) is the cheap check.
- **A failed save loses the audio on the next launch.** `session.tsx:200-205` toasts and leaves the wav in
  temp, deleted next day (`cleaner.rs:36-52`). On a `record-save` FAIL, copy it out first.
- After the save the idle hero is gone (`session.tsx:216`); re-transcribing takes the `updateTranscriptSegments`
  branch, not `persist()` (`desktop/src/pages/main/hooks/use-transcribe-queue.ts:492,497,510`). Depth over 14
  is invisible to `press` and `dump` (`ax.py:125,177`).
