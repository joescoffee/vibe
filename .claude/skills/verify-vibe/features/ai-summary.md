# AI summary

An LLM turns a finished transcript into a summary, stored in the project's `transcript.vibe.json`.
Platform, model, key and prompt live in settings under `AI Assistant`.

> **Not yet driven.** Seeded from source reading. No step in this file has been executed. The
> success path is `BLOCKED` by the harness, so a first run can settle only: that the config write
> lands, that the platform rows swap, and that a failed check shows. The error text and `<pre>` body
> are not determinable from source; `dump` and read them.

**Pin the platform before enabling anything.** The default platform is `claude`
(`desktop/src/lib/ai/config.ts:115`) and the Claude client posts to a hardcoded
`https://api.anthropic.com/v1/messages` (`desktop/src/lib/ai/client.ts:217` for `ask`, `:222` for
`stream`). `Summarize` sends the whole transcript (`use-summaries.ts:105,117`), `Run check` a real
request (`client.ts:249-252`), and `autoOnFinish` fires on every completed job
(`desktop/src/pages/main/hooks/use-summaries.ts:226-231`). The HTTP scope is `*://**:*/**`
(`desktop/src-tauri/capabilities/main.json:104-109`). **So the first act writes `ai.connection.platform`
`"ollama"` and `ollamaBaseUrl` at a closed loopback port, both API keys empty.** Never drive the shipped platform.

## Sub-features

- `ai-pin-local` — config-only; the precondition for the rest.
- `ai-enable-summary` — the switches in `ai.tsx` (`:83,:87,:94`) and `ai-prompt.tsx:72` inherit their row label as an
  `aria-label`, so `--name` now reaches them. `config-set` plus a named sibling is still the cheaper oracle for the round
  trip, but the switch is no longer the reason to prefer it.
- `ai-platform-fields` — drivable, read-only. The rows present are the oracle that the write landed.
- `ai-check-fails-closed` — drivable. `Run check` against a closed port must land on `Check failed`.
- `ai-summarize-success` — **BLOCKED every run.** Needs an endpoint answering Ollama's `/api/generate` streamed and not
  (`client.ts:126-133,135-154`); the harness has no server primitive. Never let `ai-check-fails-closed` stand in for it.
- `ai-summary-persisted` — BLOCKED with the above; once an operator supplies that endpoint, a `summary` field appears in
  the record (`use-transcribe-queue.ts:801` -> `transcripts-store.ts:454-464`).
- `ai-auto-on-finish` — drivable in the failure direction only: enable, transcribe a fixture, assert an attempt.
- `ai-ask-question` — **not drivable.** The send button is `aria-label={m.askSend()}` = "Ask" (en-US:669) but `disabled`
  while the textarea is empty (`desktop/src/pages/main/components/summary-view.tsx:176-177`), and the harness cannot type.
- `ai-prompt-presets` — drivable and destructive to user config, see Gotchas.
- `ai-headless-rules` — headless: `cd desktop && pnpm exec vitest run src/lib/ai/ai.test.ts` (HTTP mocked at `:5-6`).

## How to get to it (user POV)

`Toggle recents` -> `Settings` -> `AI Assistant`, pick a platform, `Run check`. `Edit prompt…` (`m.aiEditPrompt()`,
en-US:642) on the `Summaries` row (`m.aiSummaryTask()`, en-US:638) opens the prompt page. With a transcript open, the
toolbar's `Summarize` popover item runs it.

## Driving it with verify-vibe

Preconditions: gate 2 green; `displayLanguage` `"en-US"`; a saved `transcribe-local-file` project (`use-transcribe-queue.ts:801`).

```bash
V=./.claude/skills/verify-vibe/verify_vibe.py
command -v nc && nc -z 127.0.0.1 49999 && echo "LISTENING, pick another port"   # must NOT connect
$V config-set --run "$RUN" --key ai --json '{"connection": {"platform":"ollama","model":"llama3.2",
  "contextTokens":65536,"claudeApiKey":"","ollamaBaseUrl":"http://127.0.0.1:49999",
  "openaiBaseUrl":"https://api.openai.com/v1","openaiApiKey":""},
  "tasks": {"summary":{"enabled":true,"autoOnFinish":false,"preset":"custom","prompt":"Summarize:\n{transcript}"},
  "dictation":{"enabled":false,"preset":"punctuation","prompt":"Punctuate:\n{text}"}}}'
$V press  --run "$RUN" --name "Toggle recents"   # m.toggleRecents(), en-US:481
$V press  --run "$RUN" --name "Settings"         # m.settings(), en-US:271
$V press  --run "$RUN" --name "AI Assistant"     # m.aiSection(), en-US:636, page.tsx:76
$V dump   --run "$RUN" --step 30-ai-ollama
$V exists --run "$RUN" --name "Ollama URL"       # m.ollamaBaseUrl(), en-US:193, ai.tsx:147
$V exists --run "$RUN" --name "Summarize new transcripts automatically"   # en-US:284, ai.tsx:86
$V press  --run "$RUN" --name "Run check"        # m.runLlmCheck(), en-US:217, ai.tsx:229
$V dump   --run "$RUN" --step 31-check-failed
$V exists --run "$RUN" --name "Check failed"     # m.checkError(), en-US:30, ai.tsx:222
```

Oracles. `config-set` reads back from a fresh load (`verify_vibe.py:134-140`); `wait-log` finds `reloaded app_config.json
after an external edit` (`config_watcher.rs:46`). `30-ai-ollama.ax.txt` has `Ollama URL`, no Claude key row (`ai.tsx:114,145,147`);
the enabled row needs `tasks.summary.enabled` (`ai.tsx:85-89`). The failure dump has the error `<pre>` (`ai.tsx:241`).

## Gotchas

- **A `frontend-errors` PASS says nothing about an AI failure.** Errors are console-only: `use-summaries.ts:126`, `:188`,
  `desktop/src/pages/settings/view-model.ts:111`, and nothing bridges it to `tracing` (`desktop/src-tauri/src/cmd/app.rs:87-93`).
  Only a failed summary write-back reaches the log (`transcripts-store.ts:461` -> `cmd/app.rs:101`).
- **A partial `ai` object crashes the app.** Consumers destructure unvalidated (`use-summaries.ts:85`,
  `desktop/src/pages/settings/sections/ai.tsx:70`) and `usePersisted` returns it as-is
  (`desktop/src/lib/config-store.ts:126-144`). Write the complete shape (`config.ts:25-33,42-47`).
- **A nested write is `BLOCKED` while `ai` is absent.** `config-set` needs an existing object (`verify_vibe.py:115-120`) and
  `ai` is written at boot only for a pre-3.2 `summarize.llm` (`desktop/src/providers/preference.tsx:256-259`).
- `Check failed` is green for any cause; the platform rows and `<pre>` separate them. A closed port makes `fetch` reject, so
  `failure()` (`client.ts:95-108`) never runs and the text is `@tauri-apps/plugin-http`'s (`client.ts:1`). Read it from the dump.
- `exists --name "Summaries"` (en-US:638) matches the row label (`ai.tsx:79`) and the subpage title (`settings/page.tsx:92,214`).
  `Edit prompt…` (U+2026) exists twice, `ai.tsx:81` and `:92`, and `press` takes the first, so assert the next screen.
- With the popover open, `--name "Summarize"` is ambiguous between the trigger (`transcript-toolbar.tsx:141`) and the item
  (`:178`). The control is `null` when off with no summary (`:128`) and gated on `summaries.enabled && hasText &&
  job?.status !== 'running'` (`:115`). Its label shifts (`:116-125`): en-US:286, :287, :290, :283, :291.
- **A preset chip overwrites `ai.tasks.summary.prompt`** (`ai-prompt.tsx:85`) and a placeholder chip flips the preset to
  `custom` (`:46-55`). Restore `app_config.json` from the gate-0 backup.
- Never press link rows, which open the real browser: `m.findHere()` (`ai.tsx:25`, `:117,131,157`), usage rows (`ai.tsx:246-251`).
- `fs-snapshot` only hashes (`evidence.py:294-302`), so read the `summary` field; an identical summary is a no-op
  (`use-transcribe-queue.ts:799`), so an unchanged hash is not a failure.
- A long transcript sends one request per chunk (`use-summaries.ts:107-117`). `summarize` returns `false` silently on a blank
  prompt or no segments (`use-summaries.ts:96`), so a tone fixture is vacuous.
- `ai.connection.claudeApiKey` and `.openaiApiKey` are plaintext secrets (`config.ts:29,32`), as is legacy `summarize.llm`
  (`desktop/src/lib/config-keys.ts:75`). Keep real keys out of `app_config.json` and evidence.
