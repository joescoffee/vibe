# Dictation shortcut

Hold a global shortcut in macOS, speak, release; the transcript lands on the clipboard or is typed
into the focused app. Dictating never appears in Vibe's main window, only its settings.

> **Not yet driven.** Seeded from source reading; nothing below has been executed. The settings half
> is drivable and untested. The dictating half cannot be driven: the only trigger is a global OS
> hotkey (`@tauri-apps/plugin-global-shortcut`, `providers/hotkey.tsx:6,340`) and the harness has no
> key-injection primitive outside `open-panel`. So `dictation-hotkey-press`, `dictation-output-type`
> and `dictation-microphone-prompt` are `BLOCKED` every run, and a green settings check is not
> evidence that dictation works. The first run must settle whether `exists --name` sees a row label
> (see Gotchas) and `dump` for the chips' names.

## Sub-features

- `dictation-settings-gate` — drivable, config-driven. Rows below the enable Switch render only while
  `hotkey.hotkeyEnabled` (`sections/dictation.tsx:72,103`); write `dictation.enabled`, read them back.
- `dictation-activation-mode` — press drivable, state config-only: `Hold to talk` / `Press to toggle` (`dictation.tsx:58-59`, en-US:122,124).
- `dictation-output-mode` — same shape: `Copy to clipboard` / `Type at cursor` (`dictation.tsx:62-63`, en-US:138,139).
- `dictation-shortcut-rebind` — partly drivable. `config-set` on `dictation.shortcut` works; key capture
  (a window `keydown` listener, `shortcut-recorder.tsx:133`) does not.
- `dictation-indicator-window` — headless, log only. A separate Tauri window, never in the AXWebArea.
- `dictation-cleanup-link` — drivable. `Clean up dictation` opens the `ai-dictation` subpage
  (`dictation.tsx:113`, `settings/page.tsx:93,243`).
- `dictation-hotkey-press` — **not drivable.** Global OS hotkey; the fast-tap guard against an
  unstoppable recording (`hotkey.tsx:91-97`, `1b35ad82`) is reachable only by it. `BLOCKED` every run.
- `dictation-output-type` — **not drivable.** Needs the hotkey; `type_text` synthesizes keystrokes
  with no Accessibility check or log line (`src-tauri/src/cmd/app.rs:184-191`). `BLOCKED` every run.
- `dictation-microphone-prompt` — **not drivable.** A TCC dialog outside the app. `BLOCKED` every run.

## How to get to it (user POV)

`Toggle recents` -> `Settings` -> `Dictation`; `Enable global hotkey`, pick modes and a shortcut.

## Driving it with verify-vibe

Preconditions: gate 2 green; `general.displayLanguage` is `"en-US"`; prior `dictation.*` recorded.

```bash
V=./.claude/skills/verify-vibe/verify_vibe.py
for n in "Toggle recents" "Settings" "Dictation"; do $V press --run "$RUN" --name "$n"; done
$V dump       --run "$RUN" --step 30-dictation-off     # gate closed: one Switch, no gated rows
$V config-set --run "$RUN" --key dictation.outputMode --json '"clipboard"'
$V config-set --run "$RUN" --key dictation.enabled    --json true
$V wait-log   --run "$RUN" --pattern "reloaded app_config.json after an external edit" --timeout 20
$V dump       --run "$RUN" --step 31-dictation-on; $V exists --run "$RUN" --name "Change shortcut"
$V config-set --run "$RUN" --key dictation.activationMode --json '"toggle"'
$V press      --run "$RUN" --name-contains "Clean up dictation"
$V dump       --run "$RUN" --step 32-cleanup-subpage   # `Clean up dictation` heading and a `Back` button
$V press      --run "$RUN" --name "Back"
$V config-set --run "$RUN" --key dictation.enabled --json false   # then restore the prior values
$V dump       --run "$RUN" --step 33-dictation-off-again
```

- `30-` and `33-` carry no `Show status indicator`, `Shortcut` or `Text output`; `31-` carries them
  plus `Activation mode`, `Normalize output`. That gate pair is the load-bearing half.
- `activationMode` in `app_config.json` is `"toggle"` (the AX tree cannot say which segment is on),
  and the log carries `Dictation indicator webview ready: label=dictation-indicator`. The three
  not-drivable sub-features are reported `BLOCKED`, never skipped or omitted.

## Gotchas

- **Enabling dictation arms a real `Alt+Space` hotkey** (`lib/config.ts:96-99`). Pin
  `dictation.outputMode` to `"clipboard"` first and restore `dictation.enabled`; `config-set` on
  `dictation.shortcut` re-registers it (`hotkey.tsx:319-384`) and outlives the check.
- **`exists --name` cannot read a row label.** `matches()` skips AXValue (`ax.py:115-122`) and a row
  label is a plain `<div>` (`sections/shared.tsx:44`); grep the dump. Safe targets: `Dictation`
  (`settings/page.tsx:75`), the segmented labels (`dictation.tsx:58-63`), `Change shortcut`
  (en-US:524, `shortcut-recorder.tsx:157`). Segments carry no `aria-pressed` (`dictation.tsx:23-32`),
  only class `bg-card text-foreground` (`:28`), so `exists` proves one renders, not that it is active.
  Each Switch inherits its row label as an `aria-label` (`dictation.tsx:69,75,110`,
  `components/ui/switch.tsx:8-27`), so `--name` reaches them; the segments beside them still carry no state.
- **Pressing `Change shortcut` unregisters the global shortcut** (`hotkey.tsx:391-405`), hiding
  `Shortcut registered.` (`hotkey.tsx:412-414`); `Escape` cannot be sent. Finish with a chip, whose
  `pick()` closes capture (`shortcut-recorder.tsx:144-147`). Chips hold only `<kbd>` glyphs
  (`shortcut-recorder.tsx:203-218`); take names from a `dump`, not `SUGGESTIONS` (`:70`).
- **`Show status indicator` is not a `config-set` key**: `dictation_indicator_enabled`
  (`dictation_indicator.rs:9`) is absent from `config-keys.ts`, so `config-set` refuses it
  (`evidence.py:232-251`). Read once on mount (`dictation.tsx:41-43`), persisted with no undo
  (`dictation_indicator.rs:136-152`). Leave it.
- **The indicator is a different webview** (`dictation_indicator.rs:8,36-91`, routed at
  `desktop/src/root.tsx:9`). `Dictation indicator webview ready` (`:214`) is the strong log line;
  `Showing dictation indicator: status=` (`:157`) logs even if `window.show()` fails; `Initializing
  dictation indicator (enabled=` (`:94`) fires at startup from `setup.rs:176`.
- **`--name "Clean up dictation"` exact will miss**: the button also holds "On" or "Off"
  (`sections/ai.tsx:257-266`, en-US:650-651); use `--name-contains`. It binds `onClick`
  (`sections/shared.tsx:122-126`) and sets section `ai` (`settings/page.tsx:133,243`), so `Back`
  (`page.tsx:208`) lands on AI Assistant; press `Dictation` again.
- **A no-op `config-set` emits no reload line** (`config_watcher.rs:39-41,46`): `wait-log` hangs.
- **`frontend-errors` is blind here.** `hotkey.tsx` failures are `console.error` (`:332,363,400`); the
  two `log_frontend_error` callers, `lib/transcripts-store.ts:34` and
  `pages/main/hooks/use-transcript-export.ts:116`, are not on the dictation path.
- The microphone prompt (`hotkey.tsx:152`, `lib/permissions.ts:40-52`,
  `src-tauri/src/cmd/permissions.rs:45`) cannot be answered. `components/dictation-promo.tsx` is in
  `KNOWN_UNREACHABLE` (`desktop/src/module-graph.test.ts:83`): write no check. AX walks stop at depth
  14 (`ax.py:125,177`); rule that out before reading a row as absent.
