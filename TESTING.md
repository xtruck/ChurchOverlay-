# Testing Strategy

ARCHITECTURE.md section 45 sets the shape of this; this document is the concrete,
current state of it. AGENTS.md section 42 requires this file to be updated whenever the
testing strategy changes.

## Running tests

```text
npm test                # unit + integration tests (no network, no secrets required)
npm run test:live-groq  # real Groq API call — requires .env with GROQ_API_KEY
npm run typecheck       # tsc --noEmit
npm run lint            # ESLint (typescript-eslint recommended) over apps/, packages/, scripts/ TypeScript
npm run dry-run         # manual end-to-end pipeline exercise, see below
```

No test framework dependency is used — everything runs on Node's built-in
`node:test`/`node:assert/strict` (AGENTS.md section 40: standard library over a new
dependency where it's sufficient).

## Tiers

**Unit tests** — one file per module, colocated as `<module>.test.ts` next to the
module it tests (not a separate `fixtures/` or `packages/testing/` tree — reasonable at
this codebase's current size per ARCHITECTURE.md section 52's own "may be selected
during scaffolding" language). Test doubles are always named `FakeX`/`StubX`, never
left anonymous or disguised as real implementations (AGENTS.md section 45).

**Integration tests** — `apps/server/core/app-core.test.ts` and
`apps/server/ws/server.test.ts` start a real `ChurchOverlayWsServer` on a real
(ephemeral) port and drive it with real `ws` client connections; `app-core.test.ts`
specifically exercises the full pipeline (WS command in → real `RegexDetector` → real
`KnownValidVerseIndex` → `StubVerseSource` → WS broadcast out) with only the ASR
provider and verse source faked, per AGENTS.md section 33 ("use real external services
only in dedicated integration tests").

**Live tests** — `apps/server/asr/groq-provider.live.test.ts` makes a real request to
the real Groq API. It self-skips cleanly (not a failure) when `GROQ_API_KEY` isn't set,
so no other machine's `npm test` run can fail on a missing secret. Run explicitly via
`npm run test:live-groq`. There is no equivalent live test for `FreeApiSource` against
the real bible-api.com — its unit tests mock every response shape instead, and the
dry-run mode below has been used to manually confirm the real integration works
end-to-end (see its commit history for a live-verified trace).

**Manual end-to-end** — `npm run dry-run` (ARCHITECTURE.md section 44) wires a
`DryRunAsrProvider` into the real `AppCore`, alongside the real detector, index, and
`FreeApiSource`. Typing a line at the terminal pushes it through the complete real
pipeline (detection → hallucination-guard validation → real bible-api.com lookup → real
WS broadcast) and displays the result on the real overlay page. Everything except ASR
itself is genuine.

**Real-Electron NDI probe** — `npm run build && xvfb-run -a electron --no-sandbox dist/scripts/ndi-window-probe.js` builds the real `createNdiWindow()` factory and asserts the emitted frame is 1920x1080 with a transparent background and an opaque box (ARCHITECTURE.md section 109). Manual, not part of `npm test`; it proves the offscreen window, not delivery to an NDI receiver.

**Overlay style, manual rendering check** — the overlay page and the dashboard Overlay view are not part of `npm test`. They were verified by driving the real pages in Chromium (Playwright): the overlay with injected `overlay:style` messages for six palette/design combinations, and the dashboard view against a real `AppCore` and `OverlayStyleController` through an HTTP stand-in for Electron IPC (palette and design pick, name entry, logo import, pointer drag, keyboard nudge, anchors, custom palette, persisted result). The Electron-only parts (native file dialog, `nativeImage` decoding, real IPC) were not exercised.

**Not automated in this repository**: real microphone capture, the real Electron GUI,
and OBS Browser Source rendering. These require an actual desktop session; `npm run
package` builds a real installable app for manual verification. Because the browser
pages themselves can't be driven here, their one non-negotiable invariant — authenticate
the WebSocket with `Sec-WebSocket-Protocol`, never a URL parameter — is asserted directly
against their source by `apps/server/ws/client-handshake.test.ts` (deterministic, no
browser, no network). That guard also fails if the set of shipped pages that open a
WebSocket changes, so a new or renamed page has to be acknowledged deliberately.

## Fixture coverage

ARCHITECTURE.md section 46 lists the fixture categories a v1 test suite should cover.
Current status:

| Fixture | Covered by |
|---|---|
| valid verse | `known-valid-verse-index.test.ts`, `resolve-verse.test.ts` |
| invalid book / chapter / verse | `known-valid-verse-index.test.ts` |
| partial transcript | `transcript-gate.test.ts` |
| final transcript | `transcript-gate.test.ts`, `app-core.test.ts` |
| multiple references | `regex-detector.test.ts` |
| no reference | `regex-detector.test.ts`, `process-transcript.test.ts` |
| API failure | `free-api-source.test.ts`, `resolve-verse.test.ts`, `circuit-breaker.test.ts` |
| malformed API response | `free-api-source.test.ts` |
| WebSocket disconnect | `server.test.ts`; both real WS clients reconnect with capped backoff (see SECURITY.md) |
| invalid WS message | `action-registry.test.ts`, `server.test.ts` |
| diagnostics snapshot contains operational state without secrets | `app-core.test.ts` |
| optional NDI output degrades without the native addon and bounds pending frames | `ndi-output.test.ts` |
| NDI sends straight (non-premultiplied) alpha, keeps a 30/10 fps keep-alive cadence, recovers with bounded backoff, gives up after 5 failures and tears down race-safely | `ndi-output.test.ts` |
| Deepgram provider emits validated partial/final streaming transcripts and recovers after WebSocket failure | `deepgram-provider.test.ts` |
| Deepgram failover starts on demand, routes later frames, and preserves Groq-only startup | `failover-provider.test.ts` |
| Manual ASR return closes the secondary path and restores primary health | `failover-provider.test.ts`, `app-core.test.ts` |
| Successful failover is informational rather than a critical rate-limit error | `app-core.test.ts` |
| Deterministic transcript post-processing preserves words while normalizing input | `asr/postprocess/postprocess.test.ts` |
| Live French phonetic ASR spellings recover Jean, verset, and Ésaïe conservatively | `asr/transcription-corrector.test.ts` |
| The spoken conjunction between the two numbers ("Jean 3 et verset 16", "First Samuel chapter sixteen and verse seven") is detected by the RegexDetector and produces exactly ONE navigation command (no chapter-jump race); enumeration without a keyword still matches nothing | `detector/regex-detector.test.ts`, `detector/navigation-command-detector.test.ts` |
| A spoken or written verse RANGE ("versets 5 à 7", "verses 16 to 18", "Jean 3:16-18") is detected once (never also a truncated single), clamped to a contiguous existing stretch, capped at 12 verses, and resolves through the guarded path into ONE joined verse with bracketed numbers and `verseEnd` | `detector/verse-range-detector.test.ts`, `core/detect-and-validate.test.ts`, `verse/resolve-verse-range.test.ts`, `core/resolve-transcript-verses.test.ts` |
| A manually TYPED range ("Jean 3:16-18", "jn 3 16 18") parses, previews as the joined verse, and shows through the SAME guarded path as a detected range (start known-valid, contiguous clamp, 12-verse cap); a reversed tail is rejected to the format hint and an equal tail is the plain single verse | `desktop/renderer/parse-reference.test.ts`, `ws/action-registry.test.ts`, `core/app-core.test.ts` |
| The no-build-step copies cannot drift silently: FRENCH_TRANSLATIONS and FRENCH_BOOK_NAMES stay equal across dashboard/overlay/remote (darby included) and the five font directories stay byte-identical | `desktop/renderer/reference-parity.test.ts`, `desktop/renderer/fonts-parity.test.ts` |
| The overlay background is a validated style field: closed enum (none/nature + 15 filmed loops; the 5 CSS scenes were removed in section 147.5 and now repair to none), repair-to-none, legacy settings load, strict payload carries the field; the dashboard picker is built from meta and never drops background on edit | `overlay/overlay-style.test.ts`, `overlay/background-scenes.test.ts` |
| The background list cannot drift silently: overlay.js's BACKGROUNDS equals the contract, every background has en/fr names, the gallery previews every background, and (section 147.5) no trace of the removed CSS scenes is left in the contract, overlay page, overlay.js, translations or gallery | `overlay/background-scenes.test.ts` |
| Filmed backgrounds (section 147.4): the film ids, intensity and veil normalize safely (clamped, rounded, legacy defaults, strict payload); films load only `backgrounds/<id>.mp4` through the local-source check and freeze to their still under reduced motion; no card blurs over a background; the encoding script maps exactly the contract's ids | `overlay/overlay-style.test.ts`, `overlay/background-scenes.test.ts`, `overlay/card-designs.test.ts` |
| References in different chapters of one transcript resolve CONCURRENTLY with input order preserved for results and lookup reports; the transcript gate runs once for singles and ranges | `core/resolve-transcript-verses.test.ts` |
| A range-tailed utterance produces NO navigation command (plural keyword, RANGE_TAIL and space-separated second-number exclusions); the comma pause enumeration and every real command are untouched | `detector/navigation-command-detector.test.ts` |
| Accented Bible terms normalize after apostrophes and prepositions ("l'évangile" → "l'Évangile"); compounds and plurals untouched | `asr/postprocess/postprocess.test.ts` |
| A chapter-capable source's one chapter read serves the requested verse and warms its siblings; absent verse = confirmed not-found with siblings warmed; a failed or faulty chapter is a breaker failure, never cached | `verse/resolve-verse.test.ts` |
| Concurrent identical chapter/verse requests share one HTTP request and one body parse, share failures, and are retried after settling (single-flight on GetBibleVerseSource and FreeApiSource) | `verse/get-bible-verse-source.test.ts`, `verse/free-api-source.test.ts` |
| WebSocket broadcasts travel as TEXT frames after the single-encode Buffer change (`isBinary === false` on a real client connection) | `ws/server.test.ts` |
| Detection-path micro-benchmark (detect, nav-detect, compact keys, corrector, bible terms) for before/after comparisons | `detector/detection-path.bench.ts` (manual, like the audio bench) |
| Audio chunking remains bounded by duration and frame count | `audio/audio-chunker.test.ts` |
| WER benchmark reports deterministic substitution/deletion/insertion counts | `asr/benchmark/wer.test.ts` |
| default verse display auto-clears after the fixed 2:30 ceiling | `app-core.test.ts` |
| media cue auto-clear duration persists across restart | `media-library.test.ts` |
| media:set-duration accepts positive durations and rejects invalid values | `action-registry.test.ts` |
| every shipped browser page authenticates its WebSocket with a subprotocol and keeps the token out of the connection URL | `client-handshake.test.ts` |
| Web Server Mode advertises token-bearing page URLs, viewer token for read-only pages and operator token only for the remote | `status-payload.test.ts` |
| a silent WebSocket client is dropped by the heartbeat; healthy, busy and heartbeat-disabled clients are not | `ws/server.test.ts` |
| a WebSocket consumer that stops reading is dropped at the queue bound and the server keeps serving others | `ws/server.test.ts` |
| media is streamed with HTTP Range (206, 416), HEAD carries no body, and a vanished file is a 404 | `http/static-server.test.ts` |
| static responses carry nosniff/no-referrer, revalidate with ETag/304, and fonts stay CORS-readable | `http/static-server.test.ts` |
| malformed %-escapes and NUL bytes are 400, non-GET/HEAD methods are 405, directories are 404 | `http/static-server.test.ts` |
| the favicon (`image/svg+xml`) and touch icon (`image/png`) are served with image types, not a generic one | `http/static-server.test.ts` |
| every built-in overlay palette meets the WCAG contrast gate (text 4.5:1, 7:1 high-contrast, accent 3:1; translucent cards over black and white) | `overlay/palettes.test.ts` |
| overlay style input is clamped, enum-checked, hex-only, length-capped; garbage never throws; defaults equal the legacy look | `overlay/overlay-style.test.ts` |
| `overlay:style` is synced on connect, broadcast live with an increasing revision, and is server-only in the registry | `app-core.test.ts`, `action-registry.test.ts` |
| a stored overlay style round-trips, and a corrupt one degrades field-by-field | `config-store.test.ts` |
| logos are accepted only by magic bytes (SVG refused), size/pixel bounded, written atomically, previous logo kept on rejection | `brand-logo.test.ts` |
| operator edits are normalized, broadcast live, persisted debounced, cannot forge the logo version, and fail loudly with no core | `overlay-style-controller.test.ts` |
| `/brand/logo` serves a PNG with nosniff, ETag/304, HEAD, and 404 when absent | `http/static-server.test.ts` |

Two categories from that list have no dedicated fixture, deliberately: **low-quality
transcript** has no v1 provider that exposes a usable quality signal (GroqProvider
never sets `providerConfidence` — see ARCHITECTURE.md section 11, which permits this),
so there is nothing to gate on yet; **stale sequence** has no reordering scenario to
guard against in the current design (a single WebSocket connection preserves order by
construction, and a reconnect starts a fresh connection with no carried-over state), so
a dedicated test would exercise nothing real.

### Offline faster-whisper backend (ARCHITECTURE.md section 113)

| Behavior | Covered by |
|---|---|
| Unsupported platform is reported, never downloaded | `faster-whisper-installer.test.ts` |
| Pinned download, verification, extraction, `._pth`, progress, ready | `faster-whisper-installer.test.ts` (local fixture HTTP server) |
| Tampered wheel refused; no `engine.json` written | `faster-whisper-installer.test.ts` |
| Wheel entry escaping site-packages refused (zip-slip) | `faster-whisper-installer.test.ts` |
| Updated sidecar script replaces the installed copy | `faster-whisper-installer.test.ts` |
| Real engine end to end (manual, Windows x64): install, `/health`, `/inference` with French/English speech | Run once per release; see section 113 for the measured result |
| Dashboard EN/FR key parity, placeholder parity, every `data-i18n` and `t("…")` key defined | `apps/desktop/renderer/i18n.test.ts` |

| Behavior | Covered by |
|---|---|
| Reference split across finals up to 25 s apart; chatter in between; bare trailing number; stale/complete/unrelated fragments never join | `transcript-assembler.test.ts` |
| "un/une Corinthiens" is volume 1; "un Jean" untouched; live mishearings need a volume | `spoken-reference-normalizer.test.ts` |
| Rolling window of finals; a verse read across two finals is matched | `rolling-transcript-window.test.ts` |

| Behavior | Covered by |
|---|---|
| Volume hints (book on screen over rundown plan, ambiguous plan = no hint), bare vs qualified books | `volume-inference.test.ts` |
| A bare volume is a PENDING `inferred` suggestion in auto mode and the relative verse does not also show | `app-core.test.ts` |

| Behavior | Covered by |
|---|---|
| Quiet-point cut, continuous speech not cut, context prompt (planned books, book on screen, previous sentence), forced cut lands at the pause | `local-whisper-provider.test.ts` |
| Decoder thresholds sent to `/inference`; a prompt echo is dropped and retried once without the prompt (both logged with the correlationId); a short reference found in the prompt is not an echo | `local-whisper-provider.test.ts`, `prompt-echo.test.ts` (injected `fetchImpl`) |
| Request timeout: floor, scales with audio, capped, never infinite; a hung engine is aborted with a clear error | `local-whisper-provider.test.ts` |
| After wake: healthy engine left alone, hung engine killed and restarted exactly once, nothing when stopped; resume events debounced to the current engine | `local-whisper-server.test.ts` (fake child process, injected `fetchImpl`) |
| Model download: Range resume, Range ignored (rewrite from zero), cut connection kept for resume then completed, free-space refusal, hash mismatch deletes the partial, oversized body refused | `local-asr-installer.test.ts` (injected `fetchImpl` and `freeBytes`, real temp dir) |
| Segment filter: no-speech AND low-logprob dropped, either alone kept, extreme compression dropped, missing fields / unreadable `segments` are a no-op; provider requests `verbose_json`, rebuilds text without the dropped segment and logs it | `segment-quality.test.ts`, `local-whisper-provider.test.ts` |
| Sidecar thresholds and `verbose_json` segments against the real faster-whisper 1.2.1 + `base` model (manual) | Not automated (needs the downloaded runtime); see section 117 |

### ASR strategy, failover and interpreter echo (ARCHITECTURE.md sections 95, 99, 118, 119)

| Behavior | Covered by |
|---|---|
| Which providers run for which keys (Groq only, Deepgram only, both, batch-first), bilingual code-switching language, biblical vocabulary per language, offline engine last in the chain | `asr-strategy.test.ts` |
| Failover: sustained limit opens the secondary on demand, streaming-first socket error / unreachable primary / failed send re-routes, batch-first error is reported not failed over, nothing after stop(), manual return to primary and its rollback, auto-return backoff | `failover-provider.test.ts` |
| Hybrid provider: no key is a safe no-op, key set/cleared live, errors forwarded | `hybrid-provider.test.ts` |
| Interpreter echo guard (a French repeat of an English verse is not shown twice), language guess, learned delay within bounds, operator action forgets it | `interpreter-echo-guard.test.ts` |

### Optional AI helpers (ARCHITECTURE.md sections 121-126)

All use fake completers; nothing here calls the real Anthropic API (see "Not automated").

| Behavior | Covered by |
|---|---|
| Client: key sent in a header and never leaked on error, timeout abort, per-minute call budget | `claude-helpers.test.ts` |
| Reference repair, FR/EN translation, sermon notes: strict parsing, refusal of doubtful answers | `claude-helpers.test.ts` |
| Free Groq text client: request shape, Authorization header, key scrubbed, malformed bodies, timeout | `groq-text-client.test.ts` |
| AI helpers pause after repeated failures, probe after the cooldown, recover (no request while open) | `guarded-text-completer.test.ts` |
| Real-service transcripts replayed through detector and known-valid index, no network (live log 2026-10-12) | `sermon-replay.test.ts` |
| "Did you mean" candidates are valid, bounded and never guessed for an unknown book or chapter | `nearest-references.test.ts` |
| Startup model check (ok / model-unavailable / auth / unknown, body never trusted) and the AI helpers' status with fixed reason codes | `groq-text-client.test.ts`, `guarded-text-completer.test.ts`, `action-registry.test.ts`, `app-core.test.ts` |
| A sentence that announces another chapter never shows a verse of the chapter on screen (mutation-checked: fails without the fix) | `announced-context.test.ts`, `app-core.test.ts` |
| Learned-alias groundwork: proposals, validation, bounded store, hostile file parsing, explicit-forms-only detection (not wired yet) | `learned-aliases.test.ts` |
| Offline Python tools (log reader, error rates, alias miner, replay builder, report, bake-off, gate/VAD port, quote tuner); run with `python -m unittest discover -s tools/tests` | `tools/tests/test_tools.py` (see `tools/README.md`) |
| AI service choice: Anthropic by default when its key exists, explicit Groq, no AI with only the transcription key, no silent fallback; stored in the config | `ai-provider.test.ts`, `config-store.test.ts` |
| Transcript cleanup: correct-only prompt, 400-character input bound, implausible/multi-line/unchanged answers ignored, timeout, failure falls back to the raw text, three toggles all OFF by default | `transcript-cleaner.test.ts` |
| Semantic proposal: only an explicit "high" confidence is accepted, bounded window, failure drops silently | `semantic-verse-proposer.test.ts` |
| Copilot parsing: bounded, control characters stripped, HTML kept inert, at most 3 verses and 4 slide lines | `sermon-copilot.test.ts` |
| Service extras: numbered shown verses, verse cards and note quotes verified against the real entries, hostile text bounded, Markdown export incl. empty service | `service-extras.test.ts` |
| AI suggestions end to end (pending only, never shown; invalid references rejected; off by default; no key = inert; budgets and intervals; toggle live; operator-only copilot; a failed verse lookup does not start the 60 s cooldown; toggling off mid-flight drops the result; a shown verse releases the detection hold; a failed copilot call keeps its trigger armed) | `app-core.test.ts` (sections "AI cleanup", "AI semantic", "AI copilot", "Review hardening") |
| Quote-matcher index built in time slices equals the synchronous one | `quote-matcher.test.ts` |
| Suggestion cooldown (60 s, only after a successful lookup), detected-verse hold (20 s), bounded map, with a fake clock | `suggestion-arbiter.test.ts` |
| Coordinator ports: stop mid-call and mid-lookup, failed lookup, hold, partials and OFF defaults, copilot operator-only and switched off in flight | `ai-suggestion-coordinator.test.ts` |


### Not automated (AI helpers)

- Prompts for cleanup, semantic suggestions, copilot and service extras have never been run against the live Anthropic API; a wrong prompt fails soft and would silently do nothing.
- The `set-ai-feature` IPC handler and the service-extras dialog / PNG rendering live in the Electron main process and are not exercised by `npm test`.
- Suggestion-timing limits (20 s detection hold, 60 s cooldown) use `Date.now()` directly, so their exact boundaries are not tested.

### Rundown persistence, OBS control, and pipeline follow-ups (ARCHITECTURE.md sections 136-138)

| Behavior | Covered by |
|---|---|
| Rundown persistence: round trip, missing file, corrupt/invalid/oversized quarantine, 200-scene / 1 MiB bounds, serialized concurrent saves, snapshot isolation, write-failure recovery | `rundown-store.test.ts` |
| Restored rundown standby (scene list restored, live cursor stays null until operator steps in) and non-blocking write failure logging/reporting | `rundown-controller.test.ts`, `app-core.test.ts` |
| OBS control (deterministic `FakeObsServer`, no real OBS required): official v5 SHA-256 auth vector, valid/invalid state transitions, auth failure stops reconnect, malformed/oversized/unknown frames dropped, bounded reconnect exhaustion, unknown scene rejected, password never logged, failed/timed-out switch never retried, Tier 2 scene follow (off by default, single switch, revert only if app scene live, manual OBS change never reverted) | `obs-control.test.ts`, `config-store.test.ts`, `app-core.test.ts` |
| Section 138 follow-ups: overlap-only Groq seam dedup & empty-remainder drop, logged stale transcripts after failover, `handleAudioFrame` utterance-end flush after `sendAudio` error, `lastAssembledText` reset, superseded `mic:start` lifecycle guard | `groq-provider.test.ts`, `failover-provider.test.ts`, `app-core.test.ts` |

### Manual OBS Studio checklist (not automated — requires a real OBS desktop session)

1. In OBS Studio (28+), open **Tools → WebSocket Server Settings**, enable the WebSocket server on port `4455` (loopback), and set a password.
2. In ChurchOverlay **Settings → OBS Scene Control**, enter port `4455`, enter the password, enable **Connect to OBS**, and click **Save & connect**. Verify status shows **Connected** with the current OBS program scene and lists OBS's scenes.
3. Click another scene in ChurchOverlay and confirm OBS switches program scene immediately without affecting streaming/recording state.
4. Enable **Auto scene follow (verses)**, pick a **Scene when verse is shown** and **Scene when cleared**, show a verse (confirm OBS switches once), then clear it (confirm OBS switches back).
5. Show a verse again, switch scene manually inside OBS, then clear the verse in ChurchOverlay — confirm OBS stays on the scene you picked manually.
6. Enter a wrong password and click **Save & connect** — confirm an authentication error is shown, no infinite reconnect loop occurs, and the password does not appear in logs.

### Operator Console Pro Pack (ARCHITECTURE.md section 141)

| Behavior | Covered by |
|---|---|
| Auto-display guardrails: 15 s manual-override pause routing to pending, 90 s duplicate cooldown, immediate reset on `verse:clear`, bounded history | `auto-display-guard.test.ts`, `app-core.test.ts` |
| Close-window confirmation policy when microphone is live vs idle or quitting | `close-guard.test.ts` |
| Optional `highlight` validation (`<= 200` chars, control-char rejection) on `verse:override` / `verse:show` and end-to-end propagation | `action-registry.test.ts`, `app-core.test.ts` |
| Hall Screen 2nd-monitor display selection (external preference, explicit `displayId`, primary fallback) and summary formatting | `hall-screen.test.ts` |
| Service summary print HTML escaping (XSS-safe) and pure-Node `.docx` extraction (stored & deflate ZIP, XML entities, zip-bomb / malformed / encrypted rejection) | `summary-document.test.ts` |
| EN/FR key parity, placeholder parity, and HTML/JS usage for all new dashboard strings | `i18n.test.ts` |

### Production Hardening & Competitor-Inspired Upgrades (ARCHITECTURE.md section 142)

| Behavior | Covered by |
|---|---|
| Reading Mode Auto-Follow: chapter lock, `>= 40%` content-word overlap, +2 lookahead, 3-min idle disarm, clear reset, finals-only enforcement | `reading-mode.test.ts`, `app-core.test.ts` |
| ASR Stall Watchdog (mic-stalled & asr-stalled once per burst, clears on recovery) and 8-word fuzzy seam deduplication | `stall-watchdog.test.ts`, `groq-provider.test.ts` |
| Church domain glossary normalization/bounds + Deepgram keyterm injection, pre-service health check, time-range sanitized log export (`scrubSecrets` + 2 MiB cap) | `church-glossary.test.ts`, `deepgram-provider.test.ts`, `health-check.test.ts`, `log-export.test.ts` |
| Stability-gated live cue ledger and pure-TS ISO 18004 QR SVG generator (finder patterns, capacity cap, zero script) | `cue-ledger.test.ts`, `qr-svg.test.ts` |
| Instant offline BM25 keyword search (sync + `buildAsync`) and offline local cosine-similarity vector proposer (paraphrases, cooldowns, suggestion-only) | `bible-search-index.test.ts`, `offline-vector-proposer.test.ts`, `app-core.test.ts` |
| Multi-format Bible importer (Zefania, OSIS, OpenSong XML, FreeShow JSON, XXE rejection, `KnownValidVerseIndex` validation) and atomic `CustomBibleStore` | `bible-importer.test.ts`, `custom-bible-source.test.ts` |
| Loopback (`127.0.0.1`) OSC UDP + token-authenticated HTTP external control (whitelist, 401/404 handling) and GitHub release update checker (SemVer + URL allowlist) | `external-control.test.ts`, `update-checker.test.ts`, `config-store.test.ts` |
| Automated overlay & live browser-script output regression (`?bg=black`, safe CSS `.vc-hl` highlighting with XSS payload, live captions, read-only guarantee) | `output-regression.test.ts` |
