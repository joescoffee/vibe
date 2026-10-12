# Model download

Getting a Whisper model onto the machine and choosing which one transcribes. The Models section of
Settings lists what is installed, flags a corrupt file, and offers the folder and download rows.

> **Not yet driven.** Seeded from source reading. No run has executed any step below. The drivable
> half is the list and the hardware toggle; the end-to-end download is a permanent `BLOCKED` and
> must stay one. The first run has to `dump` the Models section and read back the model Select
> trigger's real name, whether the corrupt-model group is present, and whether an `ActionRow`
> responds to `AXPress` at all. None of those is settled from source.

This file is in the map for what it forbids. Every download-looking affordance navigates to `/setup`,
whose view model calls `downloadIfOnline()` from a mount effect
(`desktop/src/pages/setup/view-model.ts:143-145`) and starts the transfer unprompted (`:125-131`).
The default model is 1.6 GB (`desktop/src/lib/config.ts:33-40`, `transcribe-local-file.md:76`).
Below, `settings/view-model.ts` is `desktop/src/pages/settings/view-model.ts`, `setup/page.tsx` is
`desktop/src/pages/setup/page.tsx`.

## Sub-features

- `models-section-reachable` — drivable. `Settings` then `Models`.
- `models-installed-list` — drivable read-only. `listInstalledModels` keeps `.bin`/`.gguf` and calls
  `check_model_files` (`desktop/src/lib/model.ts:99-105`); it re-runs when the Select opens
  (`sections/models.tsx:58-60`) and on focus (`settings/view-model.ts:254-255`).
- `models-cpu-toggle` — drivable. "Transcribe on the CPU" (`sections/models.tsx:96`,
  `i18n/desktop/en-US.json:111`) writes `model.noGpu` (`config-keys.ts:22`).
- `models-corrupt-row` — **BLOCKED.** Needs a truncated `.bin` (`sections/models.tsx:134`);
  `fixture` writes only a wav (`verify_vibe.py:414-430`).
- `models-folder-rows` — **not drivable.** Three `ActionRow`s (`sections/models.tsx:160-162`) open
  Finder, a browser and a native picker.
- `models-change-folder` — **not drivable, two ways.** `open({ directory: true })`
  (`settings/view-model.ts:243-251`) and `open-panel` refuses non-files (`ax.py:385-386`); the
  `models_folder` key now lives in `desktop/src/lib/config-keys.ts`, so `config-set` can set and
  restore it -- the picker itself is what stays out of reach.
- `models-download-prompt` — config-only, unreachable where a model exists. Needs a falsy
  `preference.modelPath` and an unset dismissed flag (`components/model-download-prompt.tsx:21`,
  `config-keys.ts:28`); `model.path = null` is re-derived from disk (`settings/view-model.ts:158-160`,
  `pages/main/session.tsx:294-309`).
- `model-download-end-to-end` — **BLOCKED every run, on cost, not capability.** 1.6 GB per run, and
  completion rewrites `model.path`. Report `BLOCKED`; never let a neighbouring check stand in.
- `model-part-publish` — headless. `cargo test` already covers the publish and integrity path.

## How to get to it (user POV)

`Toggle recents`, then `Settings` in the sidebar footer, then `Models`. The Select picks the active model.

## Driving it with verify-vibe

Preconditions: gate 2 green, `general.displayLanguage` pinned to `"en-US"`, `model.path` recorded.

```bash
$V press  --run "$RUN" --name "Toggle recents"
$V press  --run "$RUN" --name "Settings"
$V press  --run "$RUN" --name "Models"
$V dump   --run "$RUN" --step 30-models          # read the Select trigger's real name here
$V exists --run "$RUN" --name "Hardware"         # en-US:692, models.tsx:94
$V press  --run "$RUN" --name "Transcribe on the CPU"
$V dump   --run "$RUN" --step 31-nogpu
$V wait-log --run "$RUN" --pattern "models folder:"   # app.rs:80, debug
$V frontend-errors --run "$RUN"
# headless half: `vibe` has no lib target, so no --lib; sidecars must be staged
chore test-rust                             # cargo test --all on the root workspace
cargo test -p vibe cmd::download::tests     # the seven tests alone
```

Oracles: `model.noGpu` flipped in the file and `31-nogpu.ax.txt`; `reloaded app_config.json after an
external edit` (`config_watcher.rs:46`); no new file or `*.part` per `fs-snapshot`; seven tests pass
(`download.rs:435,443,458,477,501,542,559` inside `download.rs:415-574`).

## Gotchas

- **Four affordances start a 1.6 GB transfer. Press none.** Row icon (`sections/models.tsx:158`),
  `Re-download` (`:141`), prompt button (`components/model-download-prompt.tsx:44-47`) and a
  `vibe://download/?url=` link (`lib/use-deep-links.tsx:22-28`) all hit `setup/view-model.ts:143-145`.
  Only that page's Cancel aborts (`setup/page.tsx:43-49`, `setup/view-model.ts:136-141`).
- **`--name "Download model"` is ambiguous**: icon (`sections/shared.tsx:161`), row label
  (`models.tsx:149`), prompt button (`model-download-prompt.tsx:46`). First match wins. Never use it.
- **`check_model_files` fails open**: an error returns `valid: true` (`lib/model.ts:67-75`). Assert a
  `reason` on a known-bad file.
- **An invalid model is deselected, not deleted** (`settings/view-model.ts:158-160`,
  `pages/main/session.tsx:302-303`); restore `model.path`. **Opening Settings deletes every `*.part`**
  (`settings/view-model.ts:340`; startup too, `pages/main/session.tsx:296-298`).
- **`Reset Vibe` is one section away.** `sections/advanced.tsx:70` sets `activateOnClick`, so `AXPress`
  reaches it; `resetApp` clears the store (`lib/app.ts:11-29`). Never press it.
- **No log line proves a download finished.** `percentage` is `tracing::trace!` (`download.rs:279`);
  `wait-log` sees only `Download model invoked! with path {}` (`:343`), the call and nothing more.
- **The download button needs a URL** (`models.tsx:158`, `:153`) no primitive can type. Luck, not a guard.
- **`ActionRow` binds `onMouseDown` unless `activateOnClick`** (`sections/shared.tsx:125-126`): a
  folder-row `press` PASS proves nothing.
- **The default download is not cryptographically verified.** No `size` or `sha256`
  (`lib/config.ts:30-32`; only `diarizeModelIntegrity` has them, `:61-64`). Checks are Content-Length
  (`download.rs:290-299`), a 256 KiB floor and `lmgg`/`GGUF` magic (`:18-23,118-138`).
- **Offline is the only safe route to `/setup`.** `is_online` dials 1.1.1.1 (`cmd/app.rs:8-20`); with
  no route it shows "Try Again" (en-US:316), "I prefer to download manually" (en-US:141,
  `setup/page.tsx:60-65`) and starts nothing.
- **No UI path adds a local model** (`lib/config.ts:33-40`); listing a dropped-in one needs a new `fixture` mode.
