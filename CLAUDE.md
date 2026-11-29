# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

`AGENTS.md` covers working style, file-size limits and delegation; this file covers commands and architecture. `server/AGENTS.md` applies inside `server/`.

## Commands

Tasks run through `chore` (see `chore list`). JS is `pnpm` only; Python scripts are standalone `uv` scripts.

```bash
chore setup          # REQUIRED before dev/build — downloads the vibe-server + ffmpeg sidecars
chore dev            # setup, then `pnpm exec tauri dev`
chore dev-web        # frontend only in a browser, with Tauri mocked (see src/mock-tauri/)
chore build          # setup, then `pnpm exec tauri build`
chore ci             # lint → check-types → check-i18n → test
```

`chore setup` is idempotent but checks for *both* the server and ffmpeg; a half-populated
`desktop/src-tauri/binaries/` fails much later during the Tauri build.

Individual gates:

```bash
chore lint           # eslint, then cargo fmt --check and cargo clippy -D warnings
chore check-types    # tsc --noEmit over desktop/ and website/
chore check-i18n     # uv run scripts/check_i18n.py
chore test           # cd desktop && pnpm test  →  vitest run
```

A single frontend test:

```bash
cd desktop && pnpm exec vitest run src/lib/transcript-export.test.ts
cd desktop && pnpm exec vitest run -t 'escapes HTML data'      # by test name
```

Vitest reads `vite.config.ts`, whose `test` block sets exactly one thing: `setupFiles`. Everything
else is on vitest's defaults, and tests still opt into a DOM per-file with a
`// @vitest-environment jsdom` docblock on line 1 — no global environment is configured. Do **not**
add a separate `vitest.config.ts`: it shadows `vite.config.ts` rather than merging with it, and the
`~` alias and the paraglide plugin disappear with it.

`vitest.setup.ts` exists for one reason. Node 25 defines `globalThis.localStorage` itself, and
vitest's `populateGlobal` only copies a window property over an existing global when the key is on
its own KEYS list — `localStorage` is not on it. So jsdom's real `Storage` never reaches the global
and tests get Node's object, which has no `clear`. The setup file puts a real jsdom `Storage` back.
It is the only global affected; a probe over every jsdom window property found one mismatch.

Mock Tauri per-file with `vi.mock('@tauri-apps/api/core', …)`; `src/mock-tauri/` is **not** a test
harness — it exists only for `chore dev-web` and no test imports it.

The Rust tests **are** a gate now, which they were not until recently. `chore test-rust` runs the
root workspace (desktop/src-tauri + crates/, 109 tests) and is part of `chore ci`; `chore
test-server` runs the separate `server/` workspace (39 tests) and is kept out of `chore ci` because
it compiles the ggml bindings. A red one blocks a pull request, so treat them as regression guards.

`cargo test` on the root workspace needs the sidecars present — `tauri_build` validates
`externalBin`, so an empty `binaries/` fails the build script outright. It does **not** need the
frontend dist.

## Two Cargo workspaces, deliberately

The root `Cargo.toml` has `members = ["desktop/src-tauri", "crates/meeting-detect"]` and
`exclude = ["server"]`. `server/` is its own workspace because, as the comment says, the engine
optimises for speed and the app for size — the root sets `opt-level = "s"`, `lto`, `panic = "abort"`.

Consequences worth knowing before you go looking for a lint failure:

- `cargo clippy` from the root covers only `desktop/src-tauri` and `crates/meeting-detect`.
  `server/`, `handoff/wasm` and `handoff/probe` are outside it. `server/` has `server-tests.yml`
  and the two handoff crates have `handoff.yml`; `chore check-handoff` runs the latter locally.
  Until those existed nothing mechanical touched the handoff code, and a review found two defects
  there.
- `server/` has its own `chorefile`, so `chore list` there shows a different task set.
- `server/` needs `chore fetch-libs` before it will build at all.

## The sidecar is the transcription engine

The desktop app does almost no transcription itself. `vibe-server` is a separate binary, bundled as
a Tauri `externalBin`, versioned independently and pinned by `.server-version`. `chore setup`
downloads that pinned release. Engine fixes only reach users through a new *server* release, which
is why the release skill checks `server/` for changes first.

The desktop reaches it two ways, and both matter when tracing a bug:

- **HTTP** — `start_api_server` spawns it as `serve` on `127.0.0.1` with an OS-assigned port
  (`--port 0`). The live URL is written back into `app_config.json` under `api.baseUrl`. There is
  no auth and no CORS layer on that server.
- **argv passthrough** — `cli.rs` forwards the process's own arguments to the sidecar verbatim.

That second path has a sharp edge: `is_cli_args` treats **any** argv other than `--hidden` as CLI
mode, and `setup.rs` branches on it *before* creating the main window. So a cold start with a
`vibe://` URL or a file path in argv creates no window and hands the argument to the sidecar. This
is why deep links have three separate implementations — `onOpenUrl` (macOS), the `single-instance`
event (Windows/Linux, app already running), and `invoke('get_argv')` (cold start, currently
unreachable for exactly this reason).

## The sidecar in `binaries/` is built from this tree, not downloaded

`.server-version` still says `v0.6.10`, and `chore setup` still knows how to fetch that release,
but the binary staged in `desktop/src-tauri/binaries/` is built from `server/` in this repo. It
carries two changes upstream does not have:

- a patch to `whisper-rs`'s rolling text context — a window whose words merely repeat the history
  no longer extends it, which is what stops a hallucination over a silent opening from
  conditioning the rest of a long file into the same repeated line;
- an `Origin` guard on the HTTP server, which refuses any request a browser sent. `POST
  /v1/audio/transcriptions` is multipart, therefore a CORS simple request, therefore not
  preflighted: without it any web page the user had open could make the machine transcribe audio
  of the attacker's choosing.

`binaries/` is gitignored, so neither change is in the repository as a binary. Both are in
`server/`, and the staged file is proved to carry them by its own strings:

```bash
strings desktop/src-tauri/binaries/vibe-server-aarch64-apple-darwin |
  grep -c 'window repeated the rolling context'   # 1
strings desktop/src-tauri/binaries/vibe-server-aarch64-apple-darwin |
  grep -c 'refusing a cross-origin request'       # 1
```

Run those two before trusting a build. A `0` means the staged binary predates the change, which is
what `chore setup` silently restores.

So `.server-version` describes the *baseline*, not what ships. To rebuild after touching `server/`:

```bash
cd server
cargo build -p vibe-server --release          # needs libs/lib, see below
cp target/release/vibe-server ../desktop/src-tauri/binaries/vibe-server-aarch64-apple-darwin
chmod 755 ../desktop/src-tauri/binaries/vibe-server-aarch64-apple-darwin
```

`chore server-build` does exactly this and takes the target triple as an argument.

Two traps:

- **`server/libs/lib` is gitignored and starts out absent**, and `ggml-rs-sys/build.rs` panics
  without it rather than skipping. Populate it once with `chore fetch-libs`, or by hand from
  `libraries-ggml-$(cat server/libs/ggml-version)-r$(cat server/libs/revision)` on the upstream
  releases page. Nothing else native is built locally — the ggml static libraries are prebuilt and
  about 1.2 MB.
- **`chore setup` returns early only while both sidecars are present.** Delete `binaries/` and the
  next `chore build` silently restores upstream's binary, and the patch is gone with no warning.

`server/` is also outside every lint and test job: `cargo clippy -p whisper-rs` currently fails on
two pre-existing `chunks_exact` findings in `model.rs` and `model_file.rs` that have nothing to do
with any of this.

## Phone handoff

`handoff/` is a PWA that records on a phone and streams audio to the desktop over **iroh** (QUIC
p2p), which the desktop transcribes and streams back. The endpoint is not bound at startup — the
user opts in, and `handoff.enabled` persists that.

`handoff/devices.rs` is the reference for how this codebase does trust boundaries: tokens SHA-256
hashed at rest, `subtle::ConstantTimeEq` comparisons, invitations that rotate after each pairing and
cannot themselves authorize transcription, and `transfer.rs` bounds every length before allocating
from it. Match this standard when touching anything that parses untrusted input.

The pairing QR encodes `<pwa_origin>/#<endpoint_id>:<token>` — the secret is in the URL *fragment*
so it never reaches the PWA's server.

## i18n

`i18n/` is the source of truth: `desktop/`, `website/`, `changelog/` and `docs/` catalogs, with
`i18n/locales.json` as the roster. Never edit `en-US`. A missing translation falls back to English
per entry, so partial coverage ships safely.

Adding a catalog key needs `pnpm i18n:generate` (paraglide compile) in `desktop/` and `website/`
before type-checking passes — `pnpm build` runs it, `tsc` alone does not. `chore stamp-translations`
writes a source hash into each translation so a later English edit surfaces as stale.

## Config

One store: `app_config.json` via `tauri-plugin-store`, in `app_config_dir()`. Keys are namespaced
and centralised in `desktop/src/lib/config-keys.ts` — add new ones there, not inline.

`config_watcher.rs` watches the file and emits the **entire contents** to every webview as a
`config-changed` event when it is edited externally. The file holds `model.path`, `models_folder`,
`api.baseUrl`, handoff device credentials and the LLM API keys, so treat it as sensitive.

## The updater points at this fork, on purpose

`tauri.conf.json` `plugins.updater.endpoints` is the **fork's** releases URL, not
`thewh1teagle/vibe`. `tauri.conf.json` is strict JSON and cannot carry the comment, so it lives
here.

This fork carries security patches upstream has not taken: the Tauri bump past CVE-2026-42184, the
`on_navigation` guard, the markdown-link interception and the yt-dlp `--` separator. The updater
plugin is still registered (`main.rs:76`) and `providers/updater.tsx:74-87` calls `check()` on
every launch, so with the upstream endpoint an update offer would eventually appear — and would
*install*, because the embedded `pubkey` is upstream's and their artifacts validate against it.
Accepting it replaces a patched build with an unpatched one.

It was latent rather than live: upstream's `latest.json` advertised 3.2.2, the same version as
this tree, so no prompt fired. It would have fired on upstream's next release.

The fork publishes no releases, so `check()` now gets a 404 and the `catch` at `:83` swallows it.
That is the intended steady state. Anyone who later publishes releases from this fork must also
replace `pubkey` — the current one belongs to upstream's signing key, so fork-signed artifacts
would be rejected.

## CI reality

Four workflows run on pull requests **and on pushes to `main`**, split so a change pays only for
what it touches. The push trigger is not redundant: between 2026-10-05 and 2026-11-28 every change
was merged locally and pushed, no pull request was opened, and none of these ran once.

| Workflow | Fires on | Runs |
|---|---|---|
| `lint_rust.yml` | `desktop/src-tauri/**`, `crates/**`, root `Cargo.*` | `cargo fmt`, `clippy -D warnings`, `cargo test --all` |
| `ci.yml` | `desktop/src/**`, `i18n/**`, `website/**`, `scripts/**`, `chorefile` | eslint, `chore check-types`, `chore check-i18n`, `chore test` |
| `server-tests.yml` | `server/**` | `chore fetch-libs`, then `cargo test --all` in that workspace |
| `handoff.yml` | `handoff/**` | `fmt`, `clippy -D warnings` and tests for `handoff/wasm`, the same for `handoff/probe`, and the PWA's pairing tests |
| `gates.yml` | weekly, and `workflow_dispatch` | `scripts/improve/evaluate.py` — every gate (`--list` names them), no path filter |

Together they cover every task in `chore ci`. `ci.yml` runs the tasks individually rather than
calling `chore ci`, because that task's `lint` also shells out to cargo — which belongs to
`lint_rust.yml` and needs the sidecars.

This was not true until recently: the only PR workflow was `lint_rust.yml`, its path filter listed
`.github/workflows/lint.yml` and `cli/src/**` (neither of which exists), and nothing ran `pnpm
test`, `check-types`, `check-i18n` or `cargo test` at all.

`chore ci` locally still runs more in one go than any single workflow does, so it remains the
fastest way to find out.

## Troubleshooting

Things that cost hours here once, mostly because the failure looks like a result rather than a
failure.

| 問題 | 原因 | 解法 |
|---|---|---|
| 對 sidecar 的轉錄請求回傳空字串 | server 已死，curl 得到的是連線失敗而非空結果 | 檢查 HTTP 狀態碼；讓 `FAIL` 與 `0 bytes` 印出不同字串，否則兩者無法區分 |
| 手動啟動的 `vibe-server` 在下一次指令就消失 | 背景行程會在工具呼叫之間被終止 | 啟動、載入模型、發送請求全部放在同一次呼叫內；取得結果後 `kill -0` 再確認一次 |
| `cargo build` 在 `server/` 直接 panic | `libs/lib` 被 gitignore 且初始不存在，`ggml-rs-sys/build.rs` 選擇 panic 而非略過 | `chore fetch-libs`，或手動取 `libraries-ggml-$(cat server/libs/ggml-version)-r$(cat server/libs/revision)` |
| 自建 sidecar 的修補突然消失 | 刪掉 `binaries/` 後 `chore build` 會無聲還原上游二進位 | 用 `chore server-build`，不要用 `chore setup` |
| `cargo build` 在沙箱下 EPERM | build script 無法寫入專案內的 `target/` | 把 `CARGO_TARGET_DIR` 指向 scratchpad |
| app 自報的 `COMMIT HASH` 落後於 `git HEAD` | `build.rs` 只宣告 `rerun-if-env-changed`，沒把 `.git/HEAD` 列為相依 | 建置前 `touch desktop/src-tauri/build.rs` |
| 剛啟動 app，讀到的 port 或 `COMMIT HASH` 其實是上一個 session 的 | log 檔名在啟動當下由 `Local::now()` 固定且不輪替；`cleaner.rs` 又刪掉舊檔，使「最新的檔」短暫仍是舊 session 的，其歷史標記照常命中 | 記下啟動時間戳，只採信該時間之後的 log 行；不要用「最新檔」或 `log_$(date +%F).txt` |
| `pgrep -f …/vibe` 回報「有兩個 vibe 在跑」 | 同一個 pattern 也命中 `vibe-server` sidecar | 錨定成 `^/Applications/vibe.app/Contents/MacOS/vibe$` |
| `tauri build` 的 DMG 階段失敗，錯誤是「裝置已經沒有空間」，但磁碟還有幾百 GB | `create-dmg` 把暫存的 `rw.<pid>.<name>.dmg` 寫在**來源資料夾內**，並用 `du -s` 於該資料夾估算映像大小。失敗時那個暫存檔會留下，下一次就得把它也塞進映像——每失敗一次，來源就多 91 MB，直到映像裝不下。成功的執行會自己清掉，所以殘留必然代表上一次失敗 | 建置前 `rm -f desktop/src-tauri/target/release/bundle/macos/rw.*.dmg`（或你的 `CARGO_TARGET_DIR` 下對應路徑）。注意 `tauri build` 在這一步失敗時整體仍可能回報 exit 0，所以要 `ls` dmg 目錄確認產物 |
| 想重現昨天的 bug，log 卻是空的 | `cleaner.rs` 的清理在 `setup.rs:44`，早於 `:123` 的 CLI 分支——連不開視窗的 `vibe transcribe` 也會刪掉非今日的 log | 任何執行 bundle 的動作之前，先把整個 log 目錄複製到別處（`verify-vibe` 的 gate 0 就是做這件事） |

## PDF export carries two fonts, and still refuses two things

`desktop/src/assets/fonts/` holds Rubik (118 KB) and Noto Sans TC (11 MB). Neither is a superset.
Measured from the two cmaps as a percentage of each Unicode block:

|  | Latin | Hebrew | Cyrillic | CJK | Kana | Hangul |
|---|---|---|---|---|---|---|
| Rubik | 100% | 41% | 0% | 0% | 0% | 0% |
| Noto Sans TC | 100% | 0% | 25% | 73% | 98% | 0% |

react-pdf has no per-character fallback, so `pdfFontFor()` picks one family per export from the
text. What it still refuses is exactly what no bundled font can draw: **Hangul**, and **Hebrew
mixed with CJK in one file**. Those two refusals are narrow and measured; the one they replace
rejected all Han and Kana as well, which was right while Rubik was alone.

The 11 MB is source, not output. react-pdf subsets: a two-line Chinese transcript renders a 68 KB
PDF with `CZZZZZ+NotoSansTC-Bold` embedded and subsetted. The fonts load on the first export, not
at startup.

`cjk-proof.test.tsx` renders a real PDF and reads it back with `pdftotext`, character by
character. Pointing the CJK family at Rubik reproduces the original bug verbatim —
`賽局理論與 AI` becomes `ý@Ö AI` — and turns the test red. A third case asserts Rubik *cannot*
draw it, so the other two cannot pass by reading their own input.

## The regular improvement loop

`scripts/improve/` is a PDCA cycle over this repo. `chore improve` names the next backlog item and
the poteto-mode playbook it routes to; `chore gates` runs every check and answers ACCEPT
(exit 0), REJECT (1) or BLOCKED (2). Weekly, `gates.yml` runs the same gate with nothing
path-filtered out — which is the point, because the three PR workflows are scoped and a change in
`desktop/src/` that breaks `handoff/pwa` is invisible to all of them.

`chore ci` covers a subset. It never compiles `server/` and never reaches `handoff/`.

Both levers self-test inside `chore ci` (`chore improve-selftest`). `evaluate.py --self-test`
proves all three verdicts are reachable; `route.py --self-test` proves a banned or missing playbook
route is refused. A lever nobody checks is a lever that rots.

Nightly is opt-in: `scripts/improve/install-nightly.sh` arms it, `--remove` disarms it. **It
refuses to arm while the checkout is under `~/Downloads`, `~/Documents` or `~/Desktop`** — macOS
TCC protects those and a LaunchAgent has no grant for them, so the job fires, exits 126 and
changes nothing. Measured, not assumed; the installer runs the same read the real job does. Arming it
lets an agent edit this repo unattended, under the rules in `night.py` — branch only, revert on a
failed gate, stop after two cycles without an ACCEPT, never push. The plist is a template with no
username or absolute path in it, so it is safe here and works in any clone.

`/autofix` is the same shape and its machinery lives in `~/Downloads/ucamp-poc/scripts/autofix/`,
not here. Its loop driver fits and `night.sh` follows it; its `evaluate.sh` runs `npm run build`
and `npm test`, which this repo does not have. `scripts/improve/README.md` has the comparison.

## pstack playbooks, and the three not to run

`~/.claude/skills/poteto-mode/` ships 23 playbooks. Three of them —
`autopilot-full`, `autopilot-stack` and `autonomous-run` — state as a precondition that
`METACOG_MIN_CHARS` be raised or the metacognition Stop hook disabled outright.

Do not run those three here. That hook is not decoration: it caught six "the guard is
installed but does not detect anything at the highest-risk point" false greens in a single
day on 2026-10-01, and three more skipped verification steps during the session that built
`verify-vibe`. Every one of them was a check that would otherwise have been reported green.

The rest of the playbooks have no such precondition and are fine.

## Repo-local skills

`.claude/skills/` ships three: `translate` (fans one subagent per locale over `i18n/`), `release`
(seven gated steps, including a YubiKey sign server behind a Cloudflare tunnel), and `analytics`
(Aptabase export via `scripts/export_analytics.py`). They load automatically in this repo.

Separately, `cmd/skill.rs` lets the *app* install a skill into the user's home
(`~/.claude/skills/vibe/SKILL.md` or `~/.codex/…`), composed in `desktop/src/lib/skill.ts` from the
sidecar's `/skill` endpoint. That path deliberately bypasses the fs plugin scope.

This file used to say the body was "whatever `api.baseUrl` served", which described an attack that
does not exist. The URL comes from `get_api_base_url`, which returns `process.base_url()` — the
port of the live child process — and never reads the config key. A local process editing
`app_config.json` cannot redirect the skill install. `api.baseUrl` is written *out* for agents to
read; nothing in the app reads it back.
