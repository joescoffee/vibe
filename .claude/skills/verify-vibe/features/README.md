# Vibe feature map

What an agent can drive, how to reach it, and what proves it worked. One file per feature. This is
the maintained source of truth for coverage: a run that drives one convenient entry point is
incomplete while the map lists others.

| Feature | Why it is here | Driver |
|---|---|---|
| [transcribe-local-file](transcribe-local-file.md) | The path that lost a 1h51m transcript and then silently stopped failing. `moveSourceMedia: false` | AX + NSOpenPanel |
| [recents-round-trip](recents-round-trip.md) | The three most recent commits all live here; a half-applied rename is the shape of `e0875437` | AX |
| [phone-handoff-save](phone-handoff-save.md) | `moveSourceMedia: true` — the only save path that **deletes** the user's source audio | `handoff/probe`, headless |
| [record-and-save](record-and-save.md) | The third `saveTranscript` call site, and the only one not gated on `saveTranscripts`: `moveSourceMedia: true`, `segments: []` (`session.tsx:169-199`). Unlike every transcription check, it is not vacuous under silence | AX + log + disk |
| [local-api-server](local-api-server.md) | The fork's `Origin` guard, and a status that reads "running" from the mere existence of a process (`cmd/server_cmd.rs:219-222`) while `api.baseUrl` is written only by `start_api_server` (`:259`) | AX + `curl`, headless |
| [settings-round-trip](settings-round-trip.md) | Both directions of `app_config.json`. All 32 switches carry an accessible name: the row publishes its label and the switch takes it (`components/ui/control-label.tsx`), so `--name` reaches every one | AX + `config-set` |
| [ai-summary](ai-summary.md) | Ships pointed at `api.anthropic.com` with no base-URL override, and auto-summarize fires with no press (`use-summaries.ts:226-231`) | `config-set` + AX; the success path BLOCKED |
| [model-download](model-download.md) | Four affordances start a 1.6 GB transfer on mount, and the default catalog carries no size or sha256 (`lib/config.ts:30-40`) | AX read-only + `cargo test` |
| [dictation-shortcut](dictation-shortcut.md) | A global hotkey that synthesizes keystrokes into whatever app is frontmost, with no Accessibility check (`cmd/app.rs:184-191`) | `config-set` + AX; the hotkey BLOCKED |
| [meeting-detection](meeting-detection.md) | Polls the microphone state and raises a separate always-on-top window | `cargo test -p meeting-detect`, headless |

## Baseline for every run

- Launch via `verify_vibe.py launch`. Never drive an instance this run did not start.
- `transcription.projectsPath` must point at the run's `projects/` directory. The user's
  `~/Documents/Vibe` holds real work and is off limits.
- Pin `general.displayLanguage`, then re-pin `transcription.modelOptions.lang`, then clear
  `transcription.modelOptions.init_prompt`. Read all three back from the file before driving —
  out of the `transcription.modelOptions` object, which is where they live. `app_config.json` is
  flat and those last two are paths into one key's value, not keys.
- Prefer `--class-contains`; accessible names are i18n messages and shift with translation progress.
- Restore `app_config.json` and `.window-state.json` in cleanup. Never delete the run directory.

## Known-unreachable entry points

These are reported `BLOCKED` on every run, deliberately. Marking an entry point honestly as
unverifiable beats letting a neighbouring check stand in for it.

| Entry point | Why it cannot be driven |
|---|---|
| Drag-and-drop onto the window (`use-drop-target.ts`) | `NSDraggingDestination`; AX cannot synthesize a drag |
| `open -b github.com.thewh1teagle.vibe <file>` | Dead code — `useDeepLinks`/`useSingleInstance` call `setFiles()` on `FilesProvider`, and **nothing reachable reads it back**. The earlier wording here said `pages/home` is unreachable; that is not true. An import-graph walk from `main.tsx` (192 files, dynamic `import()` included) reaches 2 of the 7 files under `pages/home/`, and one of them, `use-recording.ts`, is imported by the live `pages/main/session.tsx`. The correct statement is narrower and stronger: the one reachable `useFilesContext` consumer is `use-audio-download.ts:28`, which destructures `setFiles` only. The `files` state is write-only in all reachable code. Worth filing separately; it also contradicts what `CLAUDE.md` says about deep links. |
| The dictation global hotkey (`providers/hotkey.tsx:340`) | An OS global shortcut. The harness's only `keystroke` is inside `open-panel`, typing a path into NSOpenPanel (`ax.py:380-396`) |
| Any text field in settings — the AI connection fields (`sections/ai.tsx:119-192`), the initial prompt (`whisper-options.tsx:57`), both `ShortcutRecorder`s | There is no text-entry primitive. Reachable only by writing the key with `config-set` and asserting a named sibling reflects it |
| Any window that is not the main one — the meeting prompt (`meeting_prompt.rs:157`, `.focusable(false)`) and the dictation indicator (`dictation_indicator.rs:36-91`) | `webArea()` resolves from `window 1` (`ax.py:98-103`), so neither is in the tree at all. Observable only through their log lines |
| A detected meeting (`crates/meeting-detect/src/mic.rs:300`) | CoreAudio device-running state; nothing injects a `MeetingState` (`meeting_prompt.rs:264`). The classifier's *rules* are drivable headlessly through `watch_with` (`crates/meeting-detect/src/lib.rs:263`) — the detection is not |
| The content of a recording (`cmd/audio.rs:166-182`) | cpal opens the real input device and there is no synthetic source. The **save** is drivable; what the transcript says is not |
| Pressing the settings close button (`pages/settings/page.tsx:146`) | It now carries `aria-label={m.modalClose()}`, so `--name "Close"` finds it — only the press is still out of reach. Its handler is `onMouseDown` only, and whether `AXPress` (`ax.py:156`) reaches a mousedown-only handler has never been measured. The attribute itself is verified by reading the diff, not by a run: rendering `SettingsPage` needs a router and several providers, which was disproportionate for one attribute |
| An external edit to `analytics_enabled` (`providers/preference.tsx:347-355`) | Read once into `useState` behind an empty dep array (`:355`), so `config-changed` never reaches it. The one settings control where `config-set` provably does not show up |
| `Change Models Folder` (`pages/settings/view-model.ts:243-251`) | A directory picker, and `open-panel` refuses a non-file `--path` (`ax.py:385-386`). The picker is the whole of it now: `models_folder` reached `config-keys.ts`, so `config-set` can set and restore the key, and only the press is out of reach |
| A real model download (`pages/setup/view-model.ts:143-145`) | Refused on cost, not capability: every download affordance navigates to `/setup`, which auto-starts a 1.6 GB transfer on mount |

## Not yet mapped

- **Transcript export** (`use-transcript-export.ts` → `dialog.save()` → NSSavePanel). This is the
  documented recovery path when saving fails — the error modal tells the user to export before
  closing. If save and export can fail together, the work is gone. Next to add. It is now the only
  frontend caller of `log_frontend_error` with no map entry (`use-transcript-export.ts:116`).
- **`import-save-large`.** The real incident was a 1h51m file with a ~1 GB media copy. A ten-second
  `say` fixture runs the same code but not the same durations or `fs.copyFile` volume. Treat as a
  manual/overnight tier; a fast green does not cover it.
