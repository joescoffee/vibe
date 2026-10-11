# Local API server

`Settings -> Agents` shows one switch a user reads as "start a local HTTP server for my coding
agent". It is not that. One sidecar slot, `ServerState.process`
(`desktop/src-tauri/src/setup.rs:19-21`), is filled by `load_model` (`cmd/server_cmd.rs:115-128`),
`get_model_metadata` (`:204-214`) and `start_api_server` (`:246-255`) only when empty. The toggle
adds **publication**: `set_api_base_url` (`server_cmd.rs:259`) writes `api.baseUrl`
(`cmd/config.rs:102-112`), never read by the switch, whose state (`:219-222`,
`server/process.rs:277-279`) means "a process exists".

> **Not yet driven.** Seeded from source reading. The `curl` half needs no AX and should hold as
> written. The AX half is no longer blind: the Agents switch inherits its row label as an `aria-label`
> (`sections/api.tsx:18-22`), so prefer `--name` over the `--class-contains "scale-90"` guess. That row
> label is the *status*, so the name is `API server is running` or `API server is off` depending on
> `api.baseUrl` — match whichever the precondition sets, not a fixed string. The first run must still
> `dump` the section and confirm the switch is inside the 14-level walk (`ax.py:177`).

It is in the map for the `Origin` guard `reject_browser_origins`
(`server/crates/vibe-server/src/server/mod.rs:45-54`, layered at `:192`): the multipart transcription
POST is never preflighted. `server_cmd.rs:241-245`: the toggle once published a dead sidecar's URL.

## Sub-features

- `api-status-row` — drivable, read-only. "API server is running" / "API server is off"
  (`api.tsx:17`, en-US:9 and :8), described by the live URL or "Starting…" / "Stopping…"
  (`api.tsx:12`, en-US:10 and :11). Read it from a `dump`, not with `exists`.
- `api-toggle-off-then-on` — drivable, **destructive**, the only honest order.
- `api-url-published` — config-only: `api.baseUrl` absent after off, present after on.
- `api-origin-guard` — headless `curl`, the reason this file exists.
- `api-routes` — headless `curl`, router at `server/crates/vibe-server/src/server/mod.rs:179-190`.
- `api-skill-rows-gated` — drivable, read-only. The three skill rows are `disabled` iff
  `!vm.apiBaseUrl` (`api.tsx:39,42,43`), `Swagger docs` iff no URL (`:10,28`); assert from a dump.
- `api-install-skill` — **not drivable.** `install_agent_skill` overwrites
  `~/.claude/skills/vibe/SKILL.md` or the `.codex` one, outside every fs scope
  (`cmd/skill.rs:39-45,55-59`). `BLOCKED` every run, as are `api-swagger-docs` and `api-config-file`,
  which leave the app (`api.tsx:29`, `desktop/src/pages/settings/view-model.ts:315-323`).

## How to get to it (user POV)

- `Toggle recents` -> `Settings` -> `Agents` (`desktop/src/pages/settings/page.tsx:80`, en-US:702).

## Driving it with verify-vibe

Preconditions: gate 2 green; gate 1 cannot pass without the `vibe-server ready on port` marker
(`verify_vibe.py:44,193-201`). Run this feature **last**: the first press kills the shared engine.

```bash
V=./.claude/skills/verify-vibe/verify_vibe.py
CFG="$HOME/Library/Application Support/github.com.thewh1teagle.vibe/app_config.json"
KEY='import json,sys;print(json.load(open(sys.argv[1])).get("api.baseUrl"))'
for N in "Toggle recents" Settings Agents; do $V press --run "$RUN" --name "$N"; done
$V dump  --run "$RUN" --step 40-agents             # baseline: it already says "running"
$V press --run "$RUN" --class-contains "scale-90"  # UNVERIFIED selector, see the banner
$V dump  --run "$RUN" --step 41-off                # "off", no URL, 3 skill rows disabled
python3 -c "$KEY" "$CFG"                           # expect None
$V press --run "$RUN" --class-contains "scale-90"
$V dump  --run "$RUN" --step 42-on                 # "running" plus the URL, rows enabled
python3 -c "$KEY" "$CFG"                           # expect http://127.0.0.1:<new port>
B="$(python3 -c "$KEY" "$CFG")"    # must equal the NEWEST "vibe-server ready on port" (process.rs:264)
curl -s -i -H 'Origin: https://evil.example' "$B/health"                  # 403, empty body
for O in "" "$B" https://127.0.0.1.evil.example; do                       # 200 control, 200 loopback,
  curl -s -o /dev/null -w '%{http_code}\n' ${O:+-H "Origin: $O"} "$B/health"  # 403 suffix-not-loopback
done
strings desktop/src-tauri/binaries/vibe-server-aarch64-apple-darwin |
  grep -c 'refusing a cross-origin request'                               # 1; 0 means setup won
```

The curls differ in one header, so the flip proves the guard. The 403 has **no body**; a route
refusal is JSON (`server/crates/vibe-server/src/server/mod.rs:318-329`).

## Gotchas

- **The switch is already on on arrival, so press-then-assert passes having done nothing.** Flip off first.
- **Pressing it off kills the shared engine** (`stop_api_server`, `server_cmd.rs:263-272`), so every
  earlier port is stale, including `doctor`'s: it takes the *first* ready line (`verify_vibe.py:267`).
- **Never `wait-log` for `refusing a cross-origin request`.** It logs on target `vibe_server::...`
  (`server/crates/vibe-server/src/server/mod.rs:49`) but the run sets `RUST_LOG=vibe=DEBUG`
  (`verify_vibe.py:157,455`), which the sidecar inherits (`process.rs:162`), so the line never
  appears: a **false RED**. The status code is the evidence.
- **Never test the guard on `POST /v1/audio/transcriptions`**: its 400 (`routes/transcriptions.rs:74`) masks it.
- `exists --name "API server is running"` is likely a **false negative**: `matches()` reads only
  AXTitle/AXDescription (`ax.py:115-122`), the label is a bare `<div>` (`sections/shared.tsx:41-47,64-69`).
- `/health` answering is **not** proof of the toggle; `config-set --key api.baseUrl`
  (`config-keys.ts:80`) resolves but nothing reads it back.
- A respawn on the first press is legitimate: `start_api_server` reuses the sidecar unless
  `unload_timeout_minutes` or `cpu_variant` differs (`server_cmd.rs:232-240`; `:208-213` hardcodes
  5). `restarting server to apply settings` (`server_cmd.rs:103,237`) tells respawn from reuse.
- `ActionRow` fires on `onMouseDown` unless `activateOnClick` (`sections/shared.tsx:122-126`), so
  PASS on a skill row does not prove the action ran. The switch is `disabled` while in flight
  (`api.tsx:11,20`): dump between presses. `updater.tsx:124` stops the server on update.
- **No auth**; the guard keys on `Origin` being present
  (`server/crates/vibe-server/src/server/mod.rs:46`), which a DNS-rebinding page would not send. A
  known limit, not a defect. `/skill` echoes the request's `Host` (`routes/skill.rs:37-44`), so never
  read a URL out of a foreign-`Host` curl.
- `server.cpuVariant` (`config-keys.ts:27`) and `model.unloadTimeoutMinutes` (`:25`) apply on the
  next spawn, which changes the port. Never run the sidecar by hand with `--host 0.0.0.0`; the
  default is `127.0.0.1` (`server/crates/vibe-server/src/cli.rs:62`).
