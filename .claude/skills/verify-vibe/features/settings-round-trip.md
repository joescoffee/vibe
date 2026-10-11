# Settings round trip

Changing a setting and having it stick, both ways: a control reaches `app_config.json`, and a value in it reaches the control.
The eleven sections have their own specs; this owns the shell, navigation and the round trip they stand on.

> **Not yet driven.** Seeded from source reading. No run has executed this file. The AX shapes below
> are read off the markup, not off a dump, so the first run must settle four things: whether a theme
> radio reports its state in `AXValue`, whether the `<h3>` group titles collide with switch
> aria-labels in depth-first order, whether `AXPress` opens a Radix select and whether a second
> `AXPress` commits an option, and how `AXDOMClassList` is stringified. Fix what it disproves.

Settings once reset on every real-build launch, `store:allow-entries` ungranted and `loadConfigStore` swallowing it
(`desktop/src/lib/config-store.test.ts:5-9`, #1424). That test asserts the grant only; everything below is untested.

## Sub-features

- `settings-open` — the modal mounts only while open (`components/layout.tsx:129`, `components/settings-modal.tsx:26`).
- `settings-nav-eleven` — every nav button reaches its section (`pages/settings/page.tsx:63-83,154-166`).
- `settings-subpage-back` — enter a subpage, press `Back`, land on the parent (`pages/settings/page.tsx:87-94,195,203-208`).
- `settings-ui-to-disk` — drivable; a theme press lands in `general.theme`. `settings-disk-to-ui` — config-only; a `config-set`
  re-renders the pane while it stays open.
- `settings-switch-round-trip` — drivable for the four named switches, config-only for the other 28.
- `settings-select-commit` — **unproven.** Try `CPU instruction set` (`sections/advanced.tsx:47-60`, options `:15-19`, key
  `server.cpuVariant`, `lib/config-keys.ts:27`). Options are DOM nodes in a `SelectPrimitive.Portal`
  (`components/ui/select.tsx:53-71`), so two presses are plausible, not proven; the trigger's name is the current value
  (`advanced.tsx:49-51`). `config-set` the key and assert the trigger text changed.
- `settings-unknown-key-refused` — config-only. `config-set` on a key absent from `config-keys.ts` is refused
  (`evidence.py:232-251`); the refusal is the PASS.
- `settings-analytics-not-live` — the one negative. `analytics_enabled` is read once into `useState`, saved non-atomically
  (`providers/preference.tsx:315,347-361`); an external edit never reaches that switch. Assert the absence.
- `close-settings` — **name reachable, press still unproven.** `aria-label={m.modalClose()}` = "Close"
  (`pages/settings/page.tsx:146`), so `--name "Close"` finds it. The handler is `onMouseDown` only and whether `AXPress`
  reaches one has never been measured — attempt the press and record what happened, rather than reporting `BLOCKED` unexamined.

## How to get to it (user POV)

- Click `Toggle recents`, then `Settings` in the sidebar footer, then a section in the left nav.

## Driving it with verify-vibe

Preconditions: gate 2 green, `general.displayLanguage` `"en-US"` per the README baseline. Lead with the theme radios
(`sections/general.tsx:75-96`, `role="radio"` at `:80-86`), key `general.theme` (`lib/config-keys.ts:11`), `['light','dark']` (`lib/config.ts:88`).

```bash
V=./.claude/skills/verify-vibe/verify_vibe.py
RC='import sys;sys.path.insert(0,".claude/skills/verify-vibe");import evidence'

$V press --run "$RUN" --name "Toggle recents"; $V press --run "$RUN" --name "Settings"   # lands on General
$V dump  --run "$RUN" --step 30-general            # read the h2 and the two theme radios
$V press --run "$RUN" --name "Dark"                # or "Light", whichever is not current
$V dump  --run "$RUN" --step 32-theme-pressed
for _ in $(seq 1 25); do  # poll, never sleep: the disk write is debounced 300 ms
  [ "$(python3 -c "$RC;print(evidence.read_config().get('general.theme'))")" = dark ] && break; sleep 0.2; done
$V config-set --run "$RUN" --key general.theme --json '"light"'
$V wait-log   --run "$RUN" --pattern "after an external edit" --timeout 10
$V dump       --run "$RUN" --step 33-theme-external
$V frontend-errors --run "$RUN"
```

Assert: `<h2>` is the pressed label (`pages/settings/page.tsx:214`); `Dark` `AXValue` 1 in `32-*`, `Light` in `33-*`;
`general.theme` is `"dark"`; one `reloaded app_config.json after an external edit` (`config_watcher.rs:46`).

**An external edit re-renders an open pane live, not mount-only; the other six cite this chain.** `config_watcher.rs` watches
the directory because an atomic save renames over the file (`:70-72`), debounces 200 ms (`:19,80`), returns early when disk
equals `store.entries()` (`:39-41`), else reloads, logs (`:46`) and emits the whole file (`:48`). The webview registers
`listen('config-changed')` once in `loadConfigStore` (`lib/config-store.ts:69`), diffs each key in `applyExternalConfig` and
calls `notify(key)` (`:77-88`), and each `usePersisted` consumer subscribes per key via `useSyncExternalStore` (`:131-134`).
Writes mirror it: cache and screen update at once, the disk write debounces 300 ms (`:39-52,94-102`) through
`write_config_atomically` (`desktop/src-tauri/src/cmd/config.rs:121-143`); no Save button.

## Gotchas

- **Where a switch's name comes from.** All **32 instances are named**: 4 at the call site, 28 inherited. `SettingsRow` and
  `SettingsField` publish their `label` through `ControlLabelContext` and `Switch` applies it as its own `aria-label`
  (`components/ui/control-label.tsx`, `sections/shared.tsx`, `components/ui/switch.tsx:8-27`), so the name a run searches for
  is the row's own catalog string — `--name "Keep running in the tray"`, not an ordinal. A name written at the call site wins,
  which is how the original four keep theirs: "Transcribe on the CPU" / `model.noGpu` (en-US:111, `sections/models.tsx:96`);
  "Allow phone recordings" / handoff (en-US:541, `sections/phone.tsx:274`); "Meeting detection" /
  `recording.meetingDetectionEnabled` (en-US:219, `sections/recording.tsx:158`); "Transcribe recordings automatically" /
  `recording.autoTranscribeAfterRecording` (en-US:225, `sections/recording.tsx:165-169`).
  Two limits survive. A row whose `label` is a `ReactNode` rather than a string publishes nothing — there is one such row with a
  switch in it, `recording.tsx:157`, and its switch is one of the four named at the call site, so the gap is inert today.
  And `--class-contains` on the shared Radix class (`switch.tsx:22`) still matches all 32 and takes the first, so it stays an
  ordinal guess; prefer `--name`.
- **Harness reading limits.** `dump` records only AXRole, AXTitle, AXDescription, AXValue and AXDOMClassList (`ax.py:184-190`), so
  `aria-current="page"` (`pages/settings/page.tsx:157`) is no oracle; the `<h2>` is (`:214`). Classes truncate at 120 chars
  (`ax.py:190`; inactive nav is 150) and `attr` sets no text item delimiters (`ax.py:105-113`), so a two-token `--class-contains`
  likely matches nothing (inferred). Walkers stop at depth 14 (`ax.py:125,177`), web area within 8 (`ax.py:101`): deeper reads ABSENT.
- **`press --name` never reads AXValue**, only AXTitle then AXDescription (`ax.py:115-122`). An `<h3>` title (`shared.tsx:31`)
  exposes its text, so `Meeting detection` names the title (`sections/recording.tsx:156`) and the switch (`:158`), title
  first. `--name "Theme"` hits the radiogroup (`general.tsx:75`); press `Light` or `Dark`.
- **`general.theme` may be absent before the first press** (system-appearance default, `preference.tsx:235`). **A `press` PASS
  on an `ActionRow` proves nothing**: it binds `onMouseDown` unless `activateOnClick` (`shared.tsx:122-126`).
- **A no-op `config-set` emits nothing** (`config_watcher.rs:39-41`). Write a differing value, and let a UI write settle first
  or the watcher reads it as external (`:39`).
- **Do not press these.** `Reset Vibe` (`sections/advanced.tsx:70` -> `pages/settings/view-model.ts:127-132` -> `lib/app.ts:11`)
  wipes `app_config.json`. `Delete all projects` (`sections/transcription.tsx:102`) deletes transcripts. `Change folder` /
  `Reset to default` (`sections/transcription.tsx:93-100`) move `transcription.projectsPath`, `doctor`'s isolation marker
  (`evidence.py:179-182`). `Revoke all phones` (`sections/phone.tsx:294-301`) un-pairs every device.
- **Typed text is config-only** (`Input`, `NumberField`, `Textarea`, shortcut recorders, display-language picker `general.tsx:72`;
  the one `keystroke` types an NSOpenPanel path). Never re-point the picker mid-run: it rewrites
  `transcription.modelOptions.lang` (`preference.tsx:382-387`) and retranslates every later name.
