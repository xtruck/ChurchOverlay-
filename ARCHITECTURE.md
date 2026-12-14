# ChurchOverlay — Architecture Specification

Version: 1.1
Status: Architecture Baseline with approved Phase 2 amendments
Scope: v1 baseline; approved Phase 2 decisions are recorded in later sections
Baseline established: 2026-09-21
Last Updated: 2026-10-12

## 1. Purpose

ChurchOverlay is a desktop application designed to listen to spoken Bible references through a microphone, transcribe speech using a cloud ASR provider, detect explicit Bible verse references, resolve those references against a known-valid verse index and Bible source, and display the verified verse in an OBS Browser Source overlay.

The primary design objective is:

Build a small, deterministic, secure and testable live verse pipeline before expanding into a general church presentation platform.

The architecture intentionally favors explicit boundaries and simple interfaces over generalized frameworks or plugin systems.

## 2. v1 Scope

### 2.1 Included

Version 1 includes:

1. Microphone capture.
2. Browser-side audio capture.
3. Canonical audio normalization.
4. Local silence/RMS gating.
5. Cloud ASR.
6. ASR provider abstraction.
7. Transcript partial/final state handling.
8. ASR quality/confidence gating where provider data permits.
9. Explicit Bible reference detection.
10. Verse detector abstraction.
11. Reference normalization.
12. Known-valid verse/reference validation.
13. Bible verse source abstraction.
14. One Bible API implementation.
15. LRU caching.
16. Negative lookup caching.
17. API failure protection.
18. Verified verse display.
19. WebSocket communication.
20. Operator and viewer WebSocket roles.
21. Minimal operator dashboard.
22. OBS Browser Source overlay.
23. Manual verse override.
24. Manual clear.
25. Connection/reconnection handling.
26. Structured logging.
27. Correlation IDs.
28. Deterministic test fixtures.
29. Dry-run/test mode.
30. Secure configuration storage.
31. Crash-safe configuration persistence.

## 3. Explicitly Out of Scope

The following are not implemented in v1.
They must remain documented in `ROADMAP.md` and must not enter the implementation accidentally.

- Local ASR (**implemented as an offline backup behind the failover chain; see sections 99 and 113**).
- Hybrid ASR (**implemented as cloud-to-local failover; see sections 95 and 119**).
- Semantic Bible-reference detection (**implemented as optional, suggestion-only; see sections 121 and 124**).
- Paraphrase detection (**same as above; see section 124**).
- Vector search.
- Multiple Bible translations (**one extra French translation, Darby; see section 107**).
- Offline Bible database (**narrow French fallback only; see section 77**).
- Media library (**implemented; see sections 60 and 74**).
- Songs/lyrics (**removed from Phase 2; see section 60**).
- Scenes (**implemented; see sections 64 and 66**).
- Rundown/service planning (**implemented, including cross-restart scene-list persistence without live cursor restore; see sections 64 and 136**).
- Cameras.
- Branding engine (**bounded overlay style system implemented; see section 110**).
- AI agent (**approved for Phase 2 as a broader AI copilot; implemented as optional, key-gated helpers: operator-only sermon copilot, transcript cleanup, semantic suggestions and post-service extras; still no free-form chat agent; see sections 59, 65.7, 121 and 123-126**).
- MCP server.
- ProPresenter integration.
- Planning Center integration.
- Automated OBS control (**bounded Tier 1 + opt-in default-OFF Tier 2 scene switching over loopback obs-websocket v5 approved and implemented; stream/recording/source edits and remote OBS hosts remain excluded; see section 137**).
- Dynamic plugin loading.
- Remote/cloud synchronization.
- Multi-user networking.
- Mobile application.
- Cloud backend.

## 4. Architectural Principles

### 4.1 Small v1

Do not solve future problems before they exist.
An interface may exist for a clearly identified extension seam, but a framework must not be built around that interface.

### 4.2 Explicit boundaries

Every major subsystem owns a clearly defined responsibility.

For example:

```text
ASR
does not detect Bible references.

Detector
does not fetch Bible text.

Verse Source
does not decide whether to display a verse.

Overlay
does not issue application commands.
```

### 4.3 Verify before displaying

No unverified verse may reach the overlay.

The invariant is:

```text
Transcript
  ↓
Reference detection
  ↓
Reference validation
  ↓
Verse lookup
  ↓
Verse response validation
  ↓
Display
```

### 4.4 Provider independence without plugin architecture

Provider abstractions exist to make future replacement possible.
They do not constitute a dynamic plugin framework.
v1 uses static implementations.

### 4.5 Fail safely

A failure in:

- ASR
- Bible API
- WebSocket
- microphone
- cache
- renderer

must not cause the entire application to crash.
The application should degrade gracefully.

### 4.6 Observable systems

Important operations must be traceable through structured logs.
Every pipeline execution should have a correlation ID.

## 5. High-Level Architecture

```text
                         ELECTRON APPLICATION
┌──────────────────────────────────────────────────────────────┐
│                                                              │
│   ┌─────────────────┐              ┌──────────────────────┐  │
│   │ Operator        │              │ OBS Overlay          │  │
│   │ Dashboard       │              │ Browser Source       │  │
│   │                 │              │                      │  │
│   │ Mic capture     │              │ Viewer role          │  │
│   │ Controls        │              │ Read-only            │  │
│   │ Transcript      │              │ Verse rendering      │  │
│   └────────┬────────┘              └──────────▲───────────┘  │
│            │                                  │              │
│            │ WebSocket / audio               │ WS events    │
│            ▼                                  │              │
│   ┌──────────────────────────────────────────┴───────────┐  │
│   │                 LOCAL NODE SERVER                    │  │
│   │                    127.0.0.1                         │  │
│   │                                                      │  │
│   │  Audio Ingest                                       │  │
│   │       ↓                                              │  │
│   │  Audio Normalizer                                    │  │
│   │       ↓                                              │  │
│   │  Silence Gate                                        │  │
│   │       ↓                                              │  │
│   │  Application Core                                    │  │
│   │       ↓                                              │  │
│   │  ASR Provider                                        │  │
│   │       ↓                                              │  │
│   │  Transcript Gate                                     │  │
│   │       ↓                                              │  │
│   │  Verse Detector                                      │  │
│   │       ↓                                              │  │
│   │  Reference Validator                                 │  │
│   │       ↓                                              │  │
│   │  Verse Source                                        │  │
│   │       ↓                                              │  │
│   │  Verse Response Validator                             │  │
│   │       ↓                                              │  │
│   │  WS Action Registry                                  │  │
│   └──────────────────────┬───────────────────────────────┘  │
│                          │                                  │
└──────────────────────────┼──────────────────────────────────┘
                           │
               ┌───────────┴────────────┐
               ▼                        ▼
        Cloud ASR Provider         Bible API
```

## 6. Process Architecture

The application consists of three primary execution contexts.

### 6.1 Electron Main Process

Responsibilities:

- application lifecycle
- BrowserWindow management
- secure configuration
- secret handling
- local server lifecycle
- IPC
- crash handling
- logging initialization
- application paths
- graceful shutdown

The main process must not contain business logic for verse detection.

### 6.2 Dashboard Renderer

Responsibilities:

- microphone permission
- microphone capture
- operator controls
- transcript display
- connection status
- manual verse override
- manual clear
- diagnostics/status display

The renderer must not have direct access to:

- filesystem
- API keys
- decrypted secrets
- Node.js APIs
- unrestricted IPC

### 6.3 Overlay Renderer

Responsibilities:

- receive verified presentation events
- render current verse
- render clear state
- maintain visual state
- reconnect to WebSocket
- respond to local emergency clear

The overlay is read-only.
It must not send application control commands.

## 7. Electron Security Boundary

The Electron renderer must use:

```text
nodeIntegration: false
contextIsolation: true
sandbox: true where compatible
```

The preload layer must expose only explicitly required APIs.

Renderer code must never directly access:

```text
fs
process.env secrets
safeStorage
Node crypto
child_process
net
http server internals
```

## 8. Audio Architecture

### 8.1 Canonical format

The application defines one canonical audio representation for the ASR boundary.

Recommended v1 baseline:

```text
Sample rate: 16 kHz
Channels: 1
Sample format: PCM16
Frame duration: explicitly defined by implementation
```

The exact transport encoding may differ between browser capture and server transport, but the ASR boundary must receive a deterministic representation.

### 8.2 Audio pipeline

```text
Microphone
    ↓
getUserMedia()
    ↓
Browser Audio Capture
    ↓
Audio Normalizer
    ↓
Audio Frames
    ↓
WebSocket
    ↓
Server Audio Ingest
    ↓
RMS/Silence Gate
    ↓
ASR Provider
```

### 8.3 Browser audio processing

Microphone capture must explicitly define:

- echo cancellation
- noise suppression
- automatic gain control

Recommended baseline:

```text
echoCancellation: true
noiseSuppression: true
autoGainControl: true
```

These settings must be configurable/testable because browser and operating-system behavior can vary.

## 9. Silence Gate

The silence gate exists to reduce unnecessary ASR requests.
It must not be treated as a speech-recognition system.

Responsibilities:

- measure audio energy
- identify obvious silence
- suppress clearly silent chunks
- preserve speech
- expose metrics

It must never silently discard speech without producing diagnostic information.

Metrics should include:

```text
frames received
frames rejected
frames forwarded
average RMS
maximum RMS
```

## 10. ASR Architecture

### 10.1 Interface

The application must expose a simple provider contract.

Conceptually:

```ts
interface AsrProvider {
  start(): Promise<void>

  sendAudio(audio: AudioFrame): Promise<void>

  stop(): Promise<void>

  onTranscript(
    callback: (result: TranscriptResult) => void
  ): void
}
```

The exact implementation may use a different API shape, but the boundary must remain provider-independent.

### 10.2 Transcript result

Recommended model:

```ts
type TranscriptResult = {
  id: string
  correlationId: string
  sequence: number

  text: string

  state: "partial" | "final"

  providerConfidence?: number

  timestamp: number
}
```

### 10.3 Partial transcript rule

Partial transcripts:

```text
MAY:
- appear in dashboard
- be logged at debug level
- update operator UI

MUST NOT:
- trigger verse detection
- trigger Bible lookup
- trigger verse display
```

Only final transcripts can enter the verse-detection pipeline.

## 11. ASR Confidence

Provider confidence is optional.
The system must not assume that every provider exposes a comparable confidence score.

Therefore:

```text
providerConfidence?: number
```

is optional.

If v1's provider exposes a usable quality signal, the application may apply a configurable threshold.
Otherwise the pipeline must rely on deterministic transcript/reference validation rather than inventing a fake confidence score.

## 12. Verse Detector

### 12.1 Interface

```ts
interface VerseDetector {
  detect(text: string): VerseReference[]
}
```

v1 implementation:

```text
RegexDetector
```

### 12.2 Responsibilities

The detector:

- parses explicit references
- normalizes book names
- extracts chapter
- extracts verse
- returns structured references

The detector must not:

- fetch Bible content
- access the database
- call the Bible API
- send WebSocket messages
- manipulate UI

## 13. Verse Reference

Canonical model:

```ts
type VerseReference = {
  book: string
  chapter: number
  verse: number
}
```

Future ranges may be added later.
v1 should preferably support one verse at a time unless the product requirements explicitly require ranges.

## 14. Reference Validation

Before lookup:

```text
Detected Reference
        ↓
Normalize
        ↓
Book validation
        ↓
Chapter validation
        ↓
Verse validation
        ↓
Known-valid index
```

Invalid references must be rejected.

Examples:

```text
John 999:999
UnknownBook 3:16
John -1:16
```

must never reach the display pipeline.

## 15. Known-Valid Verse Index

The hallucination guard must maintain a trusted representation of valid Bible references.
Its purpose is not to contain verse text.
It answers:

```text
Does this reference exist?
```

Conceptually:

```ts
interface VerseIndex {
  exists(reference: VerseReference): boolean
}
```

Only references passing this check may be sent to `VerseSource`.

## 16. Verse Source

### 16.1 Interface

```ts
interface VerseSource {
  getVerse(
    reference: VerseReference
  ): Promise<Verse | null>
}
```

v1 implementation:

```text
FreeApiSource
```

## 17. Verse Model

Recommended:

```ts
type Verse = {
  reference: VerseReference
  text: string
  translation: string
  source: string
}
```

The presentation layer must not depend on the external API response format.

## 18. Bible API Response Validation

HTTP success does not imply a valid verse response.
Every API response must be schema-validated before becoming a `Verse`.
Invalid responses must be rejected.
The system must never render arbitrary fields from an external response.

## 19. Cache

v1 uses an in-memory LRU cache.

Cache key:

```text
normalized book + chapter + verse + translation
```

Example:

```text
john:3:16:default
```

The cache should store successful verse lookups.

## 20. Negative Cache

Recent failed lookups may also be cached.

Example:

```text
john:999:999 → NOT_FOUND
```

Negative entries should have a shorter lifetime than successful entries.
This prevents repeated invalid detections from repeatedly hitting the external API.

## 21. Bible API Failure Protection

The Verse Source should implement basic failure protection.

Recommended behavior:

```text
Healthy
   ↓
Repeated failures
   ↓
Temporary circuit-open state
   ↓
Cooldown
   ↓
Probe
   ↓
Healthy
```

The application must remain operational while the Bible API is unavailable.
A Bible API outage must not crash the application.

## 22. Application Core

The Application Core is responsible for orchestration.

It coordinates:

```text
ASR
↓
Transcript validation
↓
Verse detector
↓
Reference validation
↓
Verse source
↓
Output event
```

It must not own:

- HTTP implementation
- WebSocket implementation
- UI implementation
- provider-specific API details

## 23. Application Core Pipeline

```text
FINAL TRANSCRIPT
       ↓
Transcript acceptance
       ↓
VerseDetector
       ↓
VerseReference
       ↓
Known-valid index
       ↓
VerseSource
       ↓
Verse validation
       ↓
Verified Verse
       ↓
Presentation event
       ↓
WebSocket
       ↓
Overlay
```

## 24. WebSocket Architecture

The server binds to:

```text
127.0.0.1
```

by default.
It must refuse external binding unless explicit security configuration is present.

## 25. WebSocket Roles

Two roles exist in v1:

```text
operator
viewer
```

Operator
Can:

- start/stop microphone
- override verse
- clear verse
- receive status
- receive transcripts

Viewer
Can:

- receive display events
- receive status necessary for rendering
- perform local emergency clear

Viewer cannot issue application commands.

## 26. WebSocket Authentication

Authentication uses a token supplied through:

```text
Sec-WebSocket-Protocol
```

The token must not be supplied as a URL parameter.

Reasons:

- URL parameters may appear in logs
- URLs may be copied
- browser history may retain them
- proxies may record them

## 27. WebSocket Message Validation

Every inbound message must be schema-validated before processing.
No handler may assume a message is valid merely because JSON parsing succeeded.
Invalid messages must be rejected and logged.

## 28. WebSocket Message Envelope

Recommended structure:

```ts
type WsMessage = {
  id: string
  type: string
  timestamp: number
  correlationId?: string
  sequence?: number
  payload: unknown
}
```

## 29. Commands vs Events

Commands represent requests to the application.

Examples:

```text
mic:start
mic:stop
verse:clear
verse:override
```

Events represent resulting state or information.

Examples:

```text
status:update
transcript:partial
verse:show
```

The overlay consumes events.
It does not issue application commands.

## 30. v1 Action Registry

The initial action registry is deliberately small.

```text
mic:start
mic:stop
verse:clear
verse:override
status:update
transcript:partial
verse:show
```

New actions require an explicit feature requirement.
Do not add speculative actions.

## 31. Message Ordering

Streaming messages must contain sequence numbers where ordering matters.

For example:

```text
transcript seq 41
transcript seq 42
transcript seq 43
```

Consumers should ignore stale messages where appropriate.
This protects against network/event-loop ordering anomalies.

## 32. Correlation IDs

Every pipeline execution should have a correlation ID.

Example:

```text
correlationId:
01KXYZ123...
```

The same ID should appear in:

```text
audio
ASR
detector
lookup
WebSocket
overlay
logs
```

This allows one spoken reference to be traced end-to-end.

## 33. Overlay Architecture

The overlay is a read-only WebSocket client.

It receives:

```text
verse:show
verse:clear
status:update
```

as required.

It must not have access to:

```text
API secrets
filesystem
operator commands
ASR provider
Bible API
application internals
```

## 34. Overlay Connection State

The overlay must represent:

```text
CONNECTING
CONNECTED
RECONNECTING
DISCONNECTED
```

Temporary WebSocket disconnection must not unexpectedly destroy application state.
The visual behavior during disconnection must be deterministic.

## 35. Emergency Clear

Escape-key clear is a local overlay action.

Conceptually:

```text
Escape
 ↓
clear local visual state
```

It should not require a server round trip.
It does not grant the overlay permission to send control commands.

## 36. Manual Override

The operator dashboard may issue:

```text
verse:override
```

The override must still use the same validation pipeline.
It must not allow arbitrary unverified Bible content to be displayed.

## 37. Storage

v1 deliberately has no database.
Configuration is stored as encrypted JSON.

Possible values:

```text
ASR configuration
Bible API configuration
microphone ID
operator token
viewer token
application settings
```

## 38. Secure Storage

Secrets are encrypted using Electron `safeStorage`.
The application must never write plaintext secrets to disk.

Configuration writes must be atomic:

```text
write temp file
      ↓
flush/close
      ↓
rename
```

A corrupted write must not destroy the previous valid configuration.

## 39. ULIDs

Persistent or externally traceable IDs should use ULIDs.

Benefits:

- sortable
- compact
- timestamp-aware
- collision-resistant
- easy to trace in logs

IDs must not be generated from predictable incremental integers.

## 40. Logging

Use structured logs.

Recommended fields:

```text
timestamp
level
component
event
correlationId
messageId
sequence
duration
error
metadata
```

Example:

```json
{
  "level": "info",
  "component": "verse-source",
  "event": "lookup.success",
  "correlationId": "01K...",
  "durationMs": 142
}
```

## 41. Log Levels

Recommended:

```text
ERROR
WARN
INFO
DEBUG
TRACE
```

Sensitive information must never be logged.

Never log:

- API keys
- authentication tokens
- decrypted secrets
- microphone raw audio
- unnecessary personal information

## 42. Performance

Performance must be measurable.

The application should record timing for:

```text
audio capture
ASR latency
detector latency
Bible lookup latency
WebSocket latency
render latency
end-to-end latency
```

Performance should be evaluated using:

```text
P50
P95
P99
```

rather than only average latency.

## 43. Real-Time Target

The target is:

```text
spoken Bible reference
        ↓
verified verse
        ↓
visible overlay
```

with minimal practical latency.

Exact numerical budgets should be established after the first ASR implementation is benchmarked rather than inventing unrealistic numbers beforehand.
The implementation must nevertheless record all relevant timings from the beginning.

## 44. Dry-Run Mode

The application must support deterministic testing without microphone or external ASR.

Example:

```text
Dry Run
   ↓
Synthetic Transcript
   ↓
Detector
   ↓
Validation
   ↓
Verse Source
   ↓
Overlay
```

Example input:

```text
Turn with me to John 3:16
```

(v1's detector is syntactic, not semantic — see section 12 — so dry-run
input must be the same digit-based "Book Chapter:Verse" form real speech
is expected to contain, not a paraphrase or a different language.)

This allows rapid testing of the complete downstream pipeline.

## 45. Test Architecture

Testing levels:

```text
Unit
Integration
Contract
End-to-End
Failure
Performance
```

### 45.1 Unit Tests

Test:

- reference normalization
- regex detection
- reference validation
- cache
- negative cache
- message schemas
- action registry
- configuration handling
- state machines

### 45.2 Integration Tests

Test:

```text
ASR → detector
detector → index
index → verse source
verse source → application core
core → WebSocket
```

### 45.3 Contract Tests

Provider adapters must be tested against their expected interfaces.

For example:

```text
GroqProvider
must behave like
AsrProvider
```

### 45.4 End-to-End Tests

Test:

```text
synthetic transcript
      ↓
verse detection
      ↓
lookup
      ↓
WS
      ↓
overlay
```

## 46. Test Fixtures

Fixtures should include:

```text
valid verse
invalid book
invalid chapter
invalid verse
partial transcript
final transcript
low-quality transcript
multiple references
no reference
API failure
malformed API response
WebSocket disconnect
stale sequence
invalid WS message
```

## 47. Critical Correctness Invariants

The following are architectural invariants.

Invariant 1
Partial transcripts never trigger verse detection.

Invariant 2
Rejected ASR results never reach the detector.

Invariant 3
The detector never fetches verse text.

Invariant 4
The detector never sends display events.

Invariant 5
Unknown references never reach the Bible API.

Invariant 6
Invalid Bible API responses never reach the overlay.

Invariant 7
Only verified verses may generate `verse:show`.

Invariant 8
The overlay cannot issue application commands.

Invariant 9
Renderer processes cannot access secrets.

Invariant 10
All inbound WebSocket messages are schema-validated.

Invariant 11
Provider-specific implementations remain behind interfaces.

Invariant 12
Roadmap features cannot silently enter v1.

## 48. Failure Handling

ASR unavailable
Result:

```text
ASR_ERROR
```

The application remains running.

Bible API unavailable
Result:

```text
VERSE_SOURCE_UNAVAILABLE
```

No unverified verse is displayed.

WebSocket disconnected
Result:

```text
RECONNECTING
```

The client reconnects according to bounded retry logic.

Invalid transcript
Ignore safely and record diagnostics when useful.

Invalid verse
Reject.

Invalid API response
Reject.

Configuration corruption
Preserve previous valid configuration where possible and report the failure.

## 49. Security Model

Security requirements:

1. Local server binds to `127.0.0.1`.
2. External binding is disabled by default.
3. Tokens are not URL parameters.
4. Tokens are encrypted at rest.
5. Renderer cannot access secrets.
6. All WS messages are schema-validated.
7. Overlay is read-only.
8. External API responses are schema-validated.
9. No secrets are logged.
10. No arbitrary code execution through messages.
11. No dynamic plugin loading.
12. No arbitrary filesystem paths from untrusted WS payloads.

## 50. Extension Seams

Exactly four extension seams exist in v1.

AsrProvider
v1:

```text
GroqProvider
```

Future:

```text
whisper.cpp
Deepgram
other providers
```

VerseDetector
v1:

```text
RegexDetector
```

Future:

```text
SemanticDetector
ParaphraseDetector
```

VerseSource
v1:

```text
FreeApiSource
```

Future:

```text
OfflineBibleSource
MultipleTranslationSource
VectorSource
```

WS Action Registry
v1 contains only real product actions.
Future actions are added individually as actual features require them.

## 51. No Dynamic Plugin System

This project must not implement:

```text
plugin discovery
dynamic loading
plugin manifests
runtime module installation
config-driven dependency injection
```

unless a future architecture revision explicitly requires them.
Interfaces are sufficient for v1.

## 52. Recommended Project Structure

```text
churchoverlay/
│
├── apps/
│   ├── desktop/
│   │   ├── main/
│   │   ├── preload/
│   │   └── renderer/
│   │
│   ├── server/
│   │   ├── audio/
│   │   ├── asr/
│   │   ├── detector/
│   │   ├── verse/
│   │   ├── ws/
│   │   └── core/
│   │
│   └── overlay/
│       ├── src/
│       └── public/
│
├── packages/
│   ├── contracts/
│   ├── shared/
│   ├── schemas/
│   └── testing/
│
├── fixtures/
│
├── docs/
│
├── scripts/
│
├── ROADMAP.md
├── ARCHITECTURE.md
├── AGENTS.md
├── SECURITY.md
├── TESTING.md
└── package.json
```

The exact monorepo tooling may be selected during scaffolding.
Do not introduce monorepo infrastructure solely for appearance. It must provide a practical benefit.

## 53. Dependency Direction

Dependencies should flow inward.

```text
UI
 ↓
Application Core
 ↓
Interfaces
 ↓
Adapters
 ↓
External services
```

Examples:

```text
Dashboard → Core
Core → AsrProvider
GroqProvider → external Groq API
```

Not:

```text
Core → Groq SDK
```

## 54. Forbidden Dependencies

The following are forbidden:

```text
Detector → Bible API
Detector → WebSocket
Overlay → Node server internals
Renderer → secrets
UI → provider SDK
Provider → UI
Bible Source → overlay
```

## 55. Architecture Change Policy

Any change affecting:

- module boundaries
- security model
- communication protocol
- provider interfaces
- data contracts
- scope
- process architecture

requires an explicit architecture review.
Do not silently modify architecture while implementing a feature.

## 56. Definition of Done for v1

v1 is complete when:

- microphone capture works reliably
- canonical audio reaches ASR
- silence gating works
- ASR produces partial/final transcripts
- only final transcripts reach detection
- valid Bible references are detected
- invalid references are rejected
- valid verses resolve through the source
- malformed API responses are rejected
- verified verses reach the overlay
- OBS Browser Source displays the verse
- operator override works
- clear works
- authentication works
- overlay is read-only
- secrets are protected
- configuration writes are atomic
- logging works
- correlation IDs work
- reconnect behavior works
- dry-run mode works
- unit tests pass
- integration tests pass
- E2E pipeline passes
- packaging succeeds
- application can recover from expected failures

## 57. Architecture Success Criteria

The architecture is considered successful if:

1. A new ASR provider can be added without rewriting the application core.
2. A new verse source can be added without modifying the detector.
3. The overlay can be changed without modifying ASR.
4. The dashboard can be redesigned without modifying verse validation.
5. External API failure does not crash the application.
6. AI coding agents can work inside individual boundaries without understanding the entire implementation.
7. The v1 codebase remains small enough for a developer to understand.

## 58. Final Architectural Rule

Correctness before cleverness.
Explicit boundaries before abstraction.
Verification before display.
Measurement before optimization.
Real requirements before features.
Small interfaces before frameworks.

This document is the architectural baseline for v1.

## 59. Phase 2 — Approved Scope Expansion

Recorded here per AGENTS.md section 43's requirement that a scope change be explained
(why, what changes, what breaks, what tests are required) before it happens, not folded
in silently. Sections 1-58 above remain the historical v1 baseline; approved changes
and later implementation decisions are recorded explicitly in this section and the
feature notes that follow. This section governs Phase 2 and does not silently rewrite
the original v1 baseline.

### 59.1 Why

Two decisions were made together, both confirmed explicitly rather than assumed:

1. **Audience.** ChurchOverlay is no longer scoped as one specific church's internal
   tool — it's meant to be a product other churches can install and run themselves.
   Concretely, this means: it stays a **local, single-install Electron desktop app** —
   no backend, no hosting, no multi-tenant account system (a hosted/multi-tenant
   version is a fundamentally different architecture — real backend, auth, per-tenant
   data isolation — and is explicitly NOT what this section approves; it would need its
   own separate architecture review if ever pursued). What changes is genericness: a
   church name/branding step in first-run setup (today's setup screen only asks for a
   Groq API key), and no church-specific text or defaults left anywhere in UI copy or
   `package.json` metadata.
2. **Feature scope.** Three items from section 3's out-of-scope list are approved to
   move forward: a media library, service rundown & scenes, and an AI copilot. Song
   lyrics were initially considered with the media library but were later dropped
   from Phase 2 (section 60). Each feature required its own dedicated architecture
   note before its code started (section 59.3); the notes and subsequent approved
   refinements are recorded below.

### 59.2 What changes

- Sections 2-3's v1 scope lock is amended: media library, scenes,
  rundown/service planning, and "AI agent" (now understood as a broader AI copilot, not
  only the `ReferenceInterpreter` idea in `ROADMAP.md`) are no longer permanently
  out-of-scope — see the updated markers in section 3. At the time of this original
  approval, local/hybrid ASR and semantic detection remained out of scope; later,
  explicitly bounded approvals for those capabilities are recorded in sections 95,
  99, 113, 121, 124, 137, and 139. Cameras, a general branding engine, MCP, third-party
  presentation integrations, OBS stream/recording/source control, remote/cloud sync, multi-user
  networking, mobile, a cloud backend, and dynamic plugin loading remain outside the
  approved scope.
- A visual refactor (internally "Phase 0") of the existing v1 screens — operator
  dashboard, overlay, and the first-run setup screen — is approved as a single full
  pass: same screens, actions, and data, restyled. This does not touch section 2's
  scope list at all; it is exactly the kind of dashboard/overlay redesign section 57
  item 3-4 already says should be possible without touching ASR or verse validation,
  and carries no scope-change requirement on its own. Build order within that pass:
  dashboard first (highest surface area), then overlay, then the setup screen — a
  sequencing choice, not separate rounds of review.
- Original build order for the three approved features, chosen by risk and dependency:
  **media library**, then **service rundown & scenes**, then **AI copilot**. The media
  feature is self-contained and never touches the verse pipeline, so it was the
  safest first real addition. Rundown/scenes builds on having media cues to sequence
  and forces state-machine design work (section 48's pattern: named states, defined
  transitions, invalid transitions handled safely) that the AI copilot will also need.
  The AI copilot was originally sequenced last because its scope and design carried
  more risk; later approved AI slices and their limits are documented in sections 121
  and 123-126.
- Resolved product decisions for the rundown feature, to remove ambiguity before its
  architecture note was written: **live voice-detected verse display keeps running in
  the background while a rundown is active** — starting a rundown does not suspend
  automatic detection. Precedence is now resolved in section 64 and summarized in
  section 59.4.
- Resolved product decision for the media library: v1 of that feature supports
  **images and video/audio backgrounds**, not images only. Video/audio pulls in real
  complexity images alone don't (playback control, a new WS event cadence for a
  running clip) — that complexity is now in scope for this feature, not deferred to a
  later one.

### 59.3 Required architecture notes (completed)

Each feature required a short architecture note before implementation, covering module
ownership, interfaces, affected invariants, tests, and approved scope. The notes are
recorded in sections 60 and 64 for media and rundown, and sections 121 and 123-126 for
the approved AI slices. The following summarizes those original design constraints;
further expansion still requires a separate scope/design decision:

- **Media library** — the original note specified a `MediaCue` concept alongside
  `Verse`, a new WS event type (`media:show`, distinct from
  `verse:show` — AGENTS.md section 19 keeps the action registry small and adds types
  only when a real feature needs them, which this now is), and secure file handling for
  operator-selected local images/video/audio: either a scoped Electron `dialog` picker
  or a dedicated IPC channel where the main process reads the file and the renderer
  never receives a raw filesystem path (AGENTS.md section 28's secrets/renderer-
  isolation reasoning extended to arbitrary local files). The design was additive and
  required tests for import/storage, `media:show` validation, and malicious/traversal
  paths from untrusted payloads.
- **Service rundown & scenes** — the original note called for a stateful subsystem,
  implemented as a
  pre-planned sequence of scenes (verse mode, an announcement slide, a media cue,
  blank) the operator steps through, replacing today's single implicit state (verse
  showing or cleared) with an explicit state machine (named states, defined
  transitions, per section 48). New operator-only WS commands (`scene:next`,
  `scene:previous`, `scene:goto`, `rundown:load`), schema-validated the same way
  `verse:override` is. Its implemented precedence rules are specified in section 64
  and summarized in section 59.4.
- **AI copilot** — highest risk by a clear margin. The approved, implemented AI scope
  is the optional, key-gated helpers in sections 121 and 123-126, not a general-purpose
  agent. Any AI-proposed Bible reference remains an untrusted candidate and must pass
  through the validation path in section 15; proposals remain suggestions rather than
  directly controlling the overlay. Further AI capabilities require their own review.

### 59.4 Decisions and remaining questions

- **Rundown/live-detection precedence — resolved in section 64.** Live detection,
  manual override, and voice navigation take precedence over the current rundown scene.
  The scene is paused and resumes when the interrupting verse is cleared; an explicit
  rundown navigation action discards the pause and takes control. This is implemented
  and specified by the rundown state machine in section 64.
- **AI copilot — scoped in later approved notes.** The implemented scope is the
  optional, key-gated, operator-only helpers and sermon suggestions described in
  sections 121 and 123-126. They do not receive audio, bypass verse validation, or
  directly control the overlay. A free-form chat agent or additional AI capabilities
  are not approved by those notes and require a separate scope and architecture review.

## 60. Phase 2 Feature Note — Media Library

Superseded scope note: the original version of this section covered "Media Library &
Song Lyrics." Lyrics/song-text-block support is dropped from Phase 2 entirely
(confirmed explicitly) — this feature is Media Library only (images, video, audio).
`ROADMAP.md` is updated to match.

This section records the architecture note required by section 59.3 and the design
constraints used for implementation. The media library is implemented; later
hardening and implementation details are recorded in sections 74 and 112.

### 60.1 Which module owns this

A new sibling domain to `apps/server/verse/`, not an extension of it: `apps/server/media/`.
Media cues are not verses — they don't flow through hallucination-guard validation or
`VerseSource` at all. Reusing `Verse`/`VerseSource` machinery for a concept that was
never a Bible reference would violate the section 4.2 boundary ("Verse Source does not
decide whether to display a verse") by stretching what a "verse" means rather than
adding a real sibling. The Electron main process (`apps/desktop/main/index.ts`) owns
the one piece of this that must live there: the native file picker and the
copy-into-app-storage step (section 60.3) — the same place `ConfigStore` already owns
secure local persistence.

Detection is a real exception to "doesn't flow through detection" above: this feature
adds voice-triggered media (section 60.3), a second, sibling `VerseDetector`-shaped
component living in `apps/server/media/`, not in `apps/server/detector/` — it detects
media-cue names, not Bible references, and must never be confused with or merged into
`RegexDetector`.

### 60.2 New contracts

```ts
// packages/contracts/media.ts (new file)
export type MediaCueKind = "image" | "video" | "audio"

export type MediaCue = {
  kind: MediaCueKind
  id: string
  /** Also the voice-trigger phrase — section 60.3. Operator-assigned at import time. */
  title: string
}
```

`id` is a ULID assigned at import time (section 60.3) — never a filesystem path. For
`image`/`video`/`audio`, the overlay resolves `id` to a URL itself (`/media/<id>`,
section 60.3); the WS payload never carries a path or URL directly, matching how
`verse:show`'s payload carries a resolved `Verse`, not instructions for how to fetch
one.

Because v1 of this feature includes full playback transport (section 60.5 — play,
pause, seek), `video`/`audio` cues have real ongoing server-side state, unlike a
`Verse`, which is fire-and-forget. `media:show`'s payload carries that state alongside
the cue:

```ts
// packages/contracts/media.ts (new file), continued
export type MediaPlaybackState = {
  state: "playing" | "paused"
  positionMs: number
  /** Server clock reading when positionMs was true — see section 60.5's sync model. */
  asOfServerTime: number
}

export type MediaShowPayload = {
  cue: MediaCue
  /** Present only for kind "video"/"audio"; omitted for "image", which has no playback concept. */
  playback?: MediaPlaybackState
}
```

Six new WS actions, small and purpose-built per AGENTS.md section 19 — one pair for
display/clear (mirroring `verse:show`/`verse:clear`'s exact shape) plus three
operator-only transport commands that only apply to `video`/`audio` cues:

```text
media:select   (command, operator-only)  — payload: { id: string }
media:play     (command, operator-only)  — payload: null (resumes the active cue)
media:pause    (command, operator-only)  — payload: null (pauses the active cue)
media:seek     (command, operator-only)  — payload: { positionMs: number }
media:clear    (command, operator-only; also broadcast as an event, exactly
                 like verse:clear already is both)
media:show     (event, server -> viewers) — payload: MediaShowPayload
```

`media:select`/`media:seek` never carry the file itself or a raw path — only an `id`
already known to `apps/server/media/`'s library from a prior import (section 60.3), or
a plain millisecond offset. `media:play`/`media:pause`/`media:clear` are rejected if no
cue is currently active (nothing to act on) — schema-validated in `action-registry.ts`
exactly like `verse:override`'s existing pattern.

### 60.3 Voice-triggered media

Confirmed explicitly: a media cue's `title` (assigned by the operator at import time)
doubles as a spoken trigger phrase — saying it during a live service shows the cue
automatically, the same product behavior verse detection already provides for Bible
references.

**Exact-phrase match only, confirmed explicitly (not fuzzy/paraphrase matching).**
This keeps the same deterministic, syntactic-only philosophy AGENTS.md sections 12-14
already establish for `RegexDetector` — a media trigger that fires on close-but-wrong
matches is the same class of risk (a false positive shows the wrong thing at the wrong
moment) as the semantic/paraphrase-aware verse detection `ROADMAP.md` already defers as
high-risk. A new `MediaCueDetector` (`apps/server/media/media-cue-detector.ts`) checks
whether a final transcript's text contains any currently-imported cue's `title`,
case-insensitively, after the same whitespace-normalization `RegexDetector`'s own
`normalizeBookName()` already applies. No stemming, no synonym matching, no fuzzy
distance — a title that isn't said exactly is simply never triggered, which is the
correct, safe failure direction (nothing displays) rather than the unsafe one
(something wrong displays).

**Gated the same way verse detection is.** `MediaCueDetector` only ever sees
transcripts that already passed the existing transcript gate (`state: "final"` only)
— partial transcripts never reach it, mirroring invariant 1 exactly. It runs alongside
`RegexDetector` in the same `onTranscript` handler `resolveTranscriptVerses` already
lives in (AppCore, sections 22-23), not instead of it: a single sentence could
plausibly contain both a spoken verse reference and a spoken cue title, and both
should fire independently.

**One activation path, two triggers.** A detected title and an operator's
`media:select` command both funnel through the same internal "activate this cue"
function in the module from section 60.1 — the same pattern `verse:override` and a
detected verse reference already share by both calling `resolveVerse()` (section 36).
There is no separate code path for "shown by voice" versus "shown by the operator's
click"; only how activation was triggered differs.

**Uniqueness, enforced at import, not at detection time.** `MediaLibrary` rejects
importing a cue whose `title` exactly matches an existing one's — the same way a
filesystem wouldn't let two files share a path — so `MediaCueDetector` never has to
choose between two equally-valid matches. A title that happens to also be a substring
of a longer, unrelated spoken sentence still triggers; this is the same deterministic
tradeoff `RegexDetector` already accepts (syntactic matching over natural-language
understanding), not a new risk category this feature introduces.

### 60.4 File handling and the security boundary this feature actually adds

This is the one part of this feature that can genuinely violate AGENTS.md section 15
("no arbitrary filesystem paths from untrusted WS payloads") if built carelessly, so
it gets the most detail:

1. The operator picks a file via Electron's own `dialog.showOpenDialog`, invoked from
   the main process only (a new IPC handler, e.g. `pick-media-file`, following the
   existing `complete-setup` pattern — the renderer asks, the main process does the
   filesystem-touching work, the renderer gets back an opaque result).
2. The main process copies the selected file into a dedicated, app-owned directory
   under `app.getPath("userData")` (e.g. `.../ChurchOverlay/media/`), naming it by a
   freshly generated ULID plus its original extension. The original path the operator
   picked is never retained or sent anywhere past this step.
3. A new `MediaLibrary` class (`apps/server/media/media-library.ts`) tracks imported
   cues (id -> kind, title, stored filename) and is the only component that turns an
   `id` back into a real file. `resolve(id): MediaCue | null` — returns `null` for any
   unknown id, exactly like `VerseIndex.exists()` returns false for an unknown
   reference, never throwing or leaking a path.
4. `StaticServer` gains one new capability: serving files from `MediaLibrary`'s
   directory under a fixed prefix (`/media/<id>`), resolving `id` through
   `MediaLibrary.resolve()` first — never joining the request path onto the directory
   directly the way its existing `rootDir` serving does. An unknown or malformed id is
   a 404, the same failure shape as any other not-found request; there is no path in
   the request that can ever reach outside the media directory, because no part of the
   request is ever used as a path.
5. Import-time validation: an explicit extension/type allowlist (images:
   `.jpg`/`.jpeg`/`.png`/`.webp`; video: `.mp4`/`.webm`; audio: `.mp3`/`.wav`/`.m4a`),
   matching `FreeApiSource`'s own precedent of validating rather than trusting input
   shape. The threat model here is narrower than an external API response, though:
   the file comes from the operator's own disk via a trusted native OS dialog, not
   from an untrusted network response or a WS payload — the allowlist exists to reject
   obvious mistakes and keep the overlay's `<img>`/`<video>`/`<audio>` handling
   predictable, not to defend against a malicious file the operator deliberately chose
   to import on their own machine.

### 60.5 Playback transport and the sync model

Confirmed explicitly (this was flagged as a genuine architectural fork, not decided
silently, per AGENTS.md section 61): v1 of this feature needs full transport — play,
pause, and seek/scrub, not just show-from-start/clear. That's real additional
complexity, concentrated entirely in one place: the server must hold authoritative
playback state per active cue, because unlike a `Verse`, "currently playing a video at
position X" is ongoing state a newly-connecting or reconnecting viewer needs to catch
up to, not a one-shot event.

**The server is the single source of truth for playback state**, tracked in the same
module that owns `MediaLibrary` (section 60.1). Every operator transport command
(`media:select`/`media:play`/`media:pause`/`media:seek`) updates that server-side state
and immediately re-broadcasts a fresh `media:show` with it — there is no client-side
authority anywhere, including the operator dashboard's own preview.

**Position sync uses a timestamp-and-recompute model, not a running server clock
broadcast continuously.** Every `media:show` carries `positionMs` plus
`asOfServerTime` (the server's own `Date.now()` when that position was true). A
receiving client — the overlay, or the dashboard's own transport UI — computes the
actual position on arrival:

```text
if playback.state === "playing":
  actualPositionMs = playback.positionMs + (Date.now() - playback.asOfServerTime)
else: // "paused"
  actualPositionMs = playback.positionMs
```

This is deliberately simpler than a general media-sync protocol (buffering
acknowledgements, round-trip-time compensation, adaptive drift correction) because
ARCHITECTURE.md section 49's own security model already constrains the real topology:
the WS server binds to `127.0.0.1` only — every client is the same machine. Network
latency between the server and its own overlay/dashboard is negligible in practice, so
a single timestamp-and-recompute step is sufficient; building anything more elaborate
would be solving a distributed-systems problem this app's actual deployment doesn't
have (AGENTS.md section 41: no premature frameworks).

**Reconnect/late-join sync, without giving the overlay a way to ask for one.**
Invariant 8 (section 47) forbids the overlay issuing application commands at all —
adding a "what's currently playing?" query from the viewer would mean adding an
inbound message type for a role that is supposed to never send one, eroding that
invariant for this feature's convenience. Instead: `ChurchOverlayWsServer`'s existing
connection handler (`apps/server/ws/server.ts`) gains one small addition — when a
**viewer** connection opens and a media cue is currently active, the server
immediately sends that one connection a `media:show` with freshly recomputed
`positionMs`/`asOfServerTime`, exactly as if it had just been broadcast. Purely a
server-initiated push on a connection event, not a new inbound capability for viewers.

This same reconnect gap already exists, unaddressed, for `verse:show` (a viewer that
reconnects mid-verse sees nothing until the next detection or clear) — out of scope
for this note to fix, since it wasn't asked for here, but worth flagging as a possible
follow-up consistency improvement once this pattern exists for media.

### 60.6 New correctness invariants this feature adds

Alongside section 47's twelve existing invariants — this feature does touch one
extension of them now (voice-triggered media, section 60.3), so it is no longer true
that it "never goes near detection"; it deliberately mirrors invariant 1 rather than
bypassing it:

Invariant 13
`MediaCueDetector` never sees a partial transcript — only transcripts that already
passed the same transcript gate `RegexDetector` does (`state: "final"` only). This
mirrors invariant 1 exactly, applied to the new detector rather than a new invariant
about a different concern.

Invariant 14
The overlay never loads a file the operator did not import through `MediaLibrary` —
every media URL it ever requests is `/media/<id>`, where `id` came from a `media:show`
broadcast the server itself sent, never from a value the overlay renderer constructs.

Invariant 15
Playback state is authoritative on the server only. No client — overlay or dashboard —
ever advances, computes, or persists `positionMs` on its own initiative; it only ever
recomputes the current position from the most recent `media:show` it received, per
section 60.5's formula. Two clients (the dashboard's own preview and the real overlay)
must never be able to drift into disagreement about what's currently on air, because
neither one owns the state — the server does.

Invariant 16
`media:play`/`media:pause`/`media:seek` never reach the overlay's inbound side at all
— the overlay's role (`viewer`) has an empty `allowedSenders` for every media action,
exactly as it already does for every existing command, per invariant 8.

### 60.7 Tests required

- `MediaLibrary` unit tests: import assigns a fresh ULID, rejects a disallowed
  extension, rejects a duplicate title, `resolve()` returns `null` for an unknown id
  (not a throw).
- `MediaCueDetector` unit tests, mirroring `regex-detector.test.ts`'s style: an exact
  (case-insensitive) title match triggers, a close-but-not-exact phrase does not, a
  transcript containing both a verse reference and a cue title triggers both
  independently, and — mirroring `transcript-gate.test.ts` — a `state: "partial"`
  transcript is never even passed to it.
- `StaticServer`'s new `/media/<id>` route: serves an imported file correctly, 404s an
  unknown id, and — mirroring the existing directory-traversal test's own lesson about
  `fetch()` normalizing `../` client-side — a raw `node:http` request confirming a
  crafted id can never resolve outside the media directory.
- `action-registry.test.ts`: `media:select`/`media:play`/`media:pause`/`media:seek`
  schema validation and operator-only role checks, and `media:clear`'s dual
  command/event shape, mirroring the existing `verse:clear` tests exactly.
- Playback state-machine unit tests (the new module from section 60.1): `play` after
  `pause` resumes from the paused `positionMs`, not from 0; `seek` while paused stays
  paused at the new position; `seek` while playing keeps playing from the new position;
  `play`/`pause`/`seek`/`clear` with no active cue are rejected, not silently ignored.
- The timestamp-and-recompute formula (section 60.5) as an isolated, injectable-clock
  unit test: given a known `asOfServerTime`/`positionMs`/`state` and a known "now",
  the computed `actualPositionMs` matches by hand-calculation — the same style already
  used for `generateUlid`'s known-value test.
- One integration test through the real wiring (mirroring `app-core.test.ts`'s
  pattern): a `media:select` command with a real imported id broadcasts `media:show`
  with `state: "playing"` and `positionMs: 0`; a subsequent `media:pause` broadcasts an
  updated `media:show` with `state: "paused"` and a recomputed `positionMs`; a viewer
  that connects *after* a cue is already active immediately receives a `media:show`
  sync event without sending anything itself (section 60.5's reconnect behavior); an
  unknown id in `media:select` broadcasts nothing.

### 60.8 Confirms this is approved scope

Media library is the first item in `ROADMAP.md`'s Phase 2 section, approved in section
59. Lyrics/song-text-block support, originally planned alongside it, is dropped from
Phase 2 entirely (confirmed explicitly, section 60) — this feature is images/video/audio
only. Also confirmed and folded into this note: full playback transport for
video/audio (section 60.5, confirmed explicitly as a genuine architectural decision,
not assumed) and voice-triggered media by exact title match (section 60.3, likewise
confirmed explicitly). This note specifies how to build exactly what was approved: it
does not add anything beyond that (no multi-cue queueing, no crossfade/transition
effects between cues, no fuzzy/paraphrase title matching, no remote/networked sync
beyond the single local machine section 60.5's model already assumes), and any of
those would be a further scope question, not something this note has quietly folded
in.

## 61. Phase 2 Feature Note — Voice-Driven Verse Navigation

A dedicated architecture note, following the same AGENTS.md section 56 checklist as
section 60. This was raised mid-session as an addition to v1's existing explicit
Bible-reference detection, not part of the original three Phase 2 items in section
59 — it extends the *existing, already-shipped* verse pipeline rather than
introducing a new domain, so it is scoped and confirmed here rather than folded
retroactively into section 59's original approval. Implementation status:
**implemented and tested**.

### 61.1 What was confirmed, explicitly

Four command categories, confirmed by name: next/previous verse, next/previous
chapter, cancel/clear by voice, and jump-to-a-named-book-and-chapter (e.g. "go to
Romans chapter 8" — a bare book+chapter with no verse number, which
`RegexDetector`'s existing pattern does not match today since it requires a
`chapter:verse` colon form). Phrase recognition uses **a small, fixed set of
synonyms per command** (confirmed explicitly, not exact-single-phrase-only and not
fuzzy/semantic matching — see section 61.3). Voice control is scoped to navigation,
clearing, and the media voice-trigger from section 60.3 — **not** microphone
start/stop, which stays a manual dashboard action (confirmed explicitly; also
inherently circular, since the mic must already be listening for any voice command
to be heard at all).

### 61.2 Which module owns this, and why it is NOT `VerseDetector`

`VerseDetector.detect(text): VerseReference[]` is a pure function of the transcript
text alone (section 12) — it has no access to, and needs none, because an explicit
reference like "John 3:16" is fully self-contained. "Next verse" is not: resolving it
requires knowing what is *currently displayed*, which is state, not text. Forcing
navigation through the `VerseDetector` interface would mean either smuggling state
into a seam explicitly documented as stateless, or having every `VerseDetector`
implementation suddenly need a state dependency it was never designed for. Instead,
this is a new pair of components, split the same way detection and resolution are
already split for ordinary references:

- `NavigationCommandDetector` (`apps/server/detector/navigation-command-detector.ts`,
  sibling to `RegexDetector`) — a pure, stateless function of text, exactly like
  `VerseDetector`. It recognizes command phrases and outputs *what was asked for*,
  never a resolved reference.
- `resolveNavigationCommand()` (`apps/server/verse/resolve-navigation-command.ts`,
  sibling to `resolve-verse.ts`) — takes a detected command plus the current
  position (section 61.4) and computes the target `VerseReference` (or a clear),
  using the exact same `BOOK_CATALOG` data `KnownValidVerseIndex` already uses.

Per ARCHITECTURE.md section 50, v1 shipped with exactly four extension seams. Phase
2 is an explicit, approved amendment to v1's scope (section 59) and both this
feature and section 60's `MediaCueDetector` add further seam-shaped components
beyond that original count — expected and fine for approved Phase 2 work, not a
quiet violation of section 50's "exactly four," which describes v1 as shipped, not a
permanent ceiling on the whole project.

```ts
// packages/contracts/verse.ts, extended
export type NavigationCommand =
  | { kind: "next-verse" }
  | { kind: "previous-verse" }
  | { kind: "next-chapter" }
  | { kind: "previous-chapter" }
  | { kind: "goto-chapter"; book: string; chapter: number }
  | { kind: "cancel" }

export interface NavigationCommandDetector {
  detect(text: string): NavigationCommand[]
}
```

### 61.3 Phrase recognition — the confirmed synonym-list approach

Each command maps to a small, explicit, hand-written list of accepted phrases —
still fully deterministic (no stemming, no fuzzy distance, no semantic matching;
same philosophy as section 60.3's exact-title matching, just one list per command
instead of one phrase per media cue):

```text
next-verse:       "next verse", "next"
previous-verse:   "previous verse", "go back", "previous"
next-chapter:     "next chapter"
previous-chapter: "previous chapter"
cancel:           "cancel", "clear", "clear the screen"
goto-chapter:     pattern-matched, not a fixed list — "<book> chapter <number>"
                  (e.g. "go to Romans chapter 8"), reusing RegexDetector's own
                  book-name capture group but requiring the literal word "chapter"
                  and NO trailing ":<verse>" (that form is already
                  RegexDetector's territory and must not double-fire here)
```

Short, common words as synonyms ("next", "previous", "clear") carry real false-
positive risk in ordinary speech ("clear" said in an unrelated sentence, "next" as
in "the next thing I want to say"). This is an accepted, explicit tradeoff of the
confirmed synonym-list approach, not an oversight — mitigated, not eliminated, by
requiring these short synonyms to be the transcript's *entire* trimmed text (a
one- or two-word utterance) rather than matching them as a substring anywhere in a
longer sentence. The longer, more specific phrases ("next verse", "clear the
screen") match as a substring like section 60.3's title matching does, since they
carry enough specificity on their own.

### 61.4 Current-position state and boundary rules

**Server-authoritative, in-memory, updated by every verse display — however it was
triggered.** `AppCore` (sections 22-23) already broadcasts every `verse:show`; it
gains one small addition: after broadcasting, record `{ book, chapter, verse }` as
the current position. This applies uniformly whether the verse came from detection,
a manual `verse:override`, or navigation itself — "next verse" after an operator's
manual override continues from wherever the operator pointed, which is the least
surprising behavior (section 61's own "least surprising, documented" default,
AGENTS.md section 61). `verse:clear` (however triggered) resets it to `null`.

**Boundary rollover uses `BOOK_CATALOG`'s existing order and chapter/verse-count
data** (`apps/server/verse/book-catalog.ts`) — the same dataset `KnownValidVerseIndex`
already validates against, so no new dataset is introduced:

```text
next-verse:       verse+1 if within the current chapter's verse count;
                  else chapter+1, verse 1, if another chapter remains in the book;
                  else the next book in BOOK_CATALOG's order, chapter 1, verse 1;
                  else (Revelation 22:21) no-op.
previous-verse:   mirrors next-verse backward; no-op before Genesis 1:1.
next-chapter:     chapter+1, verse 1, within the book; else next book, chapter 1,
                  verse 1; else no-op at the last book's last chapter.
previous-chapter: chapter-1, verse 1, within the book; else the previous book's
                  LAST chapter, verse 1; else no-op before Genesis chapter 1.
goto-chapter:     the named book's given chapter, verse 1.
```

A "no-op" broadcasts nothing and changes nothing, logged at info level (AGENTS.md
section 25: never silently drop without a trace) — the correct failure direction is
nothing happening, not something incorrect appearing, exactly the same principle
`MediaCueDetector`'s exact-match-only design (section 60.3) already applies.

**Every computed reference is still validated through `KnownValidVerseIndex.exists()`
before display — never skipped, even though it was computed from the same
catalog.** This is not redundant defensiveness: it is the same "never bypass the
hallucination guard for any code path that produces a `VerseReference`" rule
invariant 7 already establishes for every other path, applied consistently to a new
one, rather than a special case that gets to skip it because "we computed it
ourselves."

### 61.5 What this note deliberately leaves open

**Media/verse overlay precedence is not resolved here.** If a media cue (section 60)
is currently showing and a voice-navigated (or detected, or overridden) verse fires,
which one the overlay actually displays is not decided by this note — the same class
of "what's currently on air when two things want the screen" question section 59.4
already deferred for rundown/scenes. Out of scope for this note to invent; flagged
for a follow-up decision once both features exist side by side, not blocking this
one (navigation only needs to track "what verse reference is current," which is
well-defined independent of whatever else the overlay might also be showing).

### 61.6 New correctness invariants this feature adds

Invariant 17
Navigation commands never bypass `KnownValidVerseIndex.exists()`. A computed
reference that fails existence validation (which should not happen given
`BOOK_CATALOG`-derived computation, but is never assumed) broadcasts nothing, exactly
like an invalid detected or overridden reference does today.

Invariant 18
`NavigationCommandDetector` only ever sees final transcripts, mirroring invariant 1
and invariant 13 (section 60.6) — partial transcripts never trigger navigation.

Invariant 19
Current-position state is server-authoritative only, mirroring invariant 15's
playback-state rule for the same reason: no client computes or persists "what verse
is current" itself, it only ever reflects the most recent `verse:show`/`verse:clear`
it received.

### 61.7 Tests required

- `NavigationCommandDetector` unit tests: each fixed synonym triggers its command;
  a short synonym ("next", "clear") embedded inside an unrelated longer sentence does
  NOT trigger (the whole-utterance requirement from section 61.3); the longer
  phrases DO trigger as a substring; `goto-chapter` parses "Romans chapter 8"
  correctly and does not fire on "Romans 8:16" (RegexDetector's own territory).
- `resolveNavigationCommand()` unit tests, using real `BOOK_CATALOG` data: next/
  previous verse within a chapter; rollover at a chapter boundary; rollover at a
  book boundary; no-op at Genesis 1:1 and at Revelation's last verse; next/previous
  chapter with and without a book-boundary crossing; `goto-chapter` for a valid
  book/chapter and for an invalid one (existing `KnownValidVerseIndex` behavior,
  reused, not reimplemented).
- `AppCore`-level integration test (mirroring `app-core.test.ts`): a detected verse
  followed by a spoken "next verse" broadcasts the correct following verse; "cancel"
  after a shown verse broadcasts `verse:clear`; "next verse" with no prior verse
  shown broadcasts nothing.

### 61.8 Confirms this is approved scope

Confirmed explicitly, mid-session, as an extension of the already-shipped verse
pipeline: all four navigation categories in section 61.1, the synonym-list phrase
matching approach in section 61.3, and the explicit exclusion of mic start/stop from
voice control. This note does not decide media/verse overlay precedence (section
61.5) — that remains open for a future decision, not assumed here.

## 62. Phase 2 Feature Note — NDI Output

A dedicated architecture note, following the same AGENTS.md section 56 checklist as
sections 60-61. Raised mid-session as a new capability, not part of the original three
Phase 2 items in section 59 or media library/voice navigation above. The optional
transport is now implemented behind a native-module availability gate; the remaining
SDK redistribution-license review is a release gate, not a reason to weaken the
fallback behavior or block development of the adapter.

### 62.1 What problem this solves, and why it's a real architectural decision

OBS's Browser Source (already built, section 33) already gets the overlay into OBS.
NDI output is a genuinely different transport, not a replacement: it broadcasts the
overlay as a discovered network video source any NDI-compatible receiver can pick up
— OBS via its own NDI plugin, but also vision mixers, other computers on the same
network, or software that has no Browser Source concept at all. This is a real,
legitimate broadcast-production use case, not a redundant alternative to what already
works — but it is genuinely new architecture, not a UI change: it requires rendering
the overlay to actual video frames and requires a native, non-JavaScript dependency,
neither of which any existing seam does.

### 62.2 Which module owns this, and how it reuses what already exists

A new sibling domain, `apps/desktop/main/ndi-output.ts` — main-process-only, since
frame capture requires a real (if offscreen) Chromium renderer, which only the main
process can create (ARCHITECTURE.md section 6.1). It does NOT duplicate the overlay's
HTML/CSS/JS or reimplement rendering: it loads the exact same page StaticServer
already serves to OBS (`apps/overlay/public/index.html`), in an Electron `BrowserWindow`
constructed with `webPreferences: { offscreen: true }` — Electron's own offscreen
rendering feature, built on the same Chromium already embedded in the app, capturing
each rendered frame via the window's `paint` event. No second rendering engine, no
screenshot-polling hack: this is the same overlay, the same code, rendered to a pixel
buffer instead of a visible window.

Each captured frame is handed to the optional native dependency (section 62.3) for NDI
transmission. A bounded one-frame pending slot prevents slow native sends from
creating an unbounded memory queue. This keeps `apps/overlay/public/` completely unaware that NDI exists —
it has no idea whether it's being viewed by OBS's Browser Source, the overlay preview
window, or this offscreen NDI renderer, matching section 57's "the overlay can be
changed without modifying [transport]" success criterion extended to a new transport.

### 62.3 The new dependency — evaluated, not assumed (AGENTS.md section 40)

NDI is a proprietary protocol (Vizrt/NewTek) with no standard-library or pure-JS
implementation possible — a native dependency is unavoidable, unlike most of this
codebase's deliberate zero-dependency stance. The original `grandiose` package is
stale: npm reports version 0.0.4, released in 2018. The current candidate is the
maintained `@stagetimerio/grandiose` fork (0.2.0, Apache-2.0), whose documentation
describes Windows/macOS/Linux support, automatic NDI SDK download, Electron rebuild,
and asar-unpack requirements. Before this is implemented, three things must still be
verified against the maintained fork and NDI's current real terms — not assumed or
fabricated here:

1. **Licensing and redistribution.** What NDI's SDK license actually requires of an
   app that bundles/uses it (branding requirements, redistribution terms, whether the
   free tier is sufficient or "NDI Advanced" licensing is needed for this use case).
2. **Platform/prebuild coverage.** Whether the maintained fork ships compatible
   prebuilt binaries for
   every platform this app targets (Windows/macOS/Linux), or whether some platforms
   would require a native build toolchain at install time — a real
   "might not install cleanly on every machine" risk to know about upfront, not
   discover from a user's failed install.
3. **Maintenance status.** Whether the maintained fork remains actively maintained against
   current Node/Electron ABI versions, given Electron's own Node version can be newer
   than what a native addon's prebuilds were built against.

### 62.4 Fail-safe behavior (ARCHITECTURE.md section 4.5)

NDI output is strictly additive and non-blocking: if the native module fails to
load (missing prebuild, unsupported platform, NDI runtime not installed on the
machine), the application logs the failure and simply does not offer NDI output —
Browser Source and the overlay preview window continue working exactly as they do
today, unaffected. NDI is never a required dependency for the app to start; it is an
optional capability that degrades to "unavailable," never a startup failure.

### 62.5 Open questions this note does not resolve

- **Section 62.3's licensing and packaging gates** — package metadata and the README
  confirm a maintained fork and document Electron packaging steps, but they do not
  establish that the NDI SDK runtime license permits every intended redistribution
  model. A license review and a tested Electron packaging proof on each supported
  platform are still required before code is written.
- **Frame rate / send cadence.** The overlay is mostly static text with occasional
  updates, not continuous motion video — whether to send a continuous fixed-rate frame
  stream (what most NDI receivers expect) or something smarter tied to actual
  `verse:show`/`media:show` events is an implementation decision for whoever writes
  the actual capture loop, not decided here.
- **Operator control surface.** Whether NDI output is always-on once configured, or
  has its own start/stop control in the dashboard (mirroring the mic's own
  start/stop) is not decided here.

### 62.6 Confirms this is approved scope

Confirmed explicitly, mid-session: NDI output is added to `ROADMAP.md`'s Phase 2
section and is implemented as an optional transport. Its native dependency is
loaded dynamically, startup continues when it is missing, Browser Source remains
the fallback, and the remaining licensing/package proof is tracked as a release
gate rather than silently assumed.

## 63. Phase 2 Feature Note — Bilingual Display & French Localization

A dedicated architecture note, following the same AGENTS.md section 56 checklist as
sections 60-62. Raised mid-session: the app's real target audience is a French-
speaking church, not an English-speaking one. This is two related but distinct
changes, both confirmed explicitly rather than assumed:

1. **Verse content** can display in English only, French only, or both at once
   (bilingual, French prioritized/larger).
2. **The app's own interface** (dashboard, setup screen) is translated to French,
   with a language switch — not just the verse content.

Implementation status: **implemented**. The source adapters, bilingual composition,
configuration persistence, live dashboard/voice switching, French UI dictionary, and
the required test coverage described below are present in the repository. This note
remains the authoritative design record; section 83 records the current
implementation-to-architecture audit.

### 63.1 The French Bible source — verified live, not assumed

`api.getbible.net` (a real, live, free, no-API-key-required service — verified
directly, matching this project's existing practice of confirming external API shapes
before writing code against them, not assuming them) serves `ls1910`, Louis Segond
(1910) — the standard French Protestant translation, functionally analogous to KJV's
role for English-speaking Protestants. Its endpoint shape, confirmed by a real
request: `GET https://api.getbible.net/v2/ls1910/{book_nr}/{chapter}.json` returns a
whole chapter, `{ ..., verses: [{ chapter, verse, name, text }, ...] }`; the specific
verse is found by filtering that array. Errors are RFC 9457 `problem+json`.
Rate limits (50 req/s sustained, ~100k/hour) are far beyond a single church's live
service traffic — no bearer token needed for this use case.

`book_nr` uses standard canonical numbering (Genesis=1 ... Revelation=66) — verified
directly against `BOOK_CATALOG`'s own array order (`apps/server/verse/book-catalog.ts`)
rather than assumed: John is `book_nr` 43 there and index 42 (0-based) in
`BOOK_CATALOG`, Matthew is 40, Genesis is 1, Revelation is 66 — an exact match. A new
`GetBibleVerseSource` (`apps/server/verse/get-bible-verse-source.ts`, sibling to
`FreeApiSource`) computes `book_nr` as `BOOK_CATALOG.findIndex(...) + 1`, matching
`FreeApiSource`'s own established pattern: an HTTP 404 or a verse number genuinely
absent from the chapter's `verses` array resolves `null` (confirmed not found); a
network error, non-2xx status, or malformed body throws (a real service failure,
distinguishable by the circuit breaker exactly as section 21 already requires).

**A real risk this note flags rather than silently ignores: versification can differ
between translations.** `ls1910`'s own metadata describes "Segond versification" —
some books (Psalms numbering is the classic example across Bible translation
traditions generally) can split or number verses slightly differently than the
English versification `KnownValidVerseIndex` validates against. A reference confirmed
to exist in English is not guaranteed to have an exact same-numbered match in the
French source. This is treated as an ordinary "confirmed not found" for that source
specifically (resolves `null`, not a thrown error) — section 63.3's bilingual
resolution already tolerates one language resolving and the other not.

### 63.2 Display mode as a `VerseSource` capability, not a new WS action

Confirmed explicitly: the mode setting (English / French / Bilingual) has a
setup-time default AND a live dashboard toggle. The key design decision: **this
never needs a new WS action or protocol change at all.** `verse:show`'s payload is
still just a `Verse` — the overlay does not need to know a "mode" exists; it reacts
to whatever shape of `Verse` it actually receives (section 63.4).

```ts
// packages/contracts/verse.ts, extended
export type DisplayMode = "english" | "french" | "bilingual"
```

A new `LocalizedVerseSource` (`apps/server/verse/localized-verse-source.ts`)
implements the existing `VerseSource` interface — no change to `VerseSource` itself,
`resolveVerse()`, `resolveTranscriptVerses()`, or `AppCore`'s `source` dependency at
all, matching section 57's own success criterion ("a new verse source can be added
without modifying the detector") extended to "without modifying anything downstream
of it either":

```ts
export class LocalizedVerseSource implements VerseSource {
  private mode: DisplayMode
  constructor(
    private readonly english: VerseSource,
    private readonly french: VerseSource,
    initialMode: DisplayMode
  ) { this.mode = initialMode }

  setMode(mode: DisplayMode): void { this.mode = mode }
  getMode(): DisplayMode { return this.mode }

  async getVerse(reference: VerseReference): Promise<Verse | null> {
    if (this.mode === "english") return this.english.getVerse(reference)
    if (this.mode === "french") return this.french.getVerse(reference)
    const [fr, en] = await Promise.all([
      this.french.getVerse(reference),
      this.english.getVerse(reference),
    ])
    if (!fr) return null // French is primary in bilingual mode; if it's not found, there's nothing to show
    return en ? { ...fr, secondary: { text: en.text, translation: en.translation, source: en.source } } : fr
  }
}
```

`setMode`/`getMode` are additions beyond the `VerseSource` interface, the same
documented pattern `GroqProvider.onError` already uses for `AsrProvider` (an optional
capability a specific implementation offers, not a change to the shared interface).
The Electron main process constructs one `LocalizedVerseSource` and injects it as
`AppCore`'s `source` — `AppCore` itself needs zero changes to its resolution logic.

**The live toggle goes through IPC, not WS.** Changing the mode is an operator
configuration action with no reason to round-trip through the WS server: a new
`set-display-mode` IPC handler (main process) updates `ConfigStore` (so the choice
persists as the new default) and calls the live `LocalizedVerseSource.setMode()`
directly, since main process already holds that reference. `get-startup-status`'s
response gains a `displayMode` field so the dashboard can initialize its toggle
control correctly on load.

### 63.3 Data model: `Verse` gains an optional `secondary` field

```ts
// packages/contracts/verse.ts, Verse extended
export type Verse = {
  reference: VerseReference
  text: string
  translation: string
  source: string
  secondary?: {
    text: string
    translation: string
    source: string
  }
}
```

Additive and backward-compatible (AGENTS.md section 43's own required framing:
why/what changes/what breaks/tests) — `text`/`translation`/`reference` keep meaning
exactly what they already do everywhere in the codebase; every existing consumer that
only reads those fields is unaffected. `secondary` is populated only in bilingual
mode. In bilingual mode, the top-level fields carry **French** (primary/prioritized,
confirmed explicitly) and `secondary` carries English — matching section 63.4's
"French larger, on top" layout exactly, since the overlay renders top-level fields as
the primary block.

### 63.4 Overlay rendering: stacked, French primary, auto-shrink extended to two blocks

Confirmed explicitly: stacked layout, French (top-level `Verse` fields) above in the
existing primary verse-text styling, English (`secondary`, when present) below in a
visually secondary treatment (smaller, per section 63.3's own field-priority choice).
`apps/overlay/public/overlay.js`'s existing `fitVerseText()` (added for long-verse
auto-shrink) is extended to measure the COMBINED card height across both text
blocks when `secondary` is present, not just the primary block — the same safe-
shrink-until-it-fits algorithm, just accounting for more content. A single-language
`Verse` (no `secondary`) renders exactly as it already does today — zero visual
change for English-only or French-only mode.

### 63.5 UI localization (i18n) — full dashboard and setup screen

Confirmed explicitly: not just verse-language settings — the operator dashboard and
setup screen's own interface text is translated to French, with a language switch,
English still available. No new dependency (AGENTS.md section 40): a small,
dependency-free key-based lookup, matching this codebase's existing "no build step"
plain-JS renderer files.

- `apps/desktop/renderer/i18n.js` (new): two flat dictionaries (`en`, `fr`) keyed by
  short dot-path strings (e.g. `"mic.title"`), a `t(key)` lookup, and
  `applyTranslations()` which walks every element carrying a `data-i18n="key"`
  attribute and sets its text content. The same pass also translates
  `data-i18n-placeholder`, `data-i18n-aria-label`, and `data-i18n-title` attributes,
  so French mode does not leave accessibility names and tooltips in English — the
  same "plain browser JS, no build step" convention `dashboard.js`/`overlay.js`
  already use.
- `apps/desktop/renderer/index.html` markup gains `data-i18n` attributes on every
  user-facing string (labels, headings, button text, setup-screen copy); strings
  `dashboard.js` generates dynamically (activity-log lines, status text) call `t()`
  directly rather than hardcoding English.
- The chosen UI language persists via `ConfigStore` (a new `uiLanguage` field,
  alongside `displayMode`) — set at setup time, changeable via a header toggle the
  same way `displayMode` has one, both following the identical setup-default +
  live-toggle pattern from section 63.2.
- This is a real, large amount of mechanical translation work (every string in the
  dashboard and setup screen), not a small addition — sized accordingly as its own
  implementation slice, separate from the verse-bilingual work in sections 63.1-63.4.

### 63.6 What this note does not decide

- **Exact French UI copy.** Translating every string accurately is implementation
  work, not an architectural decision — this note establishes the mechanism
  (`data-i18n` + a lookup table), not the actual French text.
- **Whether other languages beyond English/French are ever added.** The `i18n.js`
  dictionary structure accommodates more languages trivially (another top-level key),
  but nothing beyond English/French is in scope here — AGENTS.md section 58's
  "don't invent requirements" applies to speculative additional languages nothing has
  asked for.

### 63.7 Confirms this is approved scope

Confirmed explicitly, mid-session: bilingual verse display (English/French/Bilingual
modes, French prioritized in bilingual mode, both a setup default and a live
dashboard toggle) and full UI localization to French with a language switch. Verified
against a real, live API (`api.getbible.net`/`ls1910`) rather than assumed, and
against `BOOK_CATALOG`'s actual book-numbering order rather than assumed. The
versification-mismatch risk (section 63.1) is flagged, not silently ignored — treated
as an ordinary per-language "not found" case the existing bilingual-resolution design
already tolerates gracefully.

## 64. Phase 2 Feature Note — Service Rundown & Scenes

A dedicated architecture note, following the same AGENTS.md section 56 checklist as
sections 60-63. Implementation status: **implemented in memory**, with dashboard
authoring and live stepping wired. Cross-restart rundown persistence remains
explicitly deferred. This section settles the one open question section 59.4
explicitly deferred: rundown/live-detection precedence.

### 64.1 What this feature is

A rundown is an ordered, pre-planned list of **scenes** an operator steps through
during a service — replacing today's single implicit state (a verse showing, or
nothing) with an explicit state machine (named states, defined transitions, per
section 48). A scene is one of:

```ts
// packages/contracts/rundown.ts (new)
export type RundownScene =
  | { readonly kind: "verse"; readonly reference: VerseReference }
  | { readonly kind: "media"; readonly mediaCueId: string }
  | { readonly kind: "announcement"; readonly title: string; readonly body: string }
  | { readonly kind: "blank" }

export interface Rundown {
  readonly id: string
  readonly title: string
  readonly scenes: readonly RundownScene[]
}
```

An "announcement" scene is a new, minimal kind of content — plain title+body text
overlaid the same way a verse card is today — not a general slide/layout editor; that
would be a materially bigger feature nothing has asked for (AGENTS.md section 39).
(This was later built anyway, deliberately, as its own reviewed scope change — see
section 66.)

### 64.2 Resolved: rundown/live-detection precedence (closes section 59.4)

**Confirmed explicitly: live detection always wins.** A live-detected verse (or a
manual `verse:override`, or voice navigation from section 61 — anything that already
goes through `resolveVerse()`'s hallucination-guard pipeline) always overlays
immediately, regardless of what scene the rundown currently has on air. This matches
the app's original core value proposition (hands-free live scripture display) —
a rundown plans *ahead of time* what to show between moments of live speech, it does
not get to suppress live speech once it happens.

**How control returns afterward — the resolved transition model:**

- Showing a live/overridden/navigated verse while a rundown scene is on air does not
  move the rundown's cursor. The scene that was on air is remembered as **paused**,
  not replaced or lost.
- When the interrupting verse is subsequently cleared (`verse:clear`, from any
  trigger — manual, voice "cancel", or a caller clearing it programmatically) **and**
  a scene was paused, the overlay automatically resumes showing that paused scene —
  the interruption ending is what hands control back, not a separate operator action.
  This is the least-surprising behavior (AGENTS.md section 61): an operator who
  didn't touch the rundown expects it to still be where they left it once the verse
  is gone.
- An explicit rundown action during an interrupt (`scene:next`, `scene:previous`,
  `scene:goto`) is a deliberate operator override and always wins immediately: it
  clears the interrupting verse, discards the "paused scene" (the operator just
  changed their mind about what should be showing), and moves the cursor as
  requested. This mirrors the existing precedent that a manual `verse:override`
  already takes priority as a deliberate operator action.
- If no rundown is loaded at all, behavior is completely unchanged from today —
  this feature only introduces new states when a rundown is actually active.

### 64.3 State machine

```text
states:
  no-rundown         — unchanged v1/Phase 2 behavior; no rundown loaded
  scene-active       — a rundown is loaded; scenes[cursor] is what the overlay shows
  verse-interrupt    — a live/overridden/navigated verse is showing; the rundown
                       (if any) has a paused scene remembered underneath it

transitions:
  no-rundown          --rundown:load-->             scene-active (cursor 0)
  scene-active        --scene:next/previous/goto-->  scene-active (new cursor)
  scene-active        --verse detected/overridden/navigated-->
                                                      verse-interrupt (remembers paused = cursor)
  verse-interrupt     --verse:clear-->               scene-active (cursor = paused), or
                                                      no-rundown if paused was never set
                                                      (interrupt happened with no rundown loaded)
  verse-interrupt     --scene:next/previous/goto-->  scene-active (new cursor, interrupt discarded)
  scene-active/verse-interrupt --rundown:load-->     scene-active (new rundown, cursor 0,
                                                      any interrupt/pause discarded)
```

A "no-op" (e.g. `scene:next` past the rundown's last scene) broadcasts nothing and
changes nothing, logged at info level — the same failure direction section 61.4
already establishes for navigation boundaries, applied consistently here.

### 64.4 Server ownership and WS surface

**Server-authoritative, in-memory** — a new `RundownController`
(`apps/server/rundown/rundown-controller.ts`), owned by `AppCore` alongside
`MediaPlaybackController` and the navigation/current-position state, not a new
top-level seam (same "approved Phase 2 growth beyond v1's four seams" reasoning as
sections 60.2 and 61.2). New operator-only WS commands, schema-validated the same way
`verse:override` and the media commands already are:

```text
rundown:load    { rundown: Rundown }         -- operator-only, loads and activates
scene:next      {}                            -- operator-only
scene:previous  {}                            -- operator-only
scene:goto      { index: number }             -- operator-only
```

Broadcast events mirror the existing `verse:show`/`media:show` pattern — a scene
change broadcasts the appropriate existing event for its kind (`verse:show` for a
`"verse"` scene, `media:show` for a `"media"` scene) plus a new `rundown:state` event
carrying `{ rundownId, cursor, scene, interrupted }` so the dashboard can render
"which scene is active" without re-deriving it from individual verse/media events. An
`"announcement"` scene needs its own pair of events, since nothing existing carries
title+body text: new `announcement:show { title, body }` / `announcement:clear`,
following the exact same shape as every other show/clear pair. A `"blank"` scene
broadcasts `verse:clear`, `media:clear`, **and** `announcement:clear` together, to
guarantee the overlay is actually empty regardless of what was showing before — the
same reasoning, generalized to a third clearable content type.
`ChurchOverlayWsServer`'s existing `onViewerConnected` callback (section 60.4) is
reused, not duplicated, for late-join/reconnect sync of rundown state, the same way
it already syncs media playback state.

### 64.5 What this note deliberately leaves open

- **Rundown authoring UI — now built, resolved as button-based, not drag-and-drop.**
  A new "Service Rundown" card in the operator dashboard (`apps/desktop/renderer/`)
  lets the operator build a scene list (scene-kind picker, per-kind fields for verse/
  media/announcement/blank, an "Add scene" button) with simple ↑/↓/× buttons to
  reorder or remove a drafted scene before loading it via `rundown:load`. Chosen over
  a drag-and-drop list deliberately: no new dependency is needed (AGENTS.md section
  40), and reordering a short pre-service scene list a few times is a low enough
  frequency action that button clicks are not a real usability cost. The loaded
  rundown's active scenes render as a row of clickable chips (`scene:goto` on click),
  with the active chip highlighted and marked when `interrupted` per section 64.2.
  Because `rundown:state` only ever broadcasts the current scene (section 64.4), not
  the whole list, the dashboard renders the full chip row from the scene list it last
  loaded itself — a rundown loaded by some other means (not yet possible; there is
  only one operator dashboard) would only show its single current scene, a graceful
  degradation rather than a guess.
- **Persistence across app restarts — still not implemented, in-memory only.**
  `RundownController`'s loaded rundown lives only in memory, same as today's
  pre-rundown verse-display state — it does not survive an app restart. This remains
  flagged as a genuine gap, not a silent one: an operator restarting the app mid-
  service would need to rebuild or re-load the rundown. Deferred rather than solved
  now since it needs its own decision (a file format, a save location under
  `userData`, and whether the mid-rundown cursor position should also survive a
  restart or just the scene list) — not something to bolt on without that thought.

### 64.6 New correctness invariants this feature adds

Invariant 20
A live-detected, overridden, or voice-navigated verse never fails to display because
a rundown scene is on air — section 64.2's precedence is absolute, not best-effort.

Invariant 21
Rundown state (cursor, paused scene) is server-authoritative only, mirroring
invariant 15 and invariant 19 for the same reason: no client computes or persists
rundown position itself.

Invariant 22
A `"blank"` scene and a cleared interrupt with no paused scene both result in a
genuinely empty overlay (`verse:clear`, `media:clear`, and `announcement:clear` all
fire) — never stale content left on screen because only some of the clear events
were sent.

### 64.7 Tests required

- `RundownController` unit tests: cursor advances/wraps correctly for `scene:next`/
  `scene:previous`/`scene:goto`; out-of-range `scene:goto` is a no-op; loading a new
  rundown resets cursor and discards any paused scene; a verse interrupt pauses the
  current scene and clearing it resumes exactly that scene; an explicit scene
  navigation during an interrupt discards the paused scene instead of resuming it.
- `AppCore`-level integration tests (mirroring `app-core.test.ts`): a detected verse
  while a media scene is active immediately overlays the verse, then clearing it
  resumes the media scene; an operator calling `scene:next` while a verse-interrupt
  is showing switches scenes immediately and does not later resume the discarded
  scene; a `"blank"` scene broadcasts both `verse:clear` and `media:clear`.

### 64.8 Confirms this is approved scope

Confirmed explicitly: the rundown/live-detection precedence question from section
59.4 is resolved as "live detection always wins," with control returning to a paused
scene when the interrupting verse clears, and an explicit rundown action always
discarding a paused scene rather than resuming it. Scene kinds are verse, media,
announcement (new, minimal), and blank — no general slide/layout editor. (Superseded
later, deliberately and explicitly — see section 66, which adds a fifth,
free-form-canvas scene kind as its own reviewed scope change, not a silent
reversal.) Rundown authoring UI and cross-restart persistence are explicitly left
open per section 64.5, not assumed here.

## 65. Phase 2 Feature Note — Web-Research-Driven Enhancements

A dedicated architecture note covering a batch of smaller features, sourced from
researching how established church presentation tools (ProPresenter, EasyWorship,
Proclaim, OpenLP) and newer AI-native competitors (VerseFlash, NaveLight, Pewbeam,
Kairos) handle live scripture display, service planning, and AI-assisted features —
explicitly to find ideas this app didn't already have planned, not to re-litigate
anything already scoped. Design only for each subsection below; implementation
proceeds subsection by subsection, not as one slice.

### 65.1 Elliptical reference resolution ("continuation" references)

**Problem confirmed from real preaching speech patterns**: a preacher says "Romans
chapter 8," then later just "verse 16" or "chapter 9, verse 3" — a full "Book
Chapter:Verse" utterance is the exception in a sermon, not the norm, once the book is
already established. `RegexDetector`'s `REFERENCE_PATTERN` requires a full "Book
Chapter:Verse" every time and has no memory of what was said before — it is
correctly stateless per its own doc comment (ARCHITECTURE.md section 12). This gap
is closed the same way section 61 closed "next verse": as a **new pair of
`NavigationCommand` kinds**, resolved against `currentVersePosition` (the same
server-authoritative state section 61.4 already introduced), not as a change to
`RegexDetector` itself.

```ts
// packages/contracts/verse.ts, NavigationCommand extended
| { readonly kind: "goto-bare-verse"; readonly verse: number }
| { readonly kind: "goto-bare-chapter-verse"; readonly chapter: number; readonly verse: number }
```

Phrase recognition, in `NavigationCommandDetector`:

```text
goto-bare-verse:          "verse <N>" — reuses currentPosition's book AND chapter
goto-bare-chapter-verse:  "chapter <N> verse <M>" (or "chapter <N>, verse <M>") —
                          reuses currentPosition's book only
```

**Both patterns require a negative lookbehind excluding a book name (or a
`goto-chapter`-style "chapter" already attached to one) immediately before
"chapter"/"verse"**, so "Romans chapter 8" (a real `goto-chapter`) and "Romans
chapter 8, verse 16" (destined to be its own full-reference detection once spoken
that way) are never miscaptured as a *bare* continuation using the wrong (current,
not stated) book. The bare-verse pattern additionally excludes a match that is the
tail of a "chapter N ... verse M" phrase already claimed by the bare-chapter-verse
pattern, so one utterance never produces two redundant commands for the same
resolved reference.

Resolution mirrors `goto-chapter`'s existing shape in `resolveNavigationCommand()`:
no-op with no `currentPosition` (nothing to continue from) or an unknown/out-of-range
result (still validated through `KnownValidVerseIndex.exists()` — invariant 17
applies here exactly as it does to every other navigation-computed reference, no
exception for a "simpler" case).

When a bare "verse N" follows a separately finalized book-and-chapter announcement,
the fresh announced chapter takes precedence over the last displayed position. The
resolved verse is always sent as an operator-only pending suggestion, including in
Auto mode; confirming it is the only way it reaches the overlay. A same-utterance,
complete book/chapter/verse reference retains the existing detection-mode behavior.
Partial transcripts never establish this context or trigger lookup.

**Known, accepted limitation**: a book name mentioned much earlier in a long,
rambling sentence (not immediately before "chapter"/"verse") could still be missed
by the lookbehind and get treated as a continuation. This is the same class of
tradeoff section 61.3 already accepts for short synonyms — mitigated, not
eliminated, and flagged rather than silently assumed away.

### 65.2 Trigger-source indicator (adapted from "confidence badge")

The research's "visible confidence badge" idea does not translate directly: this
app's detection is fully deterministic (regex match + hallucination-guard
validation), not fuzzy/semantic, so there is no graduated confidence to display —
every accepted detection is equally "exact" by construction (section 15). The
**meaningful equivalent for this architecture** is surfacing *how* a shown verse got
there, since that genuinely varies and is useful operator context: detected from
speech, a manual override, voice navigation, or a rundown scene.

`broadcastVerse()`'s call sites already know this distinction (it is implicit in
which function called them) — this note adds a `trigger` field to `verse:show`'s
payload envelope (not to `Verse` itself, which stays pure verse-content data with no
knowledge of why it's being shown):

```text
trigger: "detected" | "override" | "navigation" | "rundown"
```

Dashboard-only surface (a small label on the Live Preview card) — the overlay (what
the congregation/broadcast sees) does not show this, since it is operator context,
not audience content.

### 65.3 Auto-send vs. review-and-approve mode

**Confirmed explicitly with the user**: auto-send remains the default, unchanged
from today's behavior — this is an additive opt-in mode, not a behavior change
anyone already running the app would notice unless they turn it on.

A new per-install setting (`ConfigStore.verseConfirmationMode: "auto" | "review"`,
defaulting to `"auto"`, same setup-default + live-toggle pattern section 63.2
established for display mode) changes exactly one thing: when a **detected**
reference resolves successfully, instead of calling `broadcastVerse()` immediately,
it is held as a **pending suggestion** and a new operator-only event
(`verse:pending { verse: Verse }`) is sent instead. The operator dashboard shows a
"Verse detected: John 3:16 — show?" prompt with a confirm button, which sends a new
operator command (`verse:confirm-pending`) that then calls `broadcastVerse()` for
real. A new pending suggestion replaces (does not queue behind) any not-yet-confirmed
one — the same "most recent wins" reasoning invariant 15-adjacent state already uses
elsewhere, since an unconfirmed suggestion for a verse spoken two sentences ago is
almost never still wanted once a newer one exists. The dashboard can dismiss only
the pending suggestion through the operator-only `verse:dismiss-pending` command;
it does not use `verse:clear`, which would also clear the on-air verse.

**Only affects detection.** Manual override, voice navigation, and rundown scene
activation are all explicit operator-driven actions already — this mode has no
effect on them, matching the confirmed scope ("review" is specifically about
live-detected suggestions, not gating every possible verse-display path).

**Implemented as live-toggle-only, not a setup-screen default**, a small deviation
from "same setup-default + live-toggle pattern as display mode" above: unlike
`displayMode`/`uiLanguage`, there is no setup-screen control for this one. "Auto" is
the confirmed default for every fresh install regardless, so a setup-time choice
would only ever offer switching to "review" one step earlier than the header's own
live toggle already allows — not enough additional value to justify a fourth setup
screen field. `AppCoreHandle` gained a `setVerseConfirmationMode()` method (the same
"main process calls it directly, then persists" shape as `LocalizedVerseSource.setMode()`)
so the live dashboard toggle and `ConfigStore` both stay in sync without a restart.

### 65.4 Voice command to switch translation/display mode

Extends the same synonym-list `NavigationCommandDetector` domain (section 61.3) with
new whole-utterance-adjacent phrases mapped to a new `NavigationCommand` kind:

```text
goto-display-mode: "switch to english", "switch to french", "switch to bilingual"
                    (also "english only"/"french only" as accepted synonyms)
```

Resolution does not go through `resolveNavigationCommand()`'s `VerseReference`
machinery at all (there is no reference involved) — `AppCore` handles this kind
directly, calling `LocalizedVerseSource.setMode()` exactly like the existing
`set-display-mode` IPC handler does today (section 63.2), and persists the change to
`ConfigStore` the same way, so a voice-triggered switch survives a restart
identically to a dashboard-toggled one.

### 65.5 On-demand word/term definition lookup by voice

A small, fixed, bundled glossary (`apps/server/glossary/glossary.ts` — a plain
`Record<string, string>`, dozens of common theological terms, not hundreds; not a
Greek/Hebrew lexicon, which is a real, separate data-licensing undertaking flagged
as out of scope for this note) and a `GlossaryDetector` sibling to
`NavigationCommandDetector`, matching `"define <term>"` / `"what does <term> mean"`.
A found term broadcasts a new `definition:show { term, definition }` event,
displayed by the overlay similarly to (but visually distinct from) the announcement
card (section 64.4), auto-clearing after a fixed duration (defaulting 12 seconds — a
definition is a momentary aside, not a persistent scene the operator manages, unlike
every other content type in this app) rather than needing an explicit clear. A term
not found in the glossary logs an info-level "not found" event and displays nothing —
same "no-op is the safe failure direction" principle as every other detector.

### 65.6 Phone-based second-operator remote

**Confirmed explicitly with the user**: reuses the existing operator token/role — a
phone visiting the remote page authenticates exactly like the desktop dashboard does
today (same `Sec-WebSocket-Protocol` handshake, same `ChurchOverlayWsServer`, no new
`WsRole`). This is a deliberate trust-boundary decision, not an oversight: anyone who
can already reach the operator dashboard is already fully trusted (ARCHITECTURE.md
section 24 — the WS server binds to 127.0.0.1/LAN, not the public internet), so a
second client with the same token is not a larger attack surface than the existing
single-dashboard assumption, just a second window onto the same trust level.

A new, separate, mobile-first static page (`apps/remote/public/`, its own minimal
HTML/CSS/JS, no build step, matching every other renderer in this codebase) served by
a new `StaticServer` instance — scoped deliberately narrow: rundown scene navigation
(`scene:next/previous`, tap-to-goto) and media clear only. It does NOT expose mic
start/stop, media import, or manual verse override — not a security boundary (the
token already grants that), but a *usability* one: a phone screen is a poor fit for
typing a verse reference or managing file imports, so the remote's own UI simply
doesn't offer them, the same "least surprising, smallest useful surface" reasoning as
every other UI decision in this codebase. The desktop dashboard gains a "Remote"
panel showing the full link as selectable text with a copy button.

**Found necessary during implementation, confirmed via a follow-up question**: this
feature is only reachable at all once the local server binds to something other than
127.0.0.1 (a phone is a different device — loopback is by definition unreachable from
it). Confirmed explicitly: **opt-in, off by default** — a new `ConfigStore.allowPhoneRemote:
boolean` (default `false`, same backward-compatible-defaulting pattern as
`displayMode`/`uiLanguage`), set via a checkbox on the setup screen. When `true`,
`ChurchOverlayWsServer` and the remote page's `StaticServer` both bind to `0.0.0.0`
(reachable from the local network) instead of the existing 127.0.0.1-only default
(section 24); when `false` (the default for every existing and new install), nothing
about the network exposure changes at all. The dashboard's Remote panel reads the
machine's LAN IPv4 address (`os.networkInterfaces()`, first non-internal entry) to
build the link's full LAN-reachable URL; a machine with no such address (rare) still
runs with the feature "on" but has no reachable link to show, surfaced as its own
distinct message rather than silently showing nothing.

**Simplified from a QR code to a copyable text link, deliberately**: generating a
correct QR code requires either a new dependency (against this codebase's own
"no build step, minimal dependencies" convention for renderer files, AGENTS.md
section 40) or hand-vendoring a non-trivial encoding algorithm this session could not
actually verify scans correctly with a real phone camera. Shipping an unverified QR
implementation risked a link that LOOKS right but doesn't scan — worse than the
honest, simpler alternative. A future revisit can add a real QR code once it can
actually be verified against a physical device.

**Amendment (2026-09-30) — now also a live dashboard toggle.** The paragraph above
("setup-time-only, not a live toggle") is superseded. Requested directly: an operator
who completed setup without enabling the phone remote had no way to turn it on later
short of hand-editing `config.json` — a real, hit-in-practice gap, not a hypothetical
one. A new `set-allow-phone-remote` IPC handler (`apps/desktop/main/index.ts`) now
exists alongside `set-ndi-enabled`/`set-enable-sermon-notes`, but unlike those it
cannot simply flip a running flag: the WS server's listen host and the remote page's
`StaticServer` are both fixed at construction (this section, section 24), so the
handler saves the new `allowPhoneRemote` value and runs the exact same
shutdown()-then-`startServices()` cycle `complete-setup` already runs on any other
service-affecting change — the "tearing down and rebinding" cost this section
originally called "not worth it" is now accepted explicitly, because the gap it
avoided turned out to matter more. What breaks: every connected client (dashboard,
overlay, OBS Browser Source, any existing remote) disconnects and auto-reconnects
during the brief restart, and the mic pipeline restarts (a momentary gap in live ASR).
The dashboard's Remote panel gained a single toggle button that calls this handler
after an explicit operator confirmation dialog naming both consequences (network
exposure when turning ON, the restart either way) — never silent, matching AGENTS.md
section 46 ("No Silent Fallbacks") applied here to a deliberate operator action rather
than a failure. No WS protocol change, no new command/event, no change to the
trust-boundary decision at the top of this section. Covered by the existing test
suite's `ConfigStore`/`AppCore` startup-path tests; no new automated test was added
for the IPC handler itself (it is a thin, three-line wrapper around already-tested
`ConfigStore.save` and `startServices`, the same shape as `complete-setup`'s own
untested wrapper around the same two calls).

### 65.6.1 Phone remote: prepared verse list (pastor-side, client-only)

**Requested directly**: let the person holding the phone (a pastor, not necessarily
the operator at the dashboard) prepare a personal list of references ahead of a
service and tap through them whenever ready during it, rather than typing each
reference fresh in the moment. This sits on top of the remote's existing manual
verse-fire capability (`apps/remote/public/remote.js`'s `quickVerseInput`/
`verse-preset-btn`, `verse:override` — added after this section was first written;
the "does NOT expose... manual verse override" claim earlier in this section is
itself now stale and should be read as describing the remote's original v1 scope,
not its current one).

**What.** A new "My Prepared Verses" card on the remote's Scripture tab: an input to
add a reference, a rendered list of what's been added, tap-to-fire, and a per-item
remove control. Deliberately client-side only:

- No new WS command or event — tapping a prepared entry calls the exact same
  `fireVerse()` → `verse:override` path as the pre-existing quick-fire input and
  preset buttons, which the server validates against `KnownValidVerseIndex`
  identically to any other reference (AGENTS.md section 50 — manual override is
  still subject to validation, no admin bypass).
- No server-side storage, no new schema. The list lives in the phone's own
  `localStorage` (key `churchoverlay.remote.preparedVerses`), bounded to 30 entries
  (AGENTS.md section 36 — no unbounded cache) — a per-device convenience, not
  authoritative state; it is never read by the server, never synced across devices,
  and survives only as long as that phone's browser storage does.
- Every `localStorage` read/write is wrapped in try/catch (private browsing, quota,
  or a disabled-storage setting all fail silently back to an empty list rather than
  breaking the remote page).

**Boundary check.** No change to the trust boundary (still the operator token), no
change to what a prepared entry can display (still full `KnownValidVerseIndex`
validation downstream, same as section 50), no new attack surface — the prepared
list is exactly as trusted, and exactly as limited, as manually typing the same
reference into the pre-existing quick-fire input already was.

### 65.7 AI sermon-notes copilot (strictly separate side channel)

**Original scope decision**: this feature uses Groq's chat-completion API (the same
provider/API-key relationship already established for ASR, not a second AI vendor)
to periodically summarize the rolling final-transcript text into short bullet-point
notes. It was the first narrowly approved "AI copilot" slice: sermon/topic assistance,
not a general chat assistant. Later approvals added bounded reference repair,
transcript cleanup, semantic verse suggestions, an operator-only sermon copilot, and
post-service extras (sections 121 and 123-126). A free-form chat assistant and any
capabilities beyond those documented slices remain unapproved.

**The hard boundary, non-negotiable**: this side channel NEVER feeds into, informs,
or is consulted by the verse-detection/hallucination-guard pipeline in either
direction. It is a read-only observer of the same final-transcript stream
`RegexDetector`/`NavigationCommandDetector` already see, producing its own
independent output (`sermonNotes:update { notes: string }`, a new WS event, dashboard-
only — never sent to the overlay/audience) on a fixed cadence (every ~60 seconds of
accumulated final-transcript text, not on every single transcript, both to bound the
API cost and because a summary of one sentence is not a useful summary). A
summarization failure (API error, rate limit) logs and skips that cycle silently
recoverable next cycle — never affects mic capture, ASR, or verse display in any way.
Explicitly labeled "AI-generated notes" in the UI, never presented as verified
content, matching the same hallucination-guard-adjacent honesty this app already
applies everywhere else that isn't the guarded pipeline itself.

**Implementation notes:** opt-in, off by default, via a new `enableSermonNotes`
ConfigStore field — the same "opt-in, off by default" shape as `allowPhoneRemote`
(section 65.6), but for real per-request Groq API cost rather than network exposure.
Unlike `allowPhoneRemote`, this is not a setup-screen control: like
`verseConfirmationMode` (section 65.3), it is a live dashboard toggle only
(`sermonNotes:update`'s own header segmented control, "Off"/"On"), since turning AI
notes on or off is an ongoing per-service choice, not a one-time install decision.
`AppCore` accepts an optional `SermonNotesGenerator`-shaped dependency (a minimal
`{ summarize(text): Promise<string> }` seam, not the concrete class — the same
"depend on the shape you use" pattern as `VerseSource`/`AsrProvider`) plus an
`enableSermonNotes` flag; when the generator is absent, none of this code path runs
at all. When present but disabled, the generator is held ready (constructed once,
reusing the same Groq API key as ASR) but never invoked, so the live toggle can turn
summarization on mid-service without reconstructing `AppCore`. Disabling the toggle
also discards whatever transcript text had already accumulated, so re-enabling later
never summarizes stale text spoken while it was off. The dashboard's own "Sermon
Notes (AI)" card is a standalone feed (newest first, same prepend/cap pattern as the
Activity log), with a persistent, always-visible disclaimer line rather than a
one-time tooltip — the same "never presented as verified content" requirement the
note above states, made durable in the UI rather than relying on a first impression.

### 65.8 Post-service content export

A new `SessionRecorder` (owned by `AppCore`, alongside `RundownController`) appends
`{ reference, text, translation, timestamp }` to an in-memory list every time
`broadcastVerse()` actually shows a verse — reusing already-verified data the
pipeline already produced, generating nothing new and carrying no hallucination risk
of its own. A new operator-only command (`session:export`) returns (via IPC, not WS —
this is a file-save action, the same reasoning `import-media-file` already uses) a
plain-text transcript (timestamped list of every verse shown) and simple PNG "quote
card" images (verse text + reference, reusing the overlay's own card visual styling
rendered to an offscreen canvas) saved to a user-chosen folder via `dialog.showSaveDialog`.
Deliberately excludes AI-picked "highlight moments" or video clip generation (the
research's own "poor fit, flag only" finding) — this only repackages what the
operator's own service already verified and displayed, nothing inferred.

**Implementation notes, two small deviations from the above:** recording happens in
`showVerse()` (the one function every trigger ultimately calls), not the detection-
specific `broadcastVerse()` described above — a complete post-service record should
include every verse actually shown, regardless of how it got there, which is a
strictly broader and more correct scope than the original wording. And export uses
`dialog.showOpenDialog` with `openDirectory` (a folder picker) rather than
`showSaveDialog`, since this produces multiple files (one transcript plus one PNG per
verse) into one chosen location, not a single file to name.

Quote cards are rendered by loading a small standalone HTML page into a hidden
`BrowserWindow` and screenshotting it via Electron's own `capturePage()` — no new
dependency (a hand-rolled image-encoding library would need one), and no custom
rendering algorithm of its own to get subtly wrong, unlike a hand-vendored QR encoder
(section 65.6's own reasoning for why that idea was simplified instead) — `capturePage()`
is a well-established, already-trusted Electron API, not a novel mechanism this
session needed to independently verify from scratch. The HTML template's visual
correctness WAS verified directly, via a real headless-Chrome screenshot, before
shipping. Typography is a simplified, system-font approximation of the overlay's own
card styling (Georgia serif, not the overlay's Google-Fonts Instrument Serif) — a
static export image loaded via a `data:` URL cannot reliably wait on a network font
fetch before `capturePage()` runs, so this avoids that race entirely rather than
risking an inconsistently-rendered card.

### 65.9 What this note does not decide

- **Exact glossary term list and definitions** (section 65.5) — implementation-time
  content work, not an architectural decision.
- **Remote page's exact visual design** (section 65.6) — a mobile-first layout
  decision made when built, following this codebase's existing design system.
- **Sermon-notes summarization prompt wording and exact cadence tuning** (section
  65.7) — implementation detail, tuned once real usage exists.
- **Quote-card visual template** (section 65.8) — reuses the overlay's existing verse
  card styling as a starting point, not a new design system.

### 65.10 Confirms this is approved scope

Confirmed explicitly with the user: auto-send stays the default for section 65.3;
the phone remote (section 65.6) reuses the existing operator token/role rather than a
new narrower one; the AI sermon-notes copilot (section 65.7) is approved to use
Groq's chat-completion API as a strictly separate, dashboard-only side channel that
never touches the verse-detection pipeline. Each subsection above proceeds as its own
implementation slice, verified and committed independently, not as one combined
change.

### 65.11 French voice-command and book-name support (found necessary mid-implementation)

**Confirmed explicitly with the user, restated for emphasis**: the app's primary
deployment target is a French-speaking church — French is not a secondary language
bolted onto an English-first design, a point already established for verse *display*
(section 63's bilingual/French work) but, until this subsection, never actually
carried through to voice *detection* and *navigation*.

**A real, pre-existing correctness gap, found and fixed here**: `RegexDetector`'s
`REFERENCE_PATTERN` (section 12) required the book-name capture group to consist of
plain ASCII letters (`[A-Z][A-Za-z]+`). A French book name that starts with an
accented capital — "Ésaïe", "Éphésiens" — was silently rejected outright, before
`normalizeBookName()` ever ran, because JS's `\b` word-boundary is defined in terms
of `\w` (`[A-Za-z0-9_]` only) and does not recognize an accented letter as a "word"
character at all. This meant a French sermon referencing any accented-book-name verse
would never be detected — a significant, silent gap for the app's actual primary
audience, not a cosmetic one. Fixed with Unicode letter properties (`\p{L}`/`\p{Lu}`,
requiring the `u` flag) and manual Unicode-aware boundary assertions
(`(?<![\p{L}\d])`/`(?![\p{L}\d])`) in place of `\b`, verified against both accented
and plain book names before shipping, not assumed correct from adding `u` alone.

**Separately, `normalizeBookName()` never translated a French book name to
`BOOK_CATALOG`'s canonical (English-based) id at all** — "Jean" normalized to "jean",
which matches nothing (`BOOK_CATALOG`'s id is "john"). Fixed with a
`FRENCH_BOOK_ALIASES` lookup table (all 66 books, accent-stripped keys) consulted
after normalization — no new dataset, `BOOK_CATALOG`'s ids/chapter-verse-counts are
completely unchanged, this only adds a second way to name the same 66 entries. Accent
handling uses Unicode NFD decomposition (`stripAccents()`), so ASR output that may or
may not preserve accents correctly still resolves to the same lookup key either way.

**`NavigationCommandDetector` (sections 61.3, 65.1, 65.4) gains French phrases
alongside every English one**, not as a separate follow-up: next/previous verse and
chapter, cancel/clear, the bare-continuation patterns, and the display-mode switch —
all in French, using the same fixed-synonym-list philosophy and the same
accent-tolerant normalization (utterance text is now accent-stripped before
whole-utterance/substring comparison, same reasoning as the book-name fix above).
`GOTO_CHAPTER_PATTERN`/`BARE_CHAPTER_VERSE_PATTERN`/`BARE_VERSE_PATTERN` all gained
the same Unicode-aware boundary fix as `REFERENCE_PATTERN`, plus "chapitre"/"verset"
as literal-word alternatives to "chapter"/"verse".

**A real French-language-specific bug caught and fixed before shipping**: the
first-drafted display-mode-switch phrases used a conjugated French verb ("passer à
l'anglais"), which only matches that exact infinitive form — a real spoken command
("passons en français", "mets en français", "passe en français") uses a *different*
conjugation each time and would never match a single hardcoded infinitive. Fixed by
choosing conjugation-independent phrasing ("en français"/"en anglais") that matches
regardless of which verb form is actually spoken — found via this feature's own test
suite (a test using a realistic imperative sentence failed against the
infinitive-only phrase), not assumed correct from writing plausible-looking French.

## 66. Phase 2 Feature Note — Canvas Scene Editor & Sidebar App Shell

A dedicated architecture note, following the same AGENTS.md section 56 checklist as
sections 60-65. Unlike every prior Phase 2 note, this one does not just add new scope
within previously-agreed boundaries — it explicitly **reverses** a boundary this
project stated twice before. That reversal is the whole reason this note exists as
its own section rather than an amendment tucked into section 64: AGENTS.md section 43
requires architecture changes to be explained and made deliberately, never silently.

### 66.1 What this feature is, and what it explicitly supersedes

Two paired but architecturally separate changes, both confirmed explicitly with the
user after being shown the real scope tradeoff (a thumbnail-reorder-grid mockup vs. a
full canvas-editor mockup):

1. **A sidebar-navigation app shell** for the operator dashboard
   (`apps/desktop/renderer/`) — Live / Rundown & Scenes / Media Library / Settings
   each become a full-screen view switched via a persistent sidebar, replacing
   today's single-page CSS grid where every card gets its own cramped internal
   scroll region. This part is presentation-only: no new contracts, no new server
   behavior, no new invariants — it introduces nothing this note needs to guard.
2. **A new `"canvas"` `RundownScene` kind** — a free-form scene an operator builds by
   positioning text, image, and background layers on a stage, with per-layer
   typography/color/size, additive to (never replacing) the existing four fixed-
   template kinds (`verse`, `media`, `announcement`, `blank`).

Part 2 directly reverses three explicit prior statements in this exact codebase, and
this note supersedes all three by name rather than quietly overwriting them:

- `packages/contracts/rundown.ts`'s own doc comment: *"Not a general slide/layout
  editor."*
- This document, section 64.1: *"not a general slide/layout editor; that would be a
  materially bigger feature nothing has asked for"* — and section 64.8's closing
  line: *"Scene kinds are verse, media, announcement (new, minimal), and blank — no
  general slide/layout editor."* (Section 64.1's own citation of "AGENTS.md section
  58" for this point was already a drifted reference by the time this note was
  written — AGENTS.md section 58 is "AI Agent Behavior"; the actual scope-discipline
  section is **AGENTS.md section 39**. Corrected here for the record.)
- AGENTS.md's original v1 scope lock (section 4), whose "Do NOT implement" list
  names `ProPresenter` explicitly. The later amendment to that list (recorded
  immediately below it) carved out `media library`, `songs`/`scenes`/`rundown`, and a
  broader `AI agent` copilot — it did **not** carve out ProPresenter-style editing.

These three statements are left in place in their original sections, not deleted —
they were correct decisions when written, for the scope that existed then. This
section records that the decision changed, and why, rather than erasing that a
different decision was ever made.

### 66.2 Resolved open questions

- **Canvas aspect ratio: one fixed 16:9 ratio, project-wide.** Not per-scene. Layer
  positions are stored as percentages of this one stage, so they mean the same thing
  in the dashboard editor, the live-preview, and the real overlay regardless of which
  scene is active. A per-scene ratio was considered and explicitly rejected for this
  phase — it would require the overlay to letterbox/pillarbox mismatched ratios
  against its actual OBS Browser Source window, a materially bigger rendering problem
  deferred, not solved, by this note.
- **Canvas layers are operator-authored only in this phase.** No layer's content is
  ever populated by live transcript detection or voice navigation — every layer's
  text/image/background is typed or picked directly in the editor. This is what lets
  this phase skip the hallucination-guard pipeline entirely for canvas content (see
  invariant 23) without inventing a new exception to it. Live-verse-bound text boxes
  are explicitly deferred (section 66.5).
- **Image and background assets reuse `MediaLibrary`** (`apps/server/media/`) — no
  new upload path, no new asset store. A canvas image/background layer references a
  `mediaCueId` exactly the way a `"media"` scene already does.
- **A canvas scene is paused/resumed by `RundownController` identically to every
  other kind.** `RundownController` (`apps/server/rundown/rundown-controller.ts`)
  never inspects `scene.kind` — it only tracks cursor position and a paused-cursor
  flag — so a 5th scene kind requires zero changes to it. The precedence rule from
  section 64.2 ("live detection always wins") applies to a canvas scene exactly as it
  does to a media or announcement scene today: an interrupting verse pauses it, and
  clearing that verse resumes exactly that canvas scene.
- **Text sizing is fixed at authoring time (`fontSizePx`), not auto-fit.** The
  overlay's existing verse card has a bespoke JS auto-shrink algorithm
  (`fitVerseText()` in `overlay.js`) because its content length is unpredictable
  (whatever the current verse's text happens to be). A canvas text layer's box size
  is chosen by the operator in the editor, so what they see there is exactly what
  ships — true WYSIWYG — rather than a second auto-fit algorithm silently resizing
  their layout at render time.
- **The editor is hand-written vanilla JS, not a canvas/interaction library.** The
  dashboard renderer has zero runtime dependencies today and a hand-authored CSP
  (`script-src 'self'`). The needed interactions — drag-move, resize via 8 handles,
  front/back z-order, snap-to-edge/center, keyboard nudge — are well within
  `PointerEvent` + CSS absolute positioning + `getBoundingClientRect()` for the small
  number of layers a scene actually has; this is not a general infinite-canvas,
  rotation, or vector-path editing problem. A third-party library would be the
  largest dependency surface in this renderer, several candidates render to
  `<canvas>` internally (which would break the "each layer is a real DOM node" the
  overlay renderer in section 66.4 depends on for its fonts/CSS to apply per layer),
  and most assume a bundler this project has deliberately never adopted (AGENTS.md
  sections 40-41). Consistent with `fitVerseText()`'s own precedent: hand-rolled,
  fully-understood UI logic over a library black box.

### 66.3 Data model

```ts
// packages/contracts/rundown.ts (extends the existing union — see section 66.1's
// note on why the file's original "not a general slide/layout editor" doc comment
// stays in place rather than being deleted)

export type CanvasLayerBase = {
  readonly id: string
  readonly x: number       // 0-100, left edge, % of the fixed 16:9 stage
  readonly y: number       // 0-100, top edge
  readonly width: number   // 0-100, % of stage width
  readonly height: number  // 0-100, % of stage height
  readonly zIndex: number
}

export type CanvasTextLayer = CanvasLayerBase & {
  readonly kind: "text"
  readonly text: string
  readonly fontFamily: "serif" | "sans" | "mono" // the 3 fonts already loaded overlay-wide
  readonly fontSizePx: number
  readonly color: string
  readonly align: "left" | "center" | "right"
}

export type CanvasImageLayer = CanvasLayerBase & {
  readonly kind: "image"
  readonly mediaCueId: string
  // Captured at authoring time (the editor already has the full MediaCue,
  // kind included, from the Media Library picker) so the overlay's
  // renderer knows whether to build an <img> or <video> element without a
  // second lookup or a fragile "try img, fall back to video" guess —
  // found necessary during Phase 3 implementation, not anticipated here
  // originally.
  readonly mediaKind: "image" | "video"
}

export type CanvasBackgroundLayer = CanvasLayerBase & {
  readonly kind: "background"
  readonly color: string | null
  readonly mediaCueId: string | null // mutually exclusive with color; validated at the WS boundary, section 66.4
  readonly mediaKind: "image" | "video" | null // null exactly when mediaCueId is null
}

export type CanvasLayer = CanvasTextLayer | CanvasImageLayer | CanvasBackgroundLayer

export type CanvasSceneData = { readonly layers: readonly CanvasLayer[] }

export type RundownScene =
  | { readonly kind: "verse"; readonly reference: VerseReference }
  | { readonly kind: "media"; readonly mediaCueId: string }
  | { readonly kind: "announcement"; readonly title: string; readonly body: string }
  | { readonly kind: "blank" }
  | { readonly kind: "canvas"; readonly canvas: CanvasSceneData } // new

/** Payload for the new "canvas:show" WS event. */
export type CanvasShowPayload = CanvasSceneData
```

No changes to `Verse`, `VerseShowPayload`, `MediaCue`, or `MediaShowPayload` — a
canvas layer references existing content types (a `mediaCueId`) rather than
duplicating their shape.

### 66.4 Server ownership and WS surface

- `RundownController`: **unchanged** (section 66.2).
- `apps/server/core/app-core.ts`'s `activateScene()` gains a `case "canvas":` that
  broadcasts the scene's `CanvasSceneData` directly via a new `broadcastCanvas()` —
  no `resolveVerse()`, no `KnownValidVerseIndex` involvement, per invariant 23. The
  existing `"blank"` branch gains a `canvas:clear` broadcast alongside its existing
  three, so a canvas scene never survives underneath a subsequent blank scene
  (invariant 24). `syncSceneContent()` (the late-join/reconnect-viewer path) gets the
  matching `case "canvas"` direct-send, and its own `"blank"` branch also sends
  `canvas:clear`.
- `apps/server/ws/action-registry.ts` gains two new server-only events,
  `canvas:show`/`canvas:clear`, registered with `allowedSenders: []` exactly like
  `announcement:show`/`announcement:clear` — no client role may ever send them
  inbound. A new `isCanvasShowPayload` validator checks every layer's `id` is a
  non-empty string, `x`/`y`/`width`/`height` are numbers in `[0, 100]`, `zIndex` is a
  number, and each layer's `kind`-specific required fields are present and correctly
  typed (mirroring `isAnnouncementShowPayload`'s existing structural-validation
  style).
- `apps/overlay/public/overlay.js` gains a generic layer renderer (`showCanvas()`) —
  the first content type in this app whose WS payload carries a whole list of
  positioned elements rather than one fixed-template's fields. It coexists with, and
  does not replace, the four existing fixed-position templates (`#verse`,
  `#media-layer`, `#announcement`, `#definition`).

### 66.5 What this note deliberately leaves open

Named explicitly here so their absence in the first implementation reads as a
decision, not an oversight:

- **Live-verse or voice-bound text boxes inside a canvas scene.** Would require a
  fourth `CanvasTextLayer` variant carrying a `VerseReference`, and a real decision on
  whether that reference must pass through `KnownValidVerseIndex` — the first time a
  canvas layer's content could originate from something other than direct operator
  authorship. Not decided here; invariant 23 explicitly scopes this note to
  operator-authored-only content.
- **Undo/redo** in the editor.
- **Advanced typography** — gradients, shadows, drop-shadow text, or any font beyond
  the three already loaded overlay-wide (Instrument Serif, Instrument Sans,
  JetBrains Mono). No custom font upload/loading.
- **An asset library beyond `MediaLibrary` reuse** — no new image/video upload path
  specific to the canvas editor.
- **Multi-select or grouping** of layers.
- **Alignment guides/snapping beyond snap-to-edge and snap-to-center** — no ruler
  overlay, no arbitrary-angle guides.
- **Canvas layer persistence across restarts.** Rundowns already do not persist
  across restarts (section 64.5's own open item) — unchanged by this note, but now
  applies to a larger, more effortful-to-recreate payload than a single
  `VerseReference` string.
- **A built-in "verse card" starting preset inside the canvas editor** (i.e., a
  button that drops in something styled like today's fixed verse card as a starting
  point, rather than authoring one from scratch with a text layer) — an
  implementation-time editor-UX decision, not an architectural one.

### 66.6 New correctness invariants this feature adds

Invariant 23
A canvas layer's content is operator-authored only in this phase — every layer's
text/image/background is typed or selected directly in the editor, never derived
from ASR transcript text or voice navigation. Any future feature that lets live
detection or voice commands populate a canvas layer's content must route that
content through the same `KnownValidVerseIndex`/`detectValidatedReferences` guard
every other transcript-derived reference already uses (invariant 5, invariant 17) —
never a third, unguarded path into the overlay.

Invariant 24
Ending a canvas scene — by moving to any other scene, including `"blank"` — always
broadcasts `canvas:clear` alongside whatever else that transition already clears,
mirroring invariant 22's "over-clearing is safe, under-clearing is not." A canvas
layer must never remain visible underneath a scene that replaced it.

### 66.7 Tests required

- `apps/server/ws/action-registry.test.ts`: `canvas:show`/`canvas:clear` accepted
  only as server-originated events (no client role may send either inbound);
  `isCanvasShowPayload` accepts a valid mixed-layer list and rejects out-of-range
  `x`/`y`/`width`/`height`, an unrecognized layer `kind`, and a layer missing its
  kind-specific required fields.
- `apps/server/core/app-core.test.ts`: activating a `"canvas"` scene broadcasts
  `rundown:state` followed by `canvas:show` with the exact layer list; activating a
  `"blank"` scene immediately after a canvas scene was active also broadcasts
  `canvas:clear` (the invariant 24 regression test); a viewer connecting while a
  canvas scene is active receives `canvas:show` via the direct-send resync path, not
  a broadcast.
- `apps/server/rundown/rundown-controller.test.ts`: a `"canvas"` scene round-trips
  through `load()`/`next()`/`previous()`/`goto()` exactly like every other kind — a
  cheap regression guard that widening the union to 5 members didn't silently break
  anything in a controller that is supposed to be completely content-agnostic.
- Headless-Chrome screenshot verification (this project's established method for
  every UI-facing change, used throughout sections 60-65): the sidebar app shell's
  four views at the new window size with no internal per-card scrollbars remaining;
  the overlay's generic layer renderer showing a mixed text/image/background layer
  set at correct positions and z-order, then correctly empty after both
  `canvas:clear` and a real Escape keypress; the dashboard canvas editor's drag,
  resize, z-order, and snap-to-edge behavior, plus a save-then-reopen round-trip of
  an authored scene.

**Implementation notes, found during Phase 4:**

A real, non-obvious bug caught by driving the editor with genuine CDP-level mouse
events (not synthetic `dispatchEvent()` calls, which don't establish a real active
pointer and so don't reliably exercise `setPointerCapture()`): `startLayerDrag()`/
`startLayerResize()` originally called `selectCanvasLayer()` unconditionally on
every pointerdown, including when the layer was already selected. `selectCanvasLayer()`
calls `renderCanvasStage()`, which clears and rebuilds the entire stage's DOM — so a
redundant re-selection destroyed the very `el`/`handleEl` the drag/resize handler was
about to call `setPointerCapture()` and attach `pointermove`/`pointerup` listeners to,
leaving them bound to an already-detached node that never receives the real browser
events sent to its freshly-created replacement. Fixed by only calling
`selectCanvasLayer()` when switching to a genuinely different layer (`startLayerDrag`),
and not calling it at all in `startLayerResize` (a resize handle only ever exists in
the DOM for the already-selected layer, so re-selecting there was always redundant).
This is the kind of bug that is invisible to synthetic-event-based testing and only
surfaces under real input — a caution for any future interactive-editor work in this
codebase.

Also found necessary during implementation: `CanvasImageLayer`/`CanvasBackgroundLayer`
needed a `mediaKind: "image" | "video"` field (section 66.3) so the overlay's renderer
knows which element type to build — not anticipated when the data model was first
drafted in Phase 2, surfaced only once Phase 3's renderer was actually written.

The editor's own stage renders image/background media layers as a labeled placeholder
box, not the real image/video pixels — `apps/desktop/renderer/` is loaded via `file://`
(`loadFile()`), not through the overlay's own StaticServer, so the same-origin
`/media/<id>` URL scheme the overlay uses to fetch real media doesn't resolve from the
dashboard's origin. Position, size, and z-order are still exactly WYSIWYG for every
layer kind (verified above); only the pixel content of image/background layers is a
placeholder in the editor's own preview. The real overlay renders the actual media
correctly (section 66.4/Phase 3). A future pass could add an IPC method to read a
media file as a `data:` URL for the editor's own preview, but that is a new capability
this note does not scope — recorded here as a known, deliberate simplification, not a
silent gap.

### 66.8 Confirms this is approved scope

Confirmed explicitly with the user, after being shown the real tradeoff directly (a
thumbnail-reorder-grid mockup vs. a full canvas-editor mockup, and a one-screen-but-
wider mockup vs. a sidebar-with-full-screen-views mockup): a sidebar-navigation app
shell (Live / Rundown & Scenes / Media Library / Settings) and a full WYSIWYG canvas
scene editor (drag-position, resize, z-order, per-layer typography/color) are both
approved scope, phased as independently shippable slices — app shell first, then the
canvas data model and server support, then the overlay's generic renderer, then the
editor UI itself. This explicitly supersedes `packages/contracts/rundown.ts`'s "not a
general slide/layout editor" doc comment, this document's own section 64.1 and
section 64.8 statements to the same effect, and AGENTS.md section 4's original
"Do NOT implement: ProPresenter" line — each is left in the record as the correct
decision for the scope that existed when written, not deleted, per section 66.1.
Live-verse-bound canvas content, undo/redo, and every other item in section 66.5
remain explicitly out of scope for this phase.

## 67. Phase 2 Feature Note — Principal Poster & Verse Auto-Clear

A dedicated architecture note, following the same AGENTS.md section 56 checklist as
sections 60-66. Sourced directly from a real described church workflow: a static
"Sunday service poster" image stays on screen for the whole service by default;
when a verse is spoken it briefly overlays, then automatically clears on its own
after a fixed delay, revealing the poster again — no operator action needed to
either show or hide it.

### 67.1 What this feature is

Two small, tightly-coupled additions:

1. **Principal poster** — one operator-designated image `MediaCue`, held as a new
   persistent background layer, always visible whenever nothing else is actively
   covering it. Restricted to `kind: "image"` — a poster is a static graphic, not a
   video or audio cue; `MediaCue.kind` already exists, so this is a validation rule,
   not a new type.
2. **Verse auto-clear** — while a principal poster is active, any verse that shows
   (regardless of trigger — detected, override, navigation, or a rundown verse
   scene) automatically clears itself after a fixed 2-minute delay, exactly as if
   the operator had sent `verse:clear` themselves. Without a principal poster
   configured, verse behavior is completely unchanged from today (stays until
   explicitly cleared) — this is additive, not a change to existing behavior for
   churches not using this feature.

**Amendment, confirmed with the user**: a poster is voice-triggerable by name, not
only settable from the dashboard — this reuses the exact mechanism `MediaCueDetector`
(section 60.3) already provides for every media cue: each `MediaCue.title` is already
a unique, operator-assigned voice-trigger phrase. Appointing a cue as a poster (via
`poster:set`, whether sent from the dashboard's picker or triggered internally the
same way) marks its id in a session-lifetime `posterCueIds` set; from then on, when
`MediaCueDetector.detect()` matches that cue's title in a transcript, `AppCore` routes
it to `broadcastPoster()` instead of the normal `media:show` path. A cue is either a
poster or a regular voice-triggered media cue for the rest of the session, never
both — this is the general design principle this whole app already follows (per the
user's own restated intent): **content reaches the overlay by voice command as the
default and expected path, not a special case; a manual dashboard action is the
exception, for when voice isn't practical or available.** This is not a new
mechanism bolted onto posters specifically — it is the poster feature correctly
plugging into infrastructure that already existed for exactly this reason.

### 67.2 Resolved decisions

- **Fits the existing z-index stack without changing it.** The overlay already
  layers content by z-index: media (1) below verse/announcement/definition (2)
  below canvas (3). The poster becomes a NEW base layer at z-index 0 — strictly
  below everything else — so it needs no pause/resume logic of its own (unlike a
  rundown scene): it is simply always rendered, and other content visually covers
  it (opaquely, for a full-frame media cue; partially, for a verse card, which
  reveals the poster around its edges exactly as the church's own described
  workflow wants). Clearing whatever was covering it doesn't need to "restore" the
  poster — it was never hidden, only obscured.
- **Auto-clear duration is a fixed 2 minutes for this phase, not a dashboard
  setting.** Matches the literal request; a configurable duration is a small,
  clearly-separable addition if asked for later (AGENTS.md section 39 — don't build
  what nothing has asked for yet).
- **Not persisted across restarts.** Held in-memory in `AppCore`, the same
  documented gap rundowns already have (section 64.5) — a fresh app launch starts
  with no principal poster until the operator picks one again. Cheap to add
  `ConfigStore` persistence later if this proves annoying in practice.
- **Auto-clear reuses `broadcastVerseClear()` exactly**, not a bespoke clear path —
  so a verse auto-clearing while a rundown scene is paused underneath it resumes
  that scene correctly, identically to a manual clear (section 64.2's existing
  precedence rules are completely unaffected).
- **The timer resets on every new verse**, the same "most recent wins" pattern
  `definitionClearTimer` (section 65.5) already established — showing a second
  verse 30 seconds after the first restarts the 2-minute countdown from the new
  verse, rather than clearing early on the first verse's original schedule.
- **Escape (the local emergency clear, section 35) does NOT clear the poster —
  reconsidered from an earlier draft of this note.** The poster's entire purpose is
  to be the stable, known-safe backdrop everything else temporarily overlays; Escape
  exists for "something wrong is on screen, make it stop now." Wiping the poster too
  would replace a known-safe image with plain black at exactly the moment a stable
  screen matters most. Escape clears verse/media/announcement/definition/canvas —
  every *temporary* content type — and leaves the poster exactly where section 67.1
  already says it belongs: always there unless something else is deliberately
  covering it.

### 67.3 Data model and WS surface

```ts
// packages/contracts/media.ts (new)
export type PosterShowPayload = { readonly cue: MediaCue } // cue.kind is always "image", enforced at the WS boundary, not re-typed here
```

New WS types (`packages/contracts/ws.ts`): commands `poster:set { mediaCueId: string }`
and `poster:clear` (also broadcast as an event — the same dual command/event reuse
`verse:clear`/`media:clear` already use); event `poster:show { cue: MediaCue }`.

`apps/server/ws/action-registry.ts`: `poster:set` (operator-only, validates a
non-empty `mediaCueId`), `poster:clear` (operator-sendable command, `null` payload,
also server-broadcast), `poster:show` (server-only event, reuses the existing
`isMediaCuePayload` validator for its `cue` field).

`apps/server/core/app-core.ts`: new in-memory `principalPosterCueId: string | null`
and `posterCueIds: Set<string>` (the amendment above — every cue ever appointed via
`poster:set` stays in this set for the rest of the session, making its title
voice-triggerable as a poster from then on). `poster:set` resolves the id via
`mediaLibrary`, rejects (logs, no broadcast) if not found or not `kind: "image"`; on
success, adds the id to `posterCueIds`, sets `principalPosterCueId`, and broadcasts
`poster:show`. The existing voice-triggered-media block (section 60.3, where
`mediaCueDetector.detect()` already runs per transcript) checks `posterCueIds.has(cue.id)`
first — a match routes to the same poster-show logic instead of the normal
`broadcastMedia()` call. `poster:clear` clears `principalPosterCueId` only (not
`posterCueIds` — the appointment persists so the poster can be voice-triggered back
later) and broadcasts `poster:clear`. `onViewerConnected` sends `poster:show`
to a newly-connecting viewer if a poster is currently active — the same late-join
sync every other persistent content type already gets. `showVerse()` — the one
function every verse trigger already funnels through (section 65.8's own reasoning
for why `SessionRecorder` hooks in there) — starts/resets a `verseAutoClearTimer`
whenever `principalPosterCueId` is non-null, firing `broadcastVerseClear()` after
120000ms (2 minutes). No principal poster configured means no timer is ever
started — zero behavior change for existing installs.

`apps/overlay/public/`: a new `#poster-layer` at z-index 0 (below `#media-layer`'s
z-index 1), a plain full-frame `<img>`, shown/cleared by `poster:show`/`poster:clear`.
Escape also calls `clearPoster()`.

`apps/desktop/renderer/`: a new "Principal Poster" card in the Settings view — a
dropdown of imported image cues (reusing the existing Media Library list, filtered
to `kind === "image"`, the same filtering `renderRundownMediaOptions()` already does
for canvas image/background layers) plus "Set" and "Clear" buttons.

### 67.4 New correctness invariants this feature adds

Invariant 25
A verse auto-clear timer only ever fires while a principal poster is configured,
and always resets (not queues) on every new verse shown — never clears a verse that
has already been replaced or cleared by any other means. A manual `verse:clear`,
navigation, or scene transition cancels any pending auto-clear timer, so it can
never fire against stale state.

Invariant 26
The principal poster layer never participates in the hallucination-guard pipeline
and never itself triggers a broadcast beyond `poster:show`/`poster:clear` — it is
purely a persistent visual backdrop, with no interaction with verse detection,
navigation, or the rundown state machine beyond the two both already rely on
(`MediaLibrary.resolve()`, `broadcastVerseClear()`).

### 67.5 Tests required

- `apps/server/ws/action-registry.test.ts`: `poster:set`/`poster:clear`/`poster:show`
  role boundaries and payload validation (a non-image `mediaCueId` is a business-
  logic rejection at the `AppCore` layer, not a schema-validation one — the schema
  only requires a non-empty string id).
- `apps/server/core/app-core.test.ts`: setting a poster broadcasts `poster:show`;
  setting an unknown or non-image id broadcasts nothing and logs; clearing broadcasts
  `poster:clear`; a viewer connecting while a poster is active is synced; showing a
  verse while a poster is active auto-clears after the configured delay (tests use a
  short override, the same pattern `definitionClearMs` already supports); a second
  verse shown before the first's timer fires resets the countdown rather than
  clearing early; a manual `verse:clear` before the timer fires prevents the
  scheduled auto-clear from firing at all (no double-broadcast); showing a verse with
  no poster configured never starts a timer (regression guard for existing
  installs).

### 67.6 Confirms this is approved scope

A principal poster (image-only, in-memory, one at a time) as a new base overlay
layer, and a 2-minute verse auto-clear tied exclusively to having one configured,
reusing the existing z-index stack and `broadcastVerseClear()` path rather than
inventing new precedence rules. A configurable auto-clear duration and cross-restart
persistence are both explicitly left open, not assumed here, per section 67.2.

## 68. Production Audit — Real Bugs Found and Fixed

Everything built through section 67 had been verified with real unit/integration
tests and headless-Chrome screenshots, but never run end-to-end as a real user would:
a real microphone, a real restart, a real OBS instance. The first real usage session
surfaced three genuine production bugs that no amount of mocked-input testing would
have caught — recorded here per this project's own "verify, don't assume" discipline,
so the record shows these were found and fixed deliberately, not silently patched.

### 68.1 MediaLibrary had no persistence at all

`apps/server/media/media-library.ts` held every imported cue's metadata in a plain
in-memory `Map` — `import()` correctly copied the actual file to disk, but the
`{id, kind, title}` record pointing to it lived only in RAM. Every app restart
silently lost every previously-imported media cue, even though the underlying files
were still sitting untouched in the media directory. A stale `media-library.json`
already existed in the userData folder from an entirely different, older prototype
schema (fields like `triggerPhrases`/`transitionStyle`/`isDefault` that match nothing
in the current `MediaCue` contract) — confusingly present on disk, but never read by
any current code, which made this bug easy to miss by inspection alone (it looks like
persistence exists, from a directory listing) and harder to reproduce without
actually restarting a real running instance.

**Fixed**: `MediaLibrary` now persists a `media-cues.json` file (deliberately a new,
distinct name from the stale prototype file, to avoid any future confusion between
the two) inside its own `mediaDir`, using the exact same atomic-write discipline
`ConfigStore` already established (temp file + fsync + rename). A new `load()`
method, called once at startup in `apps/desktop/main/index.ts` right after
construction — mirroring `ConfigStore.load()`'s own explicit call site — reads it
back in. A missing or corrupt metadata file is not a startup failure (same
recoverable-over-blocking philosophy as `ConfigStore`'s own corruption handling):
the operator can always re-import.

### 68.2 The silence gate's default threshold was untested against real hardware

`apps/server/audio/silence-gate.ts`'s own doc comment already admitted this: the
default RMS threshold (500) was "a conservative v1 placeholder... no real
microphone/hardware has been exercised yet." Measuring against a real microphone
confirmed the risk was real, not theoretical: ambient room noise alone (no one
speaking) averaged ~1100 RMS, but with enough variance that roughly half of
individual frames still measured under 500 — meaning normal speech from a quieter
speaker, a quieter room, or a less sensitive microphone could plausibly fall under
the threshold and be silently discarded before ever reaching Groq. From an operator's
seat, a silently-discarded frame is indistinguishable from "the microphone doesn't
work."

**Fixed**: lowered the default to 150, biasing toward forwarding borderline audio.
The cost of a false positive (an occasional wasted Groq call on genuine silence,
returning empty/irrelevant text `resolveTranscriptVerses` simply finds no verse in)
is negligible; the cost of a false negative (real speech silently discarded) is total
pipeline failure from the operator's point of view. Still not a scientifically final
value — see 68.3 below for what actually closes that gap.

### 68.3 No way to observe whether the microphone was actually registering anything

`apps/desktop/renderer/index.html`'s mic-visual bars (`#mic-visual .mic-bar`) played a
canned CSS `@keyframes` bounce animation whenever `.active` was set — unconditionally,
regardless of whether the silence gate was forwarding real audio or rejecting silence
every single frame. An operator had no way to visually distinguish "my voice is
registering, nobody's spoken a verse yet" from "the gate is silently rejecting
everything I say" — both looked identical.

**Fixed**: the bars are now a real, live level meter. `dashboard.js` computes the RMS
of each captured frame on the exact same Int16 scale `SilenceGate` evaluates against
(`computeRmsInt16()`, deliberately duplicating `silence-gate.ts`'s own `computeRms()`
formula — the established no-build-step duplication precedent, e.g.
`float32ToInt16()` elsewhere in this same file), and drives each bar's height directly
from it with peak-hold-and-decay smoothing. This doesn't just fix the mic — it makes
the *next* audio-related bug like 68.2 self-diagnosable from the dashboard alone,
without needing to read server logs or measure hardware externally.

### 68.4 No way to actually connect a real OBS instance to the app

The overlay's HTTP URL (`http://127.0.0.1:<port>/index.html?token=<viewerToken>&wsPort=<wsPort>`)
already existed and was already correct — `apps/desktop/main/index.ts`'s
`createOverlayWindow()` uses this exact URL for the in-app local preview window. It
was never surfaced anywhere in the dashboard for the operator to copy into a real
OBS Browser Source, though. Short of reading this project's own source code to find
the hardcoded port and manually reconstructing the token-bearing URL, there was no
way for an operator to connect real OBS to this app at all.

**Fixed**: a new "OBS Overlay" card in the Settings view (mirroring the existing
Phone Remote panel's exact copyable-URL-plus-Copy-button pattern) shows this URL with
a one-line instruction ("Sources → + → Browser Source → URL"). `startServices()`
returns it alongside the existing `remoteUrl`/`allowPhoneRemote` fields, and
`get-startup-status` exposes it the same way, so it's populated identically on first
launch and on every subsequent app start.

### 68.5 Tests added

- `apps/server/media/media-library.test.ts`: a cue imported by one `MediaLibrary`
  instance is visible to a fresh instance after `load()` (the restart-survival
  regression test); `load()` with no metadata file yet or a corrupt one does not
  throw; multiple imports across simulated restarts all survive, not just the most
  recent one.
- `apps/server/audio/silence-gate.test.ts`: the default threshold now forwards a
  moderate-volume frame that the old (500) default would have rejected — pins the
  lowered value so a future change can't silently re-tighten it.

No new test coverage was written for 68.3/68.4 (client-side visual/UX fixes verified
by direct interaction with a real running instance, not unit-testable in isolation)
— consistent with this project's existing convention of headless-Chrome/live-instance
verification for renderer-only changes.

## 69. Combined Overlay Preview — the In-App Preview Window Is Gone

Live-testing turned up a UX complaint the audit above didn't cover: `createOverlayWindow()`
(section 6.3) opened the overlay preview as a *second*, separate OS window alongside the
main dashboard. Live use showed this was simply unwanted — a second window to manage,
easy to close accidentally, and disconnected from the dashboard it's meant to accompany.
Separately, the Live view's own "LIVE PREVIEW" panel was never a real preview at all: it
was a hand-rolled re-implementation covering only verse and announcement text
(`showLiveVerse`/`showLiveAnnouncement` in `dashboard.js`), and had already silently
drifted out of sync with reality — it had no rendering at all for media, posters, or
canvas scenes, all added in later sections.

**Fixed**: `createOverlayWindow()` and the separate `overlayWindow` `BrowserWindow` are
removed entirely. The Live view's preview panel now embeds the real overlay page — the
exact same page StaticServer serves to OBS — in a sandboxed `<iframe>`
(`#overlay-preview-frame`), pointed at the same `overlayUrl` the OBS settings card
already showed (section 68.4). This is not a second implementation to keep in sync: the
iframe opens its own independent WS connection (as a `viewer`, via the URL's own
token/wsPort query params, exactly like a real OBS Browser Source would) and renders
through the actual `overlay.js`, so it can never drift from what the audience sees.
`dashboard.js`'s CSP gained `frame-src http://127.0.0.1:*` to allow it — loopback-only,
the same trust boundary the WS connection already uses.

The now-redundant mimic functions (`showLiveVerse`'s DOM manipulation, `clearLiveVerse`,
`showLiveAnnouncement`) were removed along with their backing `#live-verse-*` elements.
`showLiveVerse()` keeps exactly one real side effect — clearing a pending-confirmation
prompt a real `verse:show` always supersedes — everything else is now the iframe's job.
The pending-verse-confirmation banner (an operator *action* prompt, not a preview of
overlay state) is unaffected and stays in the Live view alongside the embedded frame.

## 70. Transcription Visibility & Latency Budget

A second live-testing finding, more serious than 69: the operator dashboard had **no
way to see what the ASR actually transcribed, ever**, for any real (non-partial)
transcript. `AppCore`'s `asr.onTranscript()` handler (wired in `startAppCore()`) fed
every transcript into verse detection, media/glossary/navigation matching, and sermon
notes — but never broadcast the transcript's own text to any client. The WS contract's
only transcript event, `transcript:partial`, was validated (`isTranscriptPartialPayload`
in `action-registry.ts`) to strictly require `state === "partial"` — and `GroqProvider`,
v1's only `AsrProvider`, documents that it **never** emits `state: "partial"` at all
(Groq's transcription API is a batch endpoint with no interim-result concept). The two
facts combined meant this channel was dead code by construction: nothing could ever
legally flow through it. From the operator's seat, the mic level meter (section 68.3)
moved with real speech, but the last-transcript field never updated for anything except
a verse actually being detected — no way to judge transcription accuracy, or how long
it was taking.

**Fixed**: added `transcript:final` as a proper, distinct WS event
(`isTranscriptFinalPayload`, mirroring `isTranscriptPartialPayload` but requiring
`state === "final"`) — the honest counterpart for what `GroqProvider` actually produces,
rather than relaxing `transcript:partial`'s validator to accept a mislabeled final
result. `asr.onTranscript()` now broadcasts every transcript (`transcript:partial` or
`transcript:final`, branching on `transcript.state`) as the *first* thing it does, before
any of the async verse-resolution work — the fastest possible signal back to the
operator, not something waiting behind it. `dashboard.js` merges both event types into
one handler updating the "Last transcript" field, and `verse:show` no longer overwrites
that field with verse text (a pre-existing conflation) — it now always reflects the raw
ASR output, matching what its own label says.

**Latency budget, confirmed with the user**: speech-to-overlay must stay under 5 seconds
end to end, ideally less. `GroqProvider` buffers audio and flushes a chunk to Groq's
batch endpoint once `chunkDurationMs` has accumulated (`groq-provider.ts`) — this
buffering delay is the single largest, most controllable component of the budget; Groq's
own inference on a short clip is typically well under a second, and everything after a
transcript arrives (verse resolution, WS broadcast, overlay render) is near-instant.
`DEFAULT_CHUNK_DURATION_MS` is lowered from 4000ms to 2000ms — worst-case buffering plus
a real API round trip now lands comfortably under the 5s ceiling with margin, while still
giving Whisper enough audio context to transcribe short phrases (a spoken verse
reference or cue title) accurately. Going shorter was considered and rejected: it
multiplies API call volume for no latency win once network/inference time dominates
anyway, and risks truncating words at chunk boundaries.

### 70.1 Tests added

`apps/server/ws/action-registry.test.ts`: `transcript:final`'s validator accepts a real
final transcript and rejects one mislabeled as partial (or otherwise malformed); the
fixed-set registry-keys test includes it; a role-boundary test confirms no inbound
sender (operator or viewer) may send it, matching every other server-only event.
`groq-provider.test.ts`'s existing tests were unaffected — they already pass
`chunkDurationMs` explicitly rather than relying on the default.

## 71. Sermon Notes Default Model — Account-Tier Access, Not a Wrong Model ID

Live testing with the transcription pipeline now visibly working (section 70) surfaced
a real, repeating failure once sermon notes tried to summarize: `sermon-notes.summarize-
failed` — `"The model llama-3.3-70b-versatile does not exist or you do not have access
to it."` Checked directly against Groq's own current model documentation before
concluding anything (this project's standing "verify, don't assume" discipline for
external APIs): `llama-3.3-70b-versatile` **is** still listed as a current production
model there. That rules out a stale/deprecated model id as the cause — the far more
likely explanation is Groq gating access to its larger models by API key/account tier,
which this specific key doesn't clear, while smaller production models are typically
available regardless of tier.

**Fixed**: `SermonNotesGenerator`'s default model changes from `llama-3.3-70b-versatile`
to `llama-3.1-8b-instant` — the smallest current production Llama model on Groq, so far
more likely to be usable on any key, and comfortably capable for a 3-5 bullet-point
summarization task that never needed a 70B model's capacity. `model` was already a
constructor option (`main/index.ts` was just never passing one, always taking the
default); no other wiring changes. This is an account-entitlement issue on Groq's side,
not something a code change can fully guarantee fixed for every possible key — if
`llama-3.1-8b-instant` also fails with the same "no access" error for a given key, that
points at the Groq account itself (billing/verification status), worth checking directly
on Groq's console, rather than at this app.

No test pinned the old default model string (`sermon-notes-generator.test.ts` only
asserts `typeof body.model === "string"`), so this change needed no test updates.

## 72. Detection Robustness & Bilingual Reference Display

Three more findings from the same live-testing session, all pointing at the same
theme: recognition was too brittle against how people actually speak and how ASR
actually transcribes, and the overlay's reference line didn't match its own bilingual
promise.

### 72.1 Real book names transcribed lowercase were silently missed

`RegexDetector`'s pattern required the book-name group to start with an uppercase
letter (`\p{Lu}`), relying entirely on Whisper capitalizing spoken book names
correctly. Several real books double as ordinary words in both languages ("Job",
"Acts", "Mark", "Numbers", "Actes") and are routinely transcribed lowercase
mid-sentence — the reference was lost silently, with no error, indistinguishable from
never having been detected.

**Fixed**: relaxed the book-name group to `\p{L}` (any letter, either case). This does
not reopen the "detector doesn't know which book names are real" boundary
(ARCHITECTURE.md sections 12.2/14/15) — existence validation stays entirely
`KnownValidVerseIndex`'s job downstream. A small, fixed `STOPWORDS` set (common short
English/French function words — "at", "the", "le", "de", ...) prevents this relaxation
from resurrecting the "the meeting starts at 3:16 today" false-candidate case the
capitalization requirement used to filter out as a side effect; this is a generic
function-word list, not book-catalog knowledge.

### 72.2 French "next verse"/"next chapter" only covered one word order

`NavigationCommandDetector`'s French phrases only covered "X suivant" (noun-first —
"verset suivant"). French equally naturally allows "prochain X" (adjective-first — "le
prochain verset"), which produced no command at all. **Fixed**: added "prochain
verset"/"prochain chapitre" alongside the existing "suivant" phrases.

### 72.3 The overlay's reference line ignored bilingual mode entirely

In bilingual display mode the verse text correctly shows French (primary) with English
underneath (secondary, via `LocalizedVerseSource`) — but the reference line
(`#verse-reference`) always showed only the canonical English book name regardless of
mode, e.g. a French primary verse under the label "John 3:5". A viewer confirmed this
reads as a mismatch/bug, not a deliberate choice.

**Fixed**: a new `FRENCH_BOOK_NAMES` table (canonical English id -> proper French name,
with accents/capitalization restored — deliberately separate from
`FRENCH_BOOK_ALIASES` in `regex-detector.ts`, which strips accents for matching and
isn't fit for display) is duplicated into `overlay.js` and `dashboard.js` (the
established no-build-step "duplicated, not shared" precedent). `verse.secondary`'s
presence is the same signal `LocalizedVerseSource` already uses for "bilingual mode is
active" — when present, the reference line shows both names ("Jean 3:5 · John 3:5",
French first to match the primary/secondary text hierarchy); otherwise unchanged.
Applied to both the overlay's `showVerse()` and the dashboard's pending-verse-
confirmation banner (`showPendingVerse()`), the same `Verse` shape in both places.

### 72.4 Tests added

`regex-detector.test.ts`: a lowercase real book name ("job 3:16", "acts 3:16") is now
detected; the existing "at 3:16" false-candidate test is retitled to reflect that
STOPWORDS, not capitalization, is now what excludes it.
`navigation-command-detector.test.ts`: "prochain verset"/"prochain chapitre" trigger
the same commands as their "suivant" counterparts.
No test coverage for 72.3 (client-side rendering, verified by reading the two
duplicated tables against each other and against `BOOK_CATALOG`'s id list directly) —
consistent with this project's convention for renderer-only display changes.

## 73. Hallucinated-Language Transcripts & Activity Log Layout

Two more live-testing findings once the transcript pipeline became visible (section 70)
made these two failure modes visible for the first time — neither is new, both were
simply invisible before.

### 73.1 Whisper occasionally hallucinates fluent text in an unspoken language

Confirmed directly: fed unclear or ambient audio, Groq's Whisper endpoint sometimes
returns fluent-looking text in a language nobody actually spoke (Chinese, in the
reported case) rather than empty or garbled output — a known category of Whisper
failure, not something specific to this app's audio pipeline. This app's confirmed
audience is French/English only. Whisper's `language` parameter can't express "either
of these two, never anything else" (it accepts exactly one hint per request), and
hard-coding either language would degrade accuracy for genuine speech in the other —
not an acceptable tradeoff for a bilingual church.

**Fixed**: French and English are both written entirely in Latin script, so any
non-Latin-script character in a returned transcript is unambiguous noise, never a
legitimate result in either supported language. `GroqProvider.flush()` now checks the
transcribed text against `NON_LATIN_SCRIPT_PATTERN` (CJK, Japanese kana, Hangul,
Cyrillic, Arabic, Hebrew, Thai, Devanagari) before emitting anything — a single matching
character drops the whole chunk. This is not treated as an ASR error (`onError` is not
called): from the operator's perspective it's indistinguishable from a quiet moment
producing nothing, which is the correct framing, not a failure to surface.

### 73.2 The Activity log had no bounded height, so it grew the whole page

`dashboard.js`'s `log()` already capped retained entries at 50 and `#log` already had
`overflow-y: auto` — but the Live view's grid rows below the embedded preview are
`auto`-height, so nothing was ever actually constraining `#log`'s height for that
`overflow` to apply against. A growing log just made its card, and the whole page,
taller — confirmed materially worse once every transcript started being echoed here too
(section 70's fix), which multiplied how often new lines arrived while speaking.

**Fixed**: `#log` gets an explicit `max-height` (~5 lines) independent of the
surrounding grid, so it scrolls internally regardless of the grid's own sizing. Nothing
about retention changed — all 50 entries are still there, a scroll away, not discarded.

### 73.3 Tests added

`groq-provider.test.ts`: a transcript that's entirely non-Latin script is dropped with
neither `onTranscript` nor `onError` firing; a transcript mixing real French/English
text with even one stray non-Latin character is also dropped whole (not partially
cleaned), confirming the deliberately conservative "any match rejects the chunk" rule.
No test coverage for 73.2 (CSS-only layout fix) — consistent with this project's
convention for renderer-only display changes.

### 73.4 Reported but not independently reproducible: a spoken reference that didn't show

Also reported in the same session: a spoken Bible reference that didn't appear on the
overlay. Without the exact transcript text, root cause couldn't be confirmed directly —
but two fixes landed in this same batch that directly address the two most likely
causes: 72.1 (a lowercase-transcribed book name being silently unmatched) and 73.1 (the
chunk containing that reference being entirely discarded as a hallucinated-language
false positive, if Whisper mis-transcribed part of it into another script). If a
reference is still missed after this, that points at a third, not-yet-identified cause
worth capturing with the exact transcript text next time.

## 74. Production Audit (commit dfb6261) — Media Library Findings

A follow-up audit against commit dfb6261 found the media grid itself hadn't been
exercised with real content — every prior test/screenshot used tiny placeholder files.

### 74.1 The media grid never showed the actual imported content

`renderMediaGrid()` in `dashboard.js` rendered `mediaIconSvg(cue.kind)` for every tile —
the same generic per-kind icon regardless of what was actually imported. Two identical-
looking image tiles were indistinguishable without opening them; an operator managing a
real library (product photos, slide variants, service posters) had no visual way to
tell them apart at a glance.

**Fixed**: image cues render a real `<img src="<origin>/media/<id>">`; video cues
render a real `<video preload="metadata">` (its first frame, no autoplay); audio keeps
the icon (no meaningful still frame exists for it). The dashboard is loaded via
`file://` (`main/index.ts`'s `loadFile()`) — a different origin from the static server
that actually serves `/media/<id>` — so a bare relative path would silently fail; the
origin is derived from the same `overlayUrl` the OBS settings panel and embedded
preview iframe already use (`setMediaOrigin()`), never a second guess at the port.

**A second, related bug found only by actually loading a real image**: the CSP's
`default-src 'none'` had no `img-src`/`media-src` override, so every thumbnail was
silently blocked — not a broken-image icon, a permanently blank tile that looked like a
dark placeholder rather than an error. Confirmed by checking `naturalWidth`/`naturalHeight`
directly (both 0 despite `img.complete === true`, the signature of a failed load) before
concluding the feature worked. Fixed by adding `img-src 'self' http://127.0.0.1:*;
media-src http://127.0.0.1:*` to the CSP, loopback-only like every other origin
allowance in this file.

Tile size (`.media-grid`'s `minmax(92px, 1fr)`) was also bumped to `minmax(180px, 1fr)`
— a real thumbnail is only worth showing if it's actually recognizable at a glance.

No new automated test: this is a renderer-only visual change, verified live (CDP
screenshot + `naturalWidth` check against a real imported image) rather than unit-
tested, consistent with this project's established convention for renderer-only
display changes (68.3/68.4/72.3/73.2).

### 74.2 No way to fix a media import mistake — title at import, or after the fact

Two related gaps, both centered on the same problem: a cue's title is also its voice-
trigger phrase (section 60.3), so getting it wrong is not cosmetic — it changes what
speaking that phrase does.

`deriveTitleFromFilename()` silently became a cue's permanent title with no
confirmation step at all — an operator importing "IMG_4821.jpg" got exactly that as
its voice trigger, with no chance to review or edit it before the file was copied in.
**Fixed**: `import-media-file` now only picks the file and returns a suggested title;
a new renderer-side confirm/edit dialog (no native alternative exists with an editable
text field) shows it, pre-filled but editable, before `confirm-media-import` completes
the actual copy. The operator's original filesystem path is still never sent to the
renderer at any point (section 60.4's boundary, unchanged) — the main process holds it
in `pendingMediaImport` between the two steps.

Separately, an operator who noticed a title mistake **after** import — or imported the
wrong file entirely — had no fix short of restarting the app and hoping the mistake
didn't survive in the persisted metadata. **Fixed**: `MediaLibrary` gained
`rename()`/`remove()` (same duplicate-title/empty-title rules as `import()` — a rename
is the same cue with a different title, not a weaker case); the dashboard exposes both
as always-visible per-tile buttons (a pencil and a trash icon, mirroring the existing
always-visible poster-pin convention rather than hiding them behind hover). Renaming
reuses the same confirm/edit dialog import uses, just pre-filled with the current title
instead of a filename-derived suggestion. Deleting asks for confirmation first (a real,
irreversible file removal) and — if the cue being deleted is the current principal
poster or the cue currently on screen — proactively sends `poster:clear`/`media:clear`
first, so removing a live cue can never leave a dangling reference on the overlay.

A confirmed, unrelated platform-dependence bug was fixed alongside this:
`media-import.ts` imported `basename`/`extname` from the platform-dependent `node:path`
rather than explicitly `node:path/win32`, even though this app only ever receives
Windows-shaped paths from Electron's native dialog (its only supported OS). Verified
directly rather than assumed: on this actual Windows runtime the existing full-path
test already passed, since Node's `node:path` auto-selects `win32` behavior when
`process.platform === "win32"` — so this was hardened for correctness independent of
the host platform, not a regression fix for an currently-observed failure.

Tests added: `media-library.test.ts` covers `rename()` (persists across a restart,
rejects an empty title or a collision with a *different* cue, allows a no-op rename to
the cue's own current title, throws for an unknown id) and `remove()` (deletes both the
metadata and the actual file from disk, persists across a restart, is a safe no-op for
an unknown id). `media-import.test.ts`'s existing full-Windows-path test needed no
changes — it already covered this exact scenario.

### 74.3 A verse resolution failure was silently invisible, and a verse-resync gap was found and fixed

Two related findings while investigating "a spoken reference sometimes doesn't appear
on the overlay."

**Diagnosability first**: `resolve-verse.ts`'s negative-cache short-circuit
(`if (cache.isNegativelyCached(...)) return null`) had no log at all, unlike the
`circuit-open` case immediately below it. A reference that failed once (a transient
network hiccup against the bilingual API, section 63) is silently suppressed for every
repeat within `DEFAULT_NEGATIVE_TTL_MS` (5 minutes) — even though the detection itself
was already logged upstream in `processTranscript`, making this indistinguishable from
"never detected at all" without a log at the exact point the suppression happens.
**Fixed**: logs `component: "verse-resolver", event: "suppressed-negative-cache"` with
the reference and remaining suppression time, at the same `warn` level as `circuit-open`.
Getting the remaining time required a small addition to the cache layers themselves:
`LruTtlCache.getRemainingTtlMs()` (read-only — does not touch LRU recency, unlike `get()`)
and `VerseCache.negativeCacheRemainingMs()`, both using the cache's own injected clock
so the value stays correct under a test-injected clock too.

**A real, structural resync gap, found while checking that hypothesis**: `onViewerConnected`
only ever resynced `lastShownVerse` to a reconnecting viewer inside the
`rundownState.interrupted` branch. If no rundown was loaded at all — the common case for
a live service using only voice-detected/manually-overridden verses, no rundown feature
in use — a verse currently showing was **never** resynced to a reconnecting viewer, full
stop. Combined with the bounded exponential-backoff WS reconnect (commit 362e51d,
section 48), a dropped OBS/overlay connection reconnecting while a verse was showing
would silently never see it again until the next detection — a concrete, previously-
unfixed explanation for an intermittently "missing" verse that genuinely had been
detected. **Fixed**: added an `else if (lastShownVerse)` branch alongside the existing
rundown-state check, firing only when no rundown is active (the rundown-verse-scene and
rundown-interrupt cases were already correctly handled and are unaffected — no duplicate
sync introduced for either).

Tests added: `lru-ttl-cache.test.ts` (`getRemainingTtlMs()` reports correctly against
an injected clock, returns undefined for a missing/expired key, and is confirmed
read-only with respect to LRU eviction order); `verse-cache.test.ts`
(`negativeCacheRemainingMs()` end to end, including that a fresh positive result clears
it); `resolve-verse.test.ts` (the suppression log fires with the right fields on a
second lookup, and — unchanged — the first, fresh "not found" still logs nothing);
`app-core.test.ts` (a viewer connecting while a verse is showing with **no rundown
loaded at all** is resynced with `verse:show` — the exact scenario that was previously
unhandled, alongside the pre-existing interrupt-case test).

### 74.4 The language-hallucination filter (section 73.1) had no way to confirm it was working

Section 73.1's fix (dropping any transcript containing non-Latin script) shipped with
no log at all — a deliberate choice at the time ("indistinguishable from a quiet moment
producing nothing"), but that same silence means there was no way to confirm, from logs
alone, whether a report of "the hallucinated-language bug is still happening" was
against this exact fix or an earlier build without it.

**Fixed**: `GroqProvider` takes an optional `logger` (same "absent by default, present
capability" pattern as `onError`/`getTranslationId` elsewhere — nothing downstream is
forced to handle a logger it doesn't have). When a chunk is dropped for non-Latin
script, it logs `component: "asr", event: "transcript.non-latin-script-dropped"` with
the rejected text truncated to 80 characters — `debug` level, deliberately not `warn`,
since this is expected routine filtering, not a fault; it stays silent at this app's
`minLevel: "info"` default and only appears if that's intentionally lowered to
investigate a specific report. `main/index.ts` now passes its existing `logger` through
to `GroqProvider`'s constructor (previously constructed with only `apiKey`).

Tests added: `groq-provider.test.ts` covers the debug log firing with a truncated
preview on a dropped chunk, confirms a normal accepted transcript logs nothing (the
trace is drop-only, not a log of everything), and confirms a dropped chunk still
doesn't throw when no logger is configured at all.

## 75. Proposed — Merging Media Library and Scene Editor into One "Studio" View

**Status: proposal only. No code has been written against this section. Per AGENTS.md
section 4, this note is meant to be read and approved before any of it is built** — the
data model already supports everything described below, but that is exactly why this
needs a deliberate decision rather than being treated as a natural next increment: it's
a real scope/workflow change (two dashboard views become one, with a new drag-and-drop
interaction), not a bug fix.

### 75.1 The problem this solves

Today, `#nav-media` and `#nav-rundown` (section 66, Phase 1's sidebar app shell) are two
separate full-screen views. Building a canvas scene that uses an imported image or video
(`CanvasImageLayer`, or a video/image `CanvasBackgroundLayer`) requires the operator to
already know the exact media cue exists, switch to the Rundown view's canvas editor,
open its media picker (a `<select>`, per section 66's Phase 4 build), and pick it by
title from a dropdown — never seeing the actual thumbnail (now real, per section 74.1)
at the moment of picking. Renaming that same cue (section 74.2) requires switching back
to the Media view entirely. The two views hold pieces of what is, in practice, one
workflow — "build a scene using my imported media" — with a screen switch in the middle
of it every time.

### 75.2 What already exists — nothing new to invent in the data model

`packages/contracts/rundown.ts`'s `CanvasLayer` union already covers everything this
proposes to make easier to reach:

- `CanvasImageLayer` (`mediaCueId` + `mediaKind: "image" | "video"`) — a media item
  placed as a foreground layer.
- `CanvasBackgroundLayer` (`color: string | null` OR `mediaCueId`/`mediaKind`, mutually
  exclusive) — a full-bleed background, which is already just "a background layer whose
  media happens to be a video" for an animated background. No new layer kind, no new
  field, no contract change.
- `CanvasTextLayer` is unaffected by this proposal entirely.

This note is about **reachability and workflow**, not data model — everything it
describes is already expressible today via the existing canvas editor's own
add-layer/media-picker flow (section 66, Phase 4). What changes is how directly an
operator gets from "I have this image" to "it's a layer on my scene."

### 75.3 The proposed design

One "Studio" view replaces the separate Media and Rundown sidebar entries
(`#nav-media`/`#nav-rundown` become a single `#nav-studio`, or `#nav-rundown` absorbs
`#nav-media`'s content — naming and exact sidebar structure is an implementation
decision, not part of what needs approval here). Inside it: a media library panel (the
real-thumbnail grid from section 74.1, including its rename/delete actions from 74.2)
docked to one side, and the existing canvas scene editor stage (section 66, Phase 4) on
the other — an OBS-style layout, library on the left, canvas on the right.

Dragging a tile from the library panel onto the canvas stage:

- Dropped onto empty canvas space → creates a new `CanvasImageLayer` at the drop
  position, sized to a sensible default, using that cue's `id`/`kind`.
- Dropped onto the stage's background region specifically (a distinct drop target, not
  just "anywhere with no layer under the cursor" — needs its own precise definition at
  build time) → sets/replaces the scene's `CanvasBackgroundLayer`.

This is additive to the existing add-layer flow, not a replacement for it: the
canvas editor's own "+ Image layer" button and its `<select>`-based media picker
(section 66 Phase 4) still work exactly as they do today, for an operator who prefers
that path or is on a device without convenient drag-and-drop. Renaming a cue happens
directly in the docked library panel, using the exact same dialog section 74.2 already
built — no separate "enter rename mode" step for Studio specifically.

### 75.4 Resolved open questions from a plain merge

- **The canvas editor's own "real pixels" gap** (section 66 Phase 4's documented
  limitation: layer previews inside the editor are labeled placeholder boxes, not real
  images, because the dashboard is `file://` and can't resolve `/media/<id>` on its
  own) is **already independently fixed** by section 74.1's `mediaOrigin` mechanism —
  the same absolute-origin technique the media grid's thumbnails now use applies
  identically to the canvas editor's own layer previews. Worth doing either as part of
  this merge or as its own small, separate fix beforehand; either way, it stops being a
  "known simplification" once `mediaOrigin` is in reach of the canvas editor's own
  render code too.
- **Drag source vs. drop target** — the library panel drag needs real `dragstart`/
  `dragover`/`drop` wiring (or an equivalent pointer-based implementation, matching the
  canvas editor's own existing hand-written pointer-capture approach rather than mixing
  the two interaction models); this is new interaction code, not a reuse of the
  editor's existing drag-to-move-a-layer logic (which drags an existing layer, not a
  library tile into a new one).

### 75.5 Explicitly out of scope for this note

- Any change to `CanvasLayer`'s shape, or to the WS/contracts layer at all.
- Multi-select drag (dragging several tiles onto the canvas at once).
- A different visual design for the library panel than section 74.1's existing grid —
  it's proposed to be reused as-is, docked, not redesigned.
- Deciding the exact sidebar/nav-item naming (`#nav-studio` vs. relabeling
  `#nav-rundown`) — a naming detail for build time, not an architectural question.

### 75.6 What approval means

Approving this section means: build one Studio view combining the existing media grid
and canvas editor with drag-to-place wiring between them, reusing every existing
component (thumbnails, rename/delete dialog, canvas editor, `CanvasLayer` contract)
as-is. It does not mean any specific button layout, drag-target hit-testing precision,
or sidebar copy is locked in — those remain implementation details for whoever builds
it. No code against this section should land before this note itself has been read and
explicitly approved, per AGENTS.md section 4 and this project's own established
practice of an architecture note preceding a real scope change (e.g. section 66.1's
explicit supersede-and-confirm before the canvas editor itself was built).

## 76. Silence Gate Auto-Calibration

Confirmed with the user (an "innovating ideas" follow-up to the section 68.2 fix, not
a bug report): the silence gate's threshold was, and until this section remained, one
fixed global constant (150) tuned from a single room's measurement. A quiet chapel and
a hall with HVAC noise genuinely need different thresholds — no single hardcoded number
is correct for both, and the section 68.2 fix could only ever pick a value that erred
toward one failure mode (discarding real speech) over the other (wasting API calls on
noise), never actually solve the underlying mismatch.

**What it does**: `mic:start` now begins a ~1.5-second calibration window before any
audio is actually screened for real. During that window, every incoming frame's RMS is
measured but nothing is forwarded to ASR — once enough audio has accumulated
(`calibrationDurationMs` worth, default 1500ms), the gate derives a new threshold from
the measured ambient average (`ambientAverage × 1.5`, clamped to `[80, 2000]`) and
resumes normal gating with it. `SilenceGate.startCalibration()` can be called again on
a later `mic:start` (a new service, a different day, possibly a different room) without
reconstructing the gate — each calibration is independent and overwrites the prior
threshold.

**Why the 1.5x multiplier, not something tighter to the ambient average**: half of
ambient frames are already below their own average by definition, so a threshold set
AT the average would still reject a coin-flip's worth of pure silence while very likely
still accepting real speech (reliably louder than ambient noise). This is a modest
margin, deliberately biased toward forwarding borderline audio — the same asymmetric-
cost reasoning section 68.2's lowered default used (a wasted ASR call on residual noise
is cheap; discarding real speech is not).

**Why a floor and ceiling on the calibrated value**: a calibration window is a single
sample of a few seconds, not a robust statistical estimate. A near-silent room could
calibrate to a near-zero threshold that then forwards electrical hum as "speech"; a
loud transient exactly during calibration (a door slam, a mic bump) could calibrate to
a threshold so high it then rejects real speech for the entire rest of the session. The
clamp (`[80, 2000]`) keeps a bad calibration window from producing a worse outcome than
the old fixed default ever did.

**Operator-visible, not a silent delay**: `status:update` gained two additive optional
fields, `micCalibrating`/`micThreshold` (same additive philosophy `Verse.secondary`
already established). The dashboard shows a "Calibrating to room noise…" line for the
duration of the window — without it, 1.5 seconds of the mic visibly doing nothing right
after pressing "Start listening" would read exactly like the original "the mic doesn't
work" complaint this whole feature exists to prevent a repeat of. The activity log also
records the resolved threshold once calibration finishes, for the same diagnosability
reasoning as section 74.4's ASR debug log — an operator (or a future debugging session)
can see what the gate actually calibrated to, not just that calibration happened.

`SilenceGate`'s constructor now accepts either a bare number (every existing call site,
tests included, needed zero changes) or an options object
(`{ threshold?, calibrationDurationMs? }`) for the new capability, matching the
"additive, no forced migration" pattern this codebase already uses for optional
capabilities elsewhere (`onError`, `getTranslationId`).

### 76.1 Tests added

`silence-gate.test.ts`: the bare-number constructor form still works; every frame is
rejected during calibration regardless of loudness; calibration finishes once enough
audio accumulates and derives the documented `1.5x` threshold; the floor and ceiling
clamps are exercised directly (a near-silent and a very-loud calibration window each
produce the clamped value, not the raw arithmetic one); calibration frames count in the
running metrics as rejected; normal gating resumes correctly with the new threshold
immediately after; a second `startCalibration()` call cleanly discards an in-progress
or completed prior calibration rather than being influenced by it.

`app-core.test.ts`: an end-to-end test confirms `mic:start` broadcasts the
`micCalibrating: true` status, forwards nothing to the injected `AsrProvider` while
calibrating (even a loud frame), broadcasts `micCalibrating: false` with a real
threshold once calibration finishes, and that normal forwarding resumes immediately
after.

`action-registry.test.ts`: `isStatusUpdatePayload` accepts the new optional fields and
rejects wrong-typed values for either, and — unchanged — still accepts a bare
`{ asrHealth }` payload with neither field present.

## 77. Offline Bible Fallback (French)

User-requested "innovating ideas" follow-up. This app's confirmed primary audience is
French-speaking churches, and its live French verse source (`GetBibleVerseSource`,
section 63.1) depends entirely on a network connection and an external API being
reachable — a venue's own internet dropping, or the API having an outage, previously
meant French verse resolution simply stopped working for as long as that lasted, with
no recovery until connectivity returned.

**What it does**: `apps/server/verse/data/fra_lsg.json` bundles the full Louis Segond
1910 text (the same public-domain translation `GetBibleVerseSource` fetches live —
verified directly against the file's own structure and a real spot-check, e.g. John
3:16, before building anything on top of it; same "verify, don't assume" discipline
`BOOK_CATALOG`'s own KJV source comment already documents). `OfflineVerseSource` reads
it (via `loadOfflineBibleData()`, called once at startup, mirroring
`MediaLibrary.load()`/`ConfigStore.load()`'s own explicit-load pattern) and resolves
references from it — a pure in-memory lookup, never a network call, so it can never
itself be the thing that fails. `OfflineFallbackVerseSource` wraps the live
`GetBibleVerseSource` with it: `main/index.ts` now constructs the French source as
`OfflineFallbackVerseSource({ primary: GetBibleVerseSource, offline: OfflineVerseSource })`
and hands that to `LocalizedVerseSource` exactly where a bare `GetBibleVerseSource`
used to go — `LocalizedVerseSource` needed zero changes, since it only ever calls
`getVerse()` on its wrapped sources.

**Why this wrapper holds its own `CircuitBreaker`, separate from `resolveVerse()`'s
own**: once wrapped, this source practically never throws upward — a primary failure
always resolves via offline instead. Without its own breaker, `resolveVerse()`'s outer
circuit-breaker check would see only successes and keep letting every single
detection re-attempt a live API that's confirmed down. The inner breaker keeps that
"stop hammering a known-down service" protection where it belongs, while still
guaranteeing the operator-facing outcome (a French verse still resolves) that section's
own point is about.

Bundled as a source-tree static asset, not compiled by `tsc` into `dist` — the exact
same pattern `apps/overlay/public` and `apps/desktop/renderer` already use for shipped
files that aren't TypeScript. `apps/server/verse/data/**/*` was added to
electron-builder's `files` list in `package.json` alongside them. Loading the bundled
file failing at all (a real packaging bug, not a legitimate runtime state) degrades to
the plain unwrapped `GetBibleVerseSource` rather than blocking app startup — logged
loudly, but the app still functions exactly as it did before this feature existed.

### 77.1 A real, pre-existing gap this surfaced: BOOK_CATALOG's KJV versification doesn't match Louis Segond's

Building a rigorous cross-check test (comparing the offline data's actual chapter/verse
structure against `BOOK_CATALOG`, rather than trusting the bundled file blindly) found
**106 chapters** — the overwhelming majority in Psalms, plus scattered others across
Exodus, Leviticus, Numbers, 1 Samuel, 1 Kings, 2 Chronicles, Job, Ecclesiastes, Song of
Solomon, Isaiah, Ezekiel, Hosea, Jonah, Micah, Nahum, Mark, Acts, 2 Corinthians, 3 John,
and Revelation — where the verse count per chapter differs between `BOOK_CATALOG`
(explicitly sourced from a KJV-based table, per its own comment) and Louis Segond's
actual French text. The Psalms cases follow one well-documented, single pattern: LSG
(following Hebrew-tradition versification) counts a Psalm's superscription ("Psaume de
David...") as verse 1, where KJV prints it as an unnumbered heading above verse 1 —
shifting every later verse in that Psalm by exactly one. The scattered non-Psalms cases
are individually smaller, similarly well-documented translation-to-translation
versification differences, not data corruption in either source.

**This is not a bug introduced by this feature** — `KnownValidVerseIndex` (the
hallucination guard) has always validated every detected reference, French or English,
against this same single KJV-based `BOOK_CATALOG`. This offline-fallback work is simply
the first thing to have directly, comprehensively compared it against a real
independently-sourced French text and made the mismatch concrete and countable, rather
than it staying an invisible characteristic of the existing catalog.

**Real consequence, left as a known limitation rather than fixed here**: a French
speaker legitimately citing a verse using LSG's own numbering — most commonly a Psalm's
final verse in one of the affected chapters (e.g. "Psaume 3:9", valid in LSG, where
`BOOK_CATALOG` says Psalm 3 has only 8 verses) — would have that reference rejected by
`KnownValidVerseIndex` as "nonexistent" before ever reaching a `VerseSource`, live or
offline. Fixing this properly means `KnownValidVerseIndex` becoming versification-aware
(a separate valid chapter/verse-count table per translation tradition, validated against
whichever language was actually detected) — a real, separate, and non-trivial
architecture change in its own right, deliberately not attempted as a side effect of
adding an offline fallback. Recorded here so it's a tracked, visible gap rather than a
silently-discovered-and-ignored one.

### 77.2 Tests added

`offline-verse-source.test.ts`: `OfflineVerseSource` resolves a known reference with the
correct shape (including the distinct `source: "offline-bundled"` provenance marker,
same `translation` as the live source), returns null (never throws) for an unmapped
book or a chapter/verse absent from the data; `loadOfflineBibleData()` reads/parses a
real file and rejects (rather than silently returning empty) for a missing one.

`offline-fallback-verse-source.test.ts`: a healthy primary is used directly (offline
never even called); a primary confirming "not found" (`null`) is trusted as-is (offline
not consulted — this must never override a definitive live "no"); a thrown primary
error falls back to offline and is logged; once the wrapper's own circuit breaker
opens, primary is skipped entirely on subsequent calls (confirming the whole point of
the inner breaker, not just that fallback works once); a later successful primary call
resets its own failure streak.

`offline-bible-book-keys.test.ts`: the hand-written 66-entry book-key mapping table
covers exactly `BOOK_CATALOG`'s ids (no more, no fewer), has no two ids colliding on
the same offline key, and — checked directly against the real bundled file, not
assumed — every mapped key actually exists in it, with the same chapter count per book
as `BOOK_CATALOG` (per-chapter verse counts are deliberately not asserted exactly equal,
per 77.1's finding).

## 78. Voice Commands Reference

User-requested "innovating ideas" follow-up. Several real bugs this project found
during live testing came down to an operator not knowing the exact phrase a voice
command needed — section 72.2's "prochain verset" gap being the clearest example: the
feature already worked, the operator just had no way to know "verset suivant" was the
only recognized phrasing until it silently didn't respond to a different, equally
natural one. There was no in-app answer to "what can I say?" at all.

**What it is**: a reference, not a settings screen — nothing in it is editable, it
only answers what's currently voice-triggerable. A "Voice Commands" button pinned to
the bottom of the sidebar (visible regardless of which view is active, since voice
commands are relevant during any of them) opens a modal with three sections:

- **Navigation** — a static table of every `NavigationCommandDetector` phrase
  (`SUBSTRING_RULES`/`WHOLE_UTTERANCE_RULES`, section 65/72.2), English and French
  together per action.
- **Media & posters** — populated live from `knownCues` (the same data the Media
  Library grid already has, section 74.1) — exactly the titles that are currently
  real voice triggers, not a stale or hypothetical list.
- **Glossary** — populated via a new `list-glossary-terms` IPC call returning each
  entry's own first trigger phrase, not a guessed universal template. This was a real
  mistake caught before shipping: an earlier draft's static heading assumed every
  glossary entry could be triggered with `"define [term]"`, but `glossary.ts`'s own
  design is per-entry, per-language trigger phrases (English entries use "define X",
  French ones use "definis X" / "que veut dire X") — verified directly against
  `glossary.ts`'s real data (confirmed live via the actual running modal, showing
  "Grace" → `"define grace"` alongside "Grâce" → `"definis la grace"`) before writing
  the final copy, rather than shipping the guessed template.

No new automated tests: this is a renderer-only reference display plus two trivial,
stateless IPC reads (`list-glossary-terms` returns a fixed compiled-in dataset;
`list-media-cues` already existed and is unit-untouched) — verified live via the actual
running app screenshot, consistent with this project's established convention for
renderer-only display changes.

## 79. Session History (Cross-Restart Verse Analytics)

User-requested "innovating ideas" follow-up. `SessionRecorder` (section 65.8) already
tracks every verse shown, but only in memory, cleared on every restart — it backs the
existing "export THIS session" feature and structurally cannot answer "what have I
shown across every service, ever." There was no way to see which verses come up most,
or even how many services had used the app at all, beyond memory.

**What it is**: `SessionHistoryStore` (`apps/server/core/session-history-store.ts`)
persists every verse shown to `session-history.json` in userData, using the exact same
atomic-write discipline `ConfigStore`/`MediaLibrary` already established (temp file,
fsync, rename). Deliberately a separate class from `SessionRecorder`, not a
replacement — they answer different questions and have different lifetimes (per-restart
vs. cross-restart), and `showVerse()` (the one function every trigger already funnels
through, per `SessionRecorder`'s own doc comment) now records to both. Bounded at 5000
entries (AGENTS.md section 36 — every store must be bounded; comfortably over a year of
real usage before the oldest entries roll off). Optional on `StartAppCoreOptions`
(absent by default, same "optional capability, gracefully absent" pattern as
`mediaLibrary`) — recording is fire-and-forget from `showVerse()`'s perspective
(logged, not thrown, on failure) so a disk write can never block or slow down live
verse display.

The dashboard's new "History" sidebar view fetches the raw entries (`get-session-history`
IPC, a thin passthrough — the same division of responsibility `list-media-cues` already
uses) and aggregates them client-side: total verses shown, distinct days with activity,
a "most-shown verses" ranking, and a per-day breakdown of the most recent two weeks.
Days are inferred by grouping timestamps on their local calendar date — there is no
explicit "start/end service" concept anywhere in this app, and a calendar-day grouping
is a reasonable, simple proxy for "one service" without inventing new state to track
service boundaries explicitly.

### 79.1 A real test-authoring bug found and fixed while writing this

The first version of `app-core.test.ts`'s integration test checked
`app.getSessionHistory()` (in-memory) immediately, then constructed a **second**
`SessionHistoryStore` instance pointed at the same directory and asserted it saw the
entry too — and hung. Root cause, confirmed by isolating it in a standalone script
before touching the test: `getSessionHistory()`'s in-memory array updates
*synchronously* the moment `record()` is called (before its `await`s even run), while
the actual disk write is fire-and-forget from `showVerse()`'s perspective by design —
so checking a second, independent instance's `load()` immediately after was a genuine
race against that write actually landing. When it lost the race, the test's own
assertion threw, which (a known failure shape from earlier in this project) skipped the
socket cleanup below it and left `app.stop()` hanging on a socket nothing ever closed.
Fixed by polling the reload with a short retry loop instead of checking once — the
actual feature was correct throughout; only the test's timing assumption was wrong.

### 79.2 Tests added

`session-history-store.test.ts`: `record()`/`getEntries()` round-trip exactly; a
recorded entry survives a restart (a fresh instance's `load()`); `load()` with no file
yet is a no-op; `getEntries()` returns a defensive copy; sequential recording preserves
order and count (the eviction *shape*, without pinning the exact 5000 cap as part of
the test's contract).

`app-core.test.ts`: every shown verse reaches the configured `SessionHistoryStore` (and
is independently visible via a fresh instance loading the same directory, polled per
79.1's finding); `getSessionHistory()` is an empty array (not an error) when no store is
configured at all.

No new tests for the dashboard's History view itself (renderer-only aggregation and
display) — verified live via the actual running app (three real verses shown through
the Manual Override UI, confirmed the summary count, per-verse ranking, and per-day
grouping all matched), consistent with this project's established convention for
renderer-only display changes.

## 80. Web Server Mode (`apps/web/index.ts`)

A second, non-Electron entry point that runs the same `AppCore` behind an Express HTTP
server instead of an Electron `BrowserWindow` pair, so ChurchOverlay can also run
headless on a machine with no display — reachable over the network from any browser,
rather than requiring the desktop app on the machine running OBS.

**What it is**: `apps/web/index.ts` (`npm run start:web`) builds the exact same
dependency graph the Electron main process builds — `LocalizedVerseSource` wrapping an
`OfflineFallbackVerseSource` (section 77), `MediaLibrary`, `SessionHistoryStore` (section
79), an optional `SermonNotesGenerator` — and drives them through the same
`startAppCore()` used everywhere else. `AppCore` itself required zero changes; this is
purely a new *host process* for it, per the provider-agnostic design section 57 already
committed to.

**ASR**: the desktop app only constructs `AppCore` once setup has already collected a
Groq key (`ConfigStore.completeSetup`), so it never needs an ASR provider that tolerates
"no key yet." The web server starts immediately at process boot, before any key is
necessarily known — `HybridAsrProvider` (`apps/server/asr/hybrid-provider.ts`) exists to
bridge that gap: it always offers `DryRunAsrProvider`'s synthetic-text injection (section
44), and layers real `GroqProvider` transcription on top the moment `setApiKey()` is
called (from `POST /api/setup`), routing both through one `onTranscript` callback so
`AppCore` never has to know which half produced a given transcript.

**Single-port HTTP + WebSocket**: the REST API, the static overlay/remote/dashboard
pages, and the WebSocket protocol all needed to live on one port (simpler hosting,
firewall, and reverse-proxy story than two). `ChurchOverlayWsServer` previously always
opened its own standalone TCP listener (`new WebSocketServer({host, port})`) — the
Electron app's own local-only use case never needed anything else. `ChurchOverlayWsServerOptions`
gained an optional `server?: http.Server`: when present, the underlying `WebSocketServer`
is constructed with `{server: options.server}` instead of `{host, port}`, which is `ws`'s
own documented way to attach WebSocket upgrade handling to an already-existing HTTP
server rather than binding a second listener. `apps/web/index.ts` creates one
`http.Server`, hands it to Express, calls `.listen()` on it itself, then passes that same
server into `startAppCore({..., server: httpServer, port: PORT})` — `port` stays required
on the type (the desktop app's standalone mode still needs it to bind its own listener)
but is unused for binding when `server` is present.

### 80.1 A real hang found and fixed while wiring this up

The first version hung indefinitely on startup: `httpServer.listen()` returned, the HTTP
server was reachable, but every route registered *after* `startAppCore()`'s call site —
`/api/status`, `/api/media`, the static overlay/dashboard mounts, all of it — 404'd,
because `await startAppCore(...)` itself never resolved. Root cause, found by tracing
`ChurchOverlayWsServer.ready` (`wss.once("listening", () => resolve())`): `ws`'s own
source (`websocket-server.js`) only *forwards* an externally-provided server's
`'listening'` event as it happens going forward — it does not check whether that server
is already listening. Since `apps/web/index.ts` calls `httpServer.listen()` and awaits
its own `'listening'` callback *before* constructing `ChurchOverlayWsServer`, the
external server's one and only `'listening'` event had already fired and was gone by the
time `ws` attached its forwarding listener — so `ready` wagered on an event that was
never coming again, and hung forever. Fixed by checking `options.server?.listening` at
construction time: if the external server is already listening, `ready` resolves
immediately instead of waiting for an event that has already happened. Caught live —
via `curl` against a running instance showing "Cannot GET" on routes that plainly exist
in the source — not by code inspection; the type system had no way to flag it, since
`ready` is a valid `Promise<void>` either way.

### 80.2 A known, deliberately-scoped gap: the served dashboard is Electron-shaped

`apps/desktop/renderer/`'s `dashboard.js` is built entirely around `window.churchOverlay.*`
(the Electron preload/contextBridge surface) for every non-trivial action — mic setup,
media import/rename/delete, settings, session export. Web Server Mode serves those same
static files at `/` for convenience (a live overlay/remote pair plus a REST API are
useful without any dashboard at all), but a plain browser tab has no `window.churchOverlay`
bridge, so dashboard interactions that depend on it will fail in that context. This is a
known, out-of-scope gap, not an oversight: building a browser-native operator dashboard
(calling the REST endpoints this section already added instead of IPC) is real,
separate-phase work, deliberately not bundled into "make the web server run" scope. The
overlay (`/overlay`) and phone remote (`/remote`) pages are unaffected — both were
already plain, IPC-free static pages before this section, and both are fully functional
in Web Server Mode.

**Update:** `/` no longer serves that dashboard. In a browser it rendered as a blank
page (its script throws on the missing bridge and retries a token-less WebSocket in a
loop), which is worse than an explanation. `apps/web/public/index.html` now answers `/`
with a short English/French page saying where the dashboard lives and which four pages
this mode serves. It carries no script and no token (`apps/web/landing-page.test.ts`),
since `/` is reachable without one. The overlay, remote, stage and live pages are
unchanged, and a browser-native dashboard is still separate, future work.

### 80.3 Tests added

`hybrid-provider.test.ts`: no-`apiKey` construction leaves `sendAudio()`/`start()`/
`stop()` as safe no-ops and `hasRealProvider()` false; `emitText()` works identically
with or without a key configured; constructing with a key makes `hasRealProvider()` true
immediately; `setApiKey()` with a real key routes real transcription through the same
`onTranscript` callback `emitText()` uses; `setApiKey('')` clears back to the no-key
state; calling `setApiKey()` while the mic is already active starts the new provider
immediately, without a separate `start()` call; `onError` forwards once a real provider
is configured; `stop()` is safe whether or not a real provider exists.

No new automated test covers the `ready`-promise fix directly (it is an integration
behavior of two library internals — Express/http and `ws` — rather than a unit of this
codebase's own logic); it was verified live instead: built and ran the actual compiled
server, confirmed `/api/status`, `/api/glossary`, `/api/media`, and the overlay static
route all responded correctly (they 404'd before the fix and 200'd after), confirmed a
real `ws` client connects and completes the token handshake on the *same* port Express is
listening on, and exercised the full media lifecycle end to end — `POST /api/media/upload`,
`POST /api/media/rename`, `DELETE /api/media/:id` — against the running process.

### 80.4 Authentication and bind address (security fix)

The first version of Web Server Mode bound `0.0.0.0` unconditionally and put no
authentication on `/api/*`, so `GET /api/status` handed the operator token to any host
that could reach the port — and with it full operator control. That contradicted sections
24 and 49 and was not covered by SECURITY.md. Now: every `/api/*` route requires the
operator token as `Authorization: Bearer` (`apps/web/api-auth.ts`, checked before body
parsing), and the server binds `127.0.0.1` unless `WEB_HOST` is set. Reaching it from a
phone or another machine is therefore an explicit opt-in (`WEB_HOST=0.0.0.0`), on a
trusted network. Tests: `apps/web/api-auth.test.ts`. See SECURITY.md items 14 and 15.

## 81. Transcription Responsiveness & French-Priority Accuracy

Live-testing feedback, verbatim in substance: the operator had to speak loudly and
repeat themselves before the app "caught" what was said, and — since the app's primary
audience is French-speaking, with English usage already considered acceptable —
transcription/detection accuracy for French specifically needed to improve more than
English.

### 81.1 The silence-gate hangover fix (the actual cause of "speak loudly and repeat")

Root cause, confirmed by reading the real call chain rather than assumed: `handleAudioFrame()`
only calls `asr.sendAudio(frame)` when `SilenceGate.process(frame).forwarded` is true —
a frame the gate rejects never reaches `GroqProvider` at all. `GroqProvider`'s 2-second
buffering window (section 70) only accumulates samples from frames that actually arrive
via `sendAudio()`. Real speech has natural volume dips — unvoiced consonants, breaths, a
word trailing off — that briefly fall under any single fixed RMS threshold. Under the old
strict per-frame gate, a normal sentence got chopped frame-by-frame at each quiet dip:
the audio that reached Groq had silent gaps spliced out of it (fragmenting words and
hurting Whisper's accuracy), and because only "loud enough" frames counted toward the
2-second buffer, it took far longer in real time than the sentence itself took to speak
to accumulate a full buffered chunk — which is exactly what "have to speak loudly and
repeat" feels like from an operator's chair.

Fixed with a standard VAD hangover window (`SilenceGate`'s new `hangoverMs` option,
default 600ms): once the gate is "open" (any frame at or above threshold), it stays open
through brief dips for `hangoverMs` before actually closing, refilling to the full
budget on every fresh above-threshold frame. One continuous utterance is now forwarded
as one continuous stream instead of being chopped into whichever individual frames
happened to clear the bar. The gate's original purpose — not forwarding *obvious*,
sustained silence, to avoid wasted ASR calls (section 9) — is unaffected: hangover only
bridges brief dips within active speech, not long silent stretches between utterances.

### 81.2 A Whisper language hint, tied to display mode

`GroqProvider.transcribe()` never told Whisper what language to expect — every 2-second
chunk was auto-detected independently, which is a real, confirmed accuracy cost on short
clips (an ambiguous phoneme or accent can flip the detected language between chunks,
degrading both the transcript and, downstream, verse-reference detection). Whisper's API
accepts an explicit `language` hint for exactly this case.

`GroqProvider` and `HybridAsrProvider` both gained an optional `language`
(constructor option) and `setLanguage()` (live-updatable, since a display-mode switch
mid-service — voice, dashboard, or REST — should retarget Whisper immediately, not just
at the next restart). The hint is derived from the existing `DisplayMode` setting via a
small `whisperLanguageFor()` mapping (duplicated in `apps/desktop/main/index.ts` and
`apps/web/index.ts` — "duplicated, not shared," the same convention this codebase already
uses for small logic with no build step to share a module through): `"french"` → `"fr"`,
`"english"` → `"en"`, `"bilingual"` → `undefined` (no hint at all). Bilingual deliberately
stays unhinted — a genuinely mixed-language service has no single correct hint, and
Whisper's own per-chunk auto-detection is the least-wrong option there. Wired into every
place `DisplayMode` already changes: initial construction from the persisted/initial
mode, the voice-triggered `onDisplayModeChanged` callback, and the dashboard/REST
mode-change handlers (`set-display-mode` IPC, `/api/mode`, `/api/setup`) in both the
desktop app and the web server.

### 81.3 Tests added

`silence-gate.test.ts`: a brief below-threshold dip immediately after a loud frame is
still forwarded; forwarding stops once sustained silence actually exhausts the hangover
budget; a fresh above-threshold frame mid-stream refills the budget rather than leaving
it to decay from the first loud frame. Two pre-existing tests (`is inclusive at the
threshold boundary`, `accumulates accurate metrics across a mix of silent and loud
frames`) needed `hangoverMs: 0` added — their actual intent (per-frame boundary
correctness, metrics-accumulation correctness) is orthogonal to hangover, and hangover's
now-correct behavior of forwarding a following dip would otherwise break their
unrelated assertions.

No new automated test covers the Whisper `language` parameter reaching the real API
(that would require a live Groq call, out of scope for the unit suite — `groq-provider.live.test.ts`
already exists for that category and wasn't extended here); `hybrid-provider.ts`'s
`setLanguage()` plumbing itself is straightforward pass-through with no independent
logic worth a dedicated unit test beyond what `groq-provider.test.ts` already covers for
`GroqProvider.setLanguage()`'s effect on the request.

## 82. Verse Display Layout, Unconditional Verse Auto-Clear, and Configurable Poster/Media Duration

Live-testing feedback, three related requests about what actually renders on the OBS
overlay and for how long.

### 82.1 Verse auto-clear widened from poster-gated to unconditional, and bumped to 2:30

Section 67.2 originally armed a verse auto-clear timer only while a principal poster was
active (so the poster underneath would reappear on its own). Confirmed explicitly, firmly,
by the user: **every** shown verse must clear itself after a fixed ceiling — 2 minutes 30
seconds — regardless of whether a poster is configured at all. The `principalPosterCueId !== null`
gate around arming `verseAutoClearTimer` in `showVerse()` was removed; the timer now arms
unconditionally on every verse shown, any trigger. `verseAutoClearMs`'s default changed
from 120000 to 150000. The option remains overridable (tests use short delays), and
"most recent wins" (a new verse resets, never queues behind, a pending timer) is
unchanged from section 67.2's original design.

### 82.2 Verse display layout: fullscreen (default) vs. lower-third

Purely a presentation choice for the overlay — carries no effect on detection, lookup, or
caching. Until now the verse card only ever rendered as a lower-third card, by design
(section 67's own comment: "a verse card ... reveals the poster around its edges — the
whole point of this feature"). Confirmed with the user: **fullscreen** should be the
default (readable from across a room), with lower-third available for when video/media
shares the screen and a full-bleed verse would otherwise cover it.

**Data model**: `VerseLayout = "fullscreen" | "lower-third"` (`packages/contracts/verse.ts`).
A new WS command/event pair, `layout:set` (operator → server) / `layout:update`
(server → all clients, same payload shape `{layout}`) — validated in
`action-registry.ts` exactly like `poster:set`/`poster:show`. `AppCore` holds
`verseLayout` state (default `"fullscreen"`), broadcasts `layout:update` whenever
`layout:set` is handled, calls the new optional `onVerseLayoutChanged` hook (mirroring
`onDisplayModeChanged`'s pattern exactly, for persistence outside AppCore's own
concern), and — critically — sends `layout:update` to every new viewer connection via
`onViewerConnected`, unconditionally and first (before the poster/media/rundown resync
blocks), so a reconnecting OBS browser source or a fresh page load always applies the
correct layout before anything else renders.

**Persistence**: `ConfigStore` gained a `verseLayout` field (Electron only), following
the exact migration/validation pattern every other optional field there already uses
(absent-in-an-old-file defaults to `"fullscreen"`, present-but-invalid throws). The web
server (`apps/web/index.ts`) does not persist it across restarts, matching `displayMode`'s
own existing lack of persistence there.

**Overlay rendering**: `#verse.fullscreen` (new CSS) switches from bottom-anchored to
filling and centering the whole viewport, with an **opaque** full-bleed card background
— deliberately not the lower-third's translucent scrim, because the user's explicit
requirement is that a poster/media backdrop underneath is fully covered while a
fullscreen verse is showing, not just dimmed around a small card. This is a natural
consequence of z-index stacking already established in section 67 (`#verse` at z-index
2, above `#poster-layer`'s z-index 0) — no poster-specific code was needed; an opaque
`#verse.fullscreen` simply covers it, and clearing the verse naturally reveals the
poster again since it was never actually hidden, only covered.

A real bug found while wiring this: `overlay.js`'s `fitVerseText()` always sets an
inline `font-size` (an auto-shrink-to-fit algorithm, not a fixed size) — which
unconditionally overrides any font-size declared in the stylesheet, including a
`.fullscreen`-scoped override, regardless of CSS specificity. The sizing path now
measures the combined French/English card, recalculates after fonts load and viewport
resize, uses border-box sizing so fullscreen padding cannot add hidden overflow, and
scales the complete card as a final bounded fallback when an unusually long bilingual
passage reaches the minimum readable font size. It therefore never relies on CSS
clipping to hide verse content offscreen.

**Dashboard control**: a new "Verse Display" settings card (`apps/desktop/renderer/`)
with a fullscreen/lower-third toggle sending `layout:set` directly over the existing WS
connection (the same pattern `poster:set` already uses from the Media Library view) —
not an IPC round trip, since this is fundamentally a viewer-facing broadcast setting,
not a `ConfigStore`-only concern in itself (persistence happens via `onVerseLayoutChanged`,
triggered by the same command).

### 82.3 Configurable poster/media auto-clear duration

Confirmed with the user: a principal poster should be able to auto-clear on its own
after an operator-configured duration — off (manual `poster:clear` only) by default,
matching this codebase's established optional-capability, off-by-default convention
(`allowPhoneRemote`, `enableSermonNotes`, etc.) rather than a fixed built-in duration
like section 82.1's verse ceiling.

New WS command `poster:set-duration` (operator-only, payload `{durationMs: number | null}`,
`null` meaning "no auto-clear"), validated in `action-registry.ts`. `AppCore` holds
`posterAutoClearMs` (default `null`) and a `posterAutoClearTimer`, armed/reset on every
`poster:set` (mirroring `verseAutoClearTimer`'s "most recent wins" pattern) and
re-armed immediately if the duration itself changes while a poster is already showing
(an operator adjusting this mid-service shouldn't have to re-set the poster to apply
it). `poster:clear` — whether manual or timer-fired — cancels any pending timer.
Exposed as an initial `StartAppCoreOptions.posterAutoClearMs` for parity/testability,
same pattern as `verseAutoClearMs`. Not persisted across restarts (session-only,
defaulting to manual-only each run) — the user asked for it to be *settable*, not
necessarily remembered forever the way the verse layout preference is.

**Dashboard control**: a number input (minutes) in the same "Verse Display" settings
card, sending `poster:set-duration` on an explicit "Apply" click rather than on every
keystroke.

### 82.4 A real test-infrastructure bug found and fixed while wiring section 82.2

`layout:update` firing unconditionally on every viewer connection (section 82.2) broke
one existing test outright and put roughly a dozen more at risk: `waitForMessage`/
`waitForMessages` (the shared test helpers already filtering `transcript:partial`/`final`
echoes per section 70's own fix) needed the same filtering extended to `layout:update` —
renamed the underlying predicate from `isTranscriptEcho` to `isAutoSyncNoise`. Six raw
`.once("message")`-based tests asserting "nothing at all is broadcast" for a rejected
command needed individual narrowing to "no *specific* message type fires," the same
remediation section 70 already established for the identical class of bug — a boolean
"any message arrived" flag is fundamentally incompatible with an unconditional per-connection
sync message that has nothing to do with what the test is actually checking.

Separately, and more seriously: `AppCore.stop()` never cleared `verseAutoClearTimer` (a
pre-existing gap, true since section 67.2 first introduced it) or the new
`posterAutoClearTimer`. This was easy to never trigger before section 82.1 — the old
poster-gated verse timer was rarely armed in tests — but section 82.1's unconditional
arming turned it into an near-universal leaked `setTimeout` that kept the `node --test`
process alive past every individual test's own completion, surfacing as the entire test
*file* timing out well after all of its individual tests had already reported passing.
Both timers are now cleared in `stop()` alongside the pre-existing `definitionClearTimer`/
`sermonNotesTimer` cleanup.

### 82.5 Tests added

`action-registry.test.ts`: `layout:set`/`layout:update`/`poster:set-duration` role
boundaries and payload validation (valid layouts, invalid layout strings, positive vs.
non-positive/non-finite/missing `durationMs`, `null` accepted for "no auto-clear").

`app-core.test.ts`: a new connection is synced with the current verse layout via
`layout:update` before anything else; `layout:set` broadcasts `layout:update` and
invokes `onVerseLayoutChanged`; `poster:set-duration` auto-clears a poster after the
configured delay and a fresh `poster:set` resets the countdown; with no duration
configured, a poster never auto-clears; the verse-auto-clear test suite's own
"no principal poster configured" case was inverted from "never arms a timer" to "still
auto-clears" (section 82.1's behavior change).

`config-store.test.ts`: `verseLayout` round-trips through `AppConfig`; a config saved
before section 82 existed defaults it to `"fullscreen"`; a present-but-invalid value
throws (real corruption, not an old file) — the same three-test pattern every other
optional `ConfigStore` field already follows.

## 83. Current Implementation Baseline and Architecture Audit

This section closes the documentation gap between the original baseline and the
implemented Phase 2 work. It is an implementation inventory, not permission to
expand scope silently. A feature is marked implemented only when its owning code,
protocol validation, failure behavior, and relevant tests exist in the repository.

### 83.1 Implemented capabilities

| Capability | Owning implementation | Verification status |
|---|---|---|
| Groq ASR with bounded rate limiting | `apps/server/asr/groq-provider.ts` | Provider tests cover the 18-request window, bounded flush, retry parsing, and sustained `429` notification |
| Operator-visible ASR health | `apps/server/core/app-core.ts`, dashboard renderer | Integration tests distinguish `throttled`, `error`, and persistent `rate-limited` states |
| French source and bilingual composition | `GetBibleVerseSource`, `LocalizedVerseSource` | Source and composition tests cover malformed responses, versification mismatch, secondary-language degradation, and cache identity |
| Offline French fallback | `OfflineFallbackVerseSource`, bundled `fra_lsg.json` | Unit tests cover primary failure, fallback resolution, and circuit-breaker behavior |
| French/English operator UI | `apps/desktop/renderer/i18n.js`, `ConfigStore` | UI language is persisted and applied through the existing dependency-free renderer mechanism |
| Voice navigation and display-mode switching | `NavigationCommandDetector`, `resolveNavigationCommand`, `AppCore` | Detector, resolver, and AppCore integration tests cover final-transcript gating and catalog boundaries |
| Media, scenes, rundown, canvas, poster, and layout controls | `apps/server/media`, `rundown`, AppCore, dashboard | WS schema tests and end-to-end AppCore tests cover role boundaries and state transitions |
| Session history and headless Web Server Mode | `SessionHistoryStore`, `apps/web/index.ts` | Persistence and HTTP/WS integration tests cover the documented local deployment path |

### 83.2 Cross-cutting invariants confirmed by the audit

1. Only final transcripts enter verse, media, navigation, glossary, or rundown
   voice-trigger paths.
2. Every detected, overridden, navigated, or rundown verse passes through
   `KnownValidVerseIndex` and validated verse-source resolution before display.
3. Bilingual mode treats French as primary. A missing or failed French lookup
   does not silently display English as a substitute; a failed secondary English
   lookup degrades to French with a structured warning.
4. Translation mode is part of the verse cache identity, so a live mode switch
   cannot reuse a verse resolved for another display mode.
5. ASR throttling is not classified as an operator-facing error unless the
   provider reports a real failure. Sustained `429` responses are a separate,
   persistent health state.
6. Renderer processes receive no provider secrets or arbitrary filesystem access;
   all operator actions cross the existing preload/WS validation boundaries.
7. Local fallback data is read-only application data. It is not an operator-
   editable Bible database and does not introduce a new plugin or translation
   discovery system.

### 83.3 Remaining deliberate gaps

- NDI code is implemented as an optional transport with Browser Source fallback.
  SDK licensing, redistribution, platform binary coverage, and maintenance remain
  release gates before shipping packaged NDI support.
- Rundown persistence across restart remains deferred; the current rundown is
  intentionally in-memory only.
- AI features remain optional, key-gated, bounded, and subject to the validation and
  suggestion-only constraints in sections 121 and 123-126. Live-service prompt quality
  and accuracy have not yet been measured.
- Local/hybrid ASR and semantic verse suggestions are approved only in their documented
  bounded forms (sections 95, 99, 113, 121, 124, and 139); their target-hardware
  accuracy and latency still need evaluation before relying on them in production.
- NDI packaging and redistribution remain release gates.
- A general offline Bible database, vector search, cloud synchronization, mobile
  application, OBS stream/recording/source control, and unrestricted/free-form AI chat remain outside
  the approved scope.

### 83.4 Change discipline for the next feature

Future work must update this inventory in the same commit as the feature's
architecture note or implementation change. Any new external provider must first
document response validation, failure classification, cache identity, secret
handling, and deterministic tests. Any new operator-facing state must define its
wire payload, role permissions, reconnect behavior, and dashboard severity before
code is added.

## 84. Production Diagnostics Export

The operator dashboard now exposes an explicit diagnostics export action. It writes
`churchoverlay-diagnostics.json` to an operator-selected folder and contains only
operational state: generation time, current ASR health, SilenceGate metrics, and
session/history entry counts.

The export is intentionally **not** a general log or configuration dump. It never
includes Groq credentials, WebSocket tokens, raw microphone samples, transcript
content, filesystem paths from configuration, or decrypted secrets. The main process
owns the native folder picker and file write; the renderer receives only the result
path, preserving the existing Electron boundary.

`AppCore.getDiagnostics()` is the single source for the snapshot, so the dashboard
cannot invent health values or read internal server state directly. The snapshot is
safe to collect while ASR is throttled, in error, or recovering, and its shape is
covered by an AppCore integration test.

## 85. Per-Media Auto-Clear Timers

Each imported `MediaCue` may persist an optional `autoClearMs` duration. The
`MediaLibrary` owns this metadata and updates it atomically through the operator-only
`media:set-duration` command; `null` means manual-only playback. The action registry
rejects zero, negative, non-finite, or malformed durations before AppCore handles them.

AppCore is the timing authority. Activating a cue arms one timer, replacing a cue
cancels the previous timer, `media:clear` cancels the active timer, and changing the
active cue's duration re-arms it immediately. When the timer fires, the server clears
the cue only if it is still active and broadcasts `media:clear`. The overlay never
owns or infers this timer.

Per-media timing is deliberately separate from the principal-poster timer. Pinning
remains an image-only poster-layer feature; its existing `poster:set-duration`
behavior is unchanged.

## 86. Deepgram Streaming ASR Option

`DeepgramProvider` is an optional cloud ASR adapter using Deepgram's persistent
WebSocket streaming endpoint with canonical PCM16/16 kHz mono audio. It emits
honest `partial` and `final` transcript states, while AppCore continues to gate
all verse detection and media detection on final transcripts only.

Groq remains the primary provider. When both encrypted credentials are configured,
desktop startup creates a failover wrapper, but it opens the Deepgram connection
only after Groq reports sustained 429 responses. Buffered or in-flight Groq batch
audio is deliberately abandoned at that boundary rather than converted into a
stream. The operator must explicitly return to Groq; there is no automatic
oscillation loop. With no Deepgram key, the existing Groq-only path is unchanged.
Neither key is exposed to renderers or written in plaintext.

Successful failover is an informational operator state, distinct from the
critical sustained-rate-limit state. A real Deepgram/network failure remains an
ASR error and is surfaced as such.

The Deepgram adapter treats an unexpected WebSocket close as a terminal failure
of that connection: it clears its active state, reports the error once, and
allows the failover wrapper to retry a fresh connection when explicitly
started. A failed handshake also clears connection state; it never leaves the
secondary provider falsely marked as active.

## 87. ASR Post-processing and Benchmark Utilities

ASR text passes through deterministic normalization, punctuation cleanup, known
Bible-term casing, and the existing conservative phonetic corrector before the
detector sees it. These transforms never identify or authorize a verse; the
existing final-transcript gate, reference validation, known-valid index, and
Bible-source validation remain authoritative.

`AudioChunker` is a bounded reusable PCM frame accumulator for experimental or
future providers. It enforces both duration and frame-count limits and drops
oldest complete frames when full. It is not a local ASR activation switch and
does not replace Groq's existing request/throttle logic.

The WER benchmark utilities use deterministic in-memory samples and expose no
network or microphone dependency. They are measurement tools only; benchmark
results never select a provider automatically.

Live French ASR output may contain provider-specific phonetic spellings
(`jãum`, `verso`, `vaissez`, or `ézaiie`). These are handled by the existing
conservative correction layer before detection. The correction is lexical and
auditable; it does not bypass the known-valid reference index or Bible-source
validation.


This reduces local CPU/RAM/GPU usage compared with local inference, but it does
not provide unlimited free usage: Deepgram remains subject to account pricing,
credits, and service limits. Streaming reduces request overhead and latency; it
does not remove the provider's billing boundary.

## 88. Production Audit (2026-09-22) — Punctuation, Assembler, and Correction-Order Regressions

A routine `npm test` run (prompted by an unrelated documentation audit) never
finished — Node's default test runner applies no timeout, and several
`app-core.test.ts` cases were hanging indefinitely waiting for a `verse:show`
that never arrived. All three findings below trace to the same section 87
post-processing pipeline landing without `app-core.test.ts` being re-run
against it, and all three are live-pipeline bugs, not test-only artifacts.

### 88.1 Tight chapter:verse references were silently undetectable

`normalizePunctuation()` (`postprocess/punctuation.ts`) added a space after
every punctuation character, including `:` — turning `"John 3:16"` into
`"John 3: 16"` before it ever reached `RegexDetector`. `RegexDetector`'s
reference pattern requires the colon tight against both digits by deliberate,
documented design (see that file's own CORRECTIF history), so this silently
zeroed out detection for the single most common spoken-reference shape. Live
ASR output for a spoken reference is normally already tight, not spaced, so
this was not a rare edge case.

**Fixed**: the colon is now only space-padded when it is not flanked by a
digit on both sides. Regression test added in `postprocess.test.ts`.

### 88.2 The fragment assembler could re-broadcast a stale verse

`TranscriptAssembler` (introduced for references split across two ASR
chunks, section 87) was pushed every final transcript unconditionally, even
one that already contained a complete, standalone reference. That
already-resolved fragment then lingered in the assembler's window, so the
*next* unrelated transcript — e.g. a voice navigation command like "next
verse" spoken right after a detected reference — could recombine with it,
re-detect the same old reference, and race the correct navigation broadcast.
In the reproducing test, the stale re-detection won the race and displayed
the old verse instead of advancing.

**Fixed**: `app-core.ts`'s transcript handler now resets the assembler
(instead of pushing into it) whenever the current transcript already stands
alone with a reference, since there is nothing left to assemble.

### 88.3 Hallucination correction ran after, not before, punctuation normalization

`correctTranscription()`'s phonetic-confusion table (e.g. `"v.c."` →
`"verset"`, a real, frequently observed Whisper mis-hearing) matches whole
whitespace-delimited tokens. The transcript handler called it as
`correctTranscription(postprocessTranscript(text))` — punctuation
normalization ran first and split `"V.C."` into `"V. C."`, so the token match
silently missed, defeating the exact correction this module exists for. The
handler's own comment already stated the intent ("apply ... correction to
the raw ASR text BEFORE any consumer sees it"); the call order just didn't
match it.

**Fixed**: swapped the order to `postprocessTranscript(correctTranscription(text).correctedText)`.

No architecture boundary, protocol, or interface changed — all three are
correctness fixes inside the existing section 23 pipeline, caught by
re-running the existing `app-core.test.ts` suite rather than trusting the
prior commit's own (never re-run) test pass.

## 89. Groq Request Timeout and Provider Selection for Long (3h) Services

Prompted by a request to make live transcription reliable for a full,
unattended multi-hour service. Evaluated switching the primary ASR provider
to Deepgram (already implemented as an on-demand failover, section 86) or to
a new provider entirely, researching real 2026 pricing, rate limits, and
session-length constraints for Groq, Deepgram, and AssemblyAI, plus the
actual RAM/CPU/accuracy cost of self-hosting Whisper. Confirmed with the
user and decided explicitly against a provider or scope change:

- Groq's batch-per-chunk model has no session-length ceiling at all — every
  request is independent, so there is nothing to expire or reconnect across
  a 3-hour service. Deepgram's streaming connection, by contrast, has a hard
  2-hour maximum session length requiring reconnect-with-state-preservation
  regardless of the failure it's used for — a real engineering cost, not a
  simple primary/secondary flip.
- Self-hosting Whisper was requested and specifically evaluated, then
  rejected: it does not reduce hallucination (a property of the model
  itself — Groq already runs the same `large-v3` weights; `large-v3` has a
  well-documented near-100% hallucination rate on non-speech audio
  regardless of where it's hosted, which is exactly why `correctTranscription`
  — already in this pipeline — exists) and does not reduce local resource
  use (real-time `large-v3` inference needs ~4-5GB RAM and is not real-time
  on CPU alone without a GPU in the room). It would also require formally
  reopening the v1 scope lock (AGENTS.md §4: "Do NOT implement: local ASR").
  Conclusion: harden the existing free, session-length-immune Groq path
  instead of trading it for a provider or architecture change that doesn't
  address the actual reliability question.

**Fixed**: `transcribe()`'s `fetch()` call had no timeout at all — a single
stalled connection (no response, no rejection; rare but real over a
multi-hour service) would leave that chunk's request unresolved forever,
silently, with no error ever reported. Added a bounded `AbortController`
timeout (`DEFAULT_REQUEST_TIMEOUT_MS`, 15s, configurable via
`requestTimeoutMs`). A new `consecutiveNetworkErrors` counter — separate
from the existing `consecutive429s` — now also trips the same
`onRateLimitedSustained` failover signal after
`SUSTAINED_NETWORK_ERROR_THRESHOLD` (3) consecutive timeouts/network
failures in a row, resetting on any successful response, so a sustained
connectivity problem (not just sustained rate-limiting) still fails over to
Deepgram automatically when one is configured — the same safety net
already documented in section 86, now triggered by either failure class.

## 90. Sentence- and Pattern-Level Hallucination Detection, Centralized

Requested as a follow-up to section 89: make the transcription pipeline
"stop hallucinating." `correctTranscription()` (section 12 of this
document's own vocabulary aside — not to be confused with the
KnownValidVerseIndex hallucination guard of sections 13-14, which rejects
an invalid *verse reference*) only ever fixed mis-heard WORDS Whisper
already tried to transcribe correctly (e.g. `"v.c."` → `"verset"`). It did
nothing about Whisper's other, well-documented failure mode: inventing
entire boilerplate sentences on silence/noise (YouTube-subtitle-outro
training-data leakage, e.g. "Sous-titres réalisés par la communauté
d'Amara.org") or degenerate word-repetition loops.

An initial version of this landed inside `groq-provider.ts` itself,
alongside its existing `containsNonLatinScript()` filter. Relocated to
`transcription-corrector.ts` as a new exported `detectHallucination()`
function, and wired into `AppCore`'s single shared `asr.onTranscript`
handler instead — every provider's output (Groq, Deepgram, dry-run, any
future provider) is now protected uniformly, rather than only Groq's,
since sentence-level and repetition-pattern hallucination detection is a
text-level concern with nothing provider- or audio-format-specific about
it (unlike `containsNonLatinScript()`, which stays in `groq-provider.ts`
only because it's addressing a Whisper-batch-response-specific symptom).
`correctTranscription()` and `detectHallucination()` remain two separate,
single-purpose functions in the same file rather than one merged function:
one fixes real speech, the other rejects text that isn't real speech at
all.

Design constraints, both deliberately conservative to avoid the failure
mode of suppressing genuine speech:

- **Boilerplate detection is exact-match only**, against a small curated
  list of specific, independently-documented Whisper hallucination
  phrases (English and French) — never a fuzzy "sounds like an outro"
  heuristic. A real sentence that happens to mention similar words (e.g.
  "Thank you for watching over us, Lord...") is never touched.
- **Repetition-loop thresholds are set well above anything genuine
  preached repetition produces** in one utterance chunk (a few seconds of
  audio at most) — a single word must repeat 8+ times consecutively, or a
  2-3 word phrase 5+ times, AND cover at least 75% of the chunk, before
  it's treated as degenerate. "Amen, amen, amen! Hallelujah, hallelujad!"
  is real preaching and is never flagged.

A detected hallucination is dropped the same way `containsNonLatinScript()`
already drops one: no `transcript:final` echo, no detection, no
media/glossary/navigation matching — as if nothing was heard — but always
logged at debug level first with the rejection reason, so it remains
diagnosable (AGENTS.md section 11), never silently invisible.

Separately, `correctTranscription()` itself gained a trailing-punctuation-
tolerant fallback: a token like `"v.c.,"` or `"verset?"` previously
defeated the exact-token lookup purely because of an attached comma or
question mark, even though the underlying confusion (`"v.c."`, `"verset"`)
is already a known table entry. Only ONE trailing punctuation mark is
stripped (not a greedy run) specifically so a multi-character key already
ending in its own period (like `"v.c."`) isn't itself corrupted by the
fallback — and the stripped punctuation is reattached to the corrected
output afterward.

## 91. Near-Miss Operator Visibility and Correction-Candidate Logging

`AppCore` has logged a `detector.near-miss` server-side warning since the
section 68/74 production audits — a final transcript that contained
chapter/verse keywords or a recognized book name but validated to zero
references. Until now this was invisible outside raw server logs: an
operator watching the dashboard during a live service had no way to tell
"the app didn't hear anything" apart from "the app heard something and
failed to resolve it" — exactly the ambiguity a real live-testing session
surfaced (a spoken "Habakkuk 4:2" variant that fell through to a near-miss
with no operator-visible signal at all).

Two small, additive pieces, both reusing existing mechanisms rather than
introducing new ones:

- **`detector:near-miss` WS event** (a new, server-only entry in the
  existing action registry, `{ text: string }` payload) — broadcast
  alongside the existing `logger.warn` call, not instead of it. The
  dashboard renders it as a transient (auto-hiding after 6s) informational
  banner next to the live transcript panel, using the same amber tone as
  the "throttled" ASR-health state (section 70) — informational, not an
  alarm, since a near-miss isn't necessarily an error. The overlay ignores
  the event entirely (it has no handler for it); broadcasting to all
  connections is safe the same way `transcript:partial`/`transcript:final`
  already are.
- **Correction-candidate logging**: a near-miss immediately followed by an
  operator's manual `verse:override` that resolves successfully is real,
  labeled evidence — "this exact heard text almost certainly meant that
  exact reference." AppCore keeps a bounded (20-entry, per AGENTS.md
  section 36) in-memory ring buffer of recent near-misses; a successful
  override within 30 seconds of one logs a `correction.candidate` event
  pairing the near-miss text with the resolved reference. This is a
  diagnostic aid only — nothing is ever auto-applied to
  `transcription-corrector.ts`'s curated table. A human still reviews the
  logs and adds a table entry, the same process every existing phonetic
  correction in that file already went through.

Both pieces are read-only with respect to the existing detection/
validation/display pipeline — neither changes what gets displayed or
when, only what the operator and the logs can see about why something
didn't.

### 91.1 A related RegexDetector robustness fix (found investigating a verse-range question)

While verifying that a spoken verse *range* ("Proverbes chapitre 1, verset
5 à 7") correctly shows its starting verse and then steps through the rest
via the existing "next verse"/"suivant" navigation (it does — this
detector has no range concept at all; it only needs to extract the
*starting* verse correctly, and "next verse" already works from any
position regardless of how that position was reached), a real latent bug
surfaced: `SPOKEN_REFERENCE_PATTERN` only covered the "BOOK NUMBER KEYWORD
NUMBER" shape ("Jean 3 chapitre 16"), not the equally natural full prose
form where BOTH keywords are spoken ("Proverbes chapitre 1, verset 5").
There, the book-name group greedily matched "chapitre" itself as the book
name, losing "Proverbes" entirely. In practice this was masked —
`NavigationCommandDetector`'s own separate `BOOK_CHAPTER_VERSE_PATTERN`
already handles that exact phrasing correctly and independently — but
`RegexDetector`'s own output was wrong on its own terms, and a phrasing
variant not covered by the navigation detector could have silently lost a
real reference. Fixed with a new `SPOKEN_REFERENCE_DOUBLE_KEYWORD_PATTERN`
mirroring the navigation detector's own pattern shape, plus adding
"chapitre"/"chapter"/"verset"/"verse" to `STOPWORDS` so the spurious
"chapitre-as-book" candidate the original pattern still produces for that
phrasing is filtered out rather than passed downstream.

## 92. Phase 2 Feature Note — Generic Branding (First-Run Setup)

Section 59's amendment approved "a generic, brandable audience (church
name/branding in first-run setup, no church-specific defaults)" — still a
local single-install app, not a hosted product, and explicitly not a
distinct "branding engine" subsystem (section 3 keeps that out of scope).
Implemented as two new plain (non-secret) fields, `organizationName` and
`accentColor`, alongside the existing setup fields:

- **Storage**: two new optional string fields on `AppConfig`/`ConfigStore`
  (`apps/desktop/main/config-store.ts`), stored in plaintext next to
  `microphoneId` — not encrypted like the API keys/tokens, since neither
  is a credential. Absent/blank means "use ChurchOverlay's own neutral
  default," never a specific church's name or color hard-coded as a
  fallback — the amendment's own "no church-specific defaults" constraint,
  taken literally: the *product's* name ("ChurchOverlay") is the neutral
  default, not any one church's.
- **Setup screen**: an optional text field (church/organization name) and
  an optional color picker (accent color, defaulting to the app's own
  built-in `--accent` value), both under a "Use default" reset. Sent
  through `complete-setup` (preload/main IPC) alongside the existing setup
  fields.
- **Applied where**: `dashboard.js`'s `applyBranding()` sets the header's
  `<h1>` text and brand-mark initials (derived from up to the first two
  words of the organization name, e.g. "Grace Community Church" → "GC"),
  and overrides the `--accent` CSS custom property when a custom color is
  set. Runs both right after first-run setup completes and on every normal
  app launch (via `get-startup-status`), so it's not a setup-time-only
  effect.
- **Scope boundary respected**: this is purely cosmetic display text and a
  CSS color — it never touches verse content, detection, validation, or
  the WS protocol. The overlay (congregation-facing) is intentionally
  untouched by this feature; branding here is the *operator dashboard's*
  own chrome, not the projected verse display.

## 93. Phase 2 Feature Note — Post-Service AI Copilot Summary

ROADMAP.md's "AI copilot" item is explicitly flagged as the highest-risk
Phase 2 item, deferred "until a separate approval and validation design
exists." This section is that design, for the one narrow slice actually
being built — not the general chat/reference/slide copilot the roadmap
still defers.

**What this is**: a strictly one-shot, operator-triggered, post-service
digest — a button in the Sermon Notes card ("Generate service summary")
that produces a short 2-4 sentence recap for the operator/pastor's own
records. **What this is explicitly NOT**: a live agent, a chat interface,
anything that runs during the service, anything that proposes or looks up
a NEW Bible reference, or anything whose output is ever displayed on the
overlay or treated as verified content.

**Why this doesn't reopen the hallucination-guard boundary (AGENTS.md
section 14)**: the LLM call's only inputs are data that has *already*
passed through the full validation pipeline before this feature ever sees
it —

- **Verses**: `SessionEntry[]` from `AppCore.getSessionEntries()` — the
  exact same already-verified data `export-session`/`export-rehearsal`
  already export. Every entry here was already validated by
  `KnownValidVerseIndex` and actually displayed; this feature performs no
  Bible lookup of its own and calls no `VerseSource`.
- **Sermon notes**: the plain text already rendered in the dashboard's own
  Sermon Notes feed (`sermon-notes-text` elements), i.e. exactly what
  `SermonNotesGenerator` (section 65.7) already produced and broadcast
  earlier in the service — not re-summarizing the raw transcript, and not
  a second, independent AI call over unvalidated ASR text.

`buildServiceSummaryInput()` (`apps/server/ai/service-summary.ts`, pure,
no network call, fully unit-tested) formats exactly those two inputs into
one prompt. The system prompt (`SERVICE_SUMMARY_SYSTEM_PROMPT`) explicitly
instructs the model not to invent any verse/reference/quote beyond what is
listed. Nothing about this can *add* a Bible reference to what's shown
anywhere — there is no code path from this feature back into
`detector`/`resolveVerse`/`verse:show` at all.

**Implementation**: reuses `SermonNotesGenerator` (section 65.7) as-is —
same Groq API key, same HTTP call, same permanent-model-error circuit
breaker — with `summarize()` widened to accept an optional `systemPrompt`
override (default unchanged, so every existing sermon-notes call site and
test is unaffected) rather than duplicating that class for what is
otherwise the same "send text to Groq, get text back" operation. A new
`generate-service-summary` IPC handler (main process only) builds the
input from `appCoreHandle.getSessionEntries()` plus the notes text the
renderer sends it, and returns `{ summary }` or `{ error }` — errors are
returned, never silently swallowed (AGENTS.md section 46): a missing Groq
key or a failed API call surfaces to the operator exactly like any other
export failure in this file.

**Cost/scope**: no new credential, no new vendor, no new WS action, no new
config toggle (it's an explicit one-shot button press, not an
always-running feature like sermon notes' own on/off toggle) — a single
API call only when the operator explicitly asks for one.

## 94. Phase 2 Feature Note — Branding on the Overlay

Section 92 deliberately scoped generic branding to the operator
dashboard's own chrome only, stating the congregation-facing overlay was
"intentionally untouched." Confirmed explicitly with the user afterward:
the overlay should show it too. This section covers that extension.

**New WS event, `branding:update`** (`packages/contracts/ws.ts`,
`action-registry.ts`) — server-only, payload
`{ organizationName?: string; accentColor?: string }`. Sent once per
viewer connection, the same late-join sync pattern `layout:update` already
uses (`onViewerConnected` in `app-core.ts`) — a fresh OBS Browser Source
reload must see current branding immediately, not from whenever the
session happened to start. Not a live-toggle command: like `verseLayout`
and every other AppCore-construction-time option, a branding change while
already running requires a fresh `AppCore` (this is why
`organizationName`/`accentColor` were added to `sameServiceConfig()`'s
comparison in `main/index.ts` — otherwise a branding-only change would
silently keep serving stale values from the cached instance).

**Overlay rendering** (`apps/overlay/public/`):

- **Organization name** → a small, subtle watermark, top-right corner
  (opposite the existing top-left `#status` debug badge), hidden by
  `display: none` until `branding:update` actually carries a name. This is
  a deliberately different default from the dashboard: the dashboard's
  absence-fallback is the product's own neutral name ("ChurchOverlay",
  meaningful operator-facing UI chrome); the overlay's absence-fallback is
  *nothing rendered at all* — the congregation has no reason to see the
  product's own name, and AGENTS.md section 4's "no church-specific
  defaults" cuts the other way here too: no default church name is ever
  shown, blank or configured are the only two states.
- **Accent color** → overrides this page's own `--accent` CSS custom
  property (used today for the verse-reference text, its flanking divider
  lines, the announcement title, and the definition term — all small
  accent text, never the main verse body). The overlay's existing doc
  comment already establishes this page deliberately avoids "app-chrome"
  colors for legibility over live video; a *user-chosen* accent stays
  compatible with that reasoning as long as it only ever touches these
  same small accent elements, which this change does not widen.

**Scope boundary respected**: still read-only from the overlay's
perspective (AGENTS.md section 20) — this is a new *event* the overlay
receives, not a new command surface it can send. No control capability is
added; the overlay still cannot start/stop the mic, override a verse, or
clear server state.

## 95. Streaming-First ASR and Bidirectional Failover

**Why.** Real service recordings put the Groq batch round-trip at p50 215 ms but p90 ≈ 3.3 s (bimodal); the batch path waits for a whole chunk before anything is transcribed. Deepgram streaming returns finals within a few hundred ms of the speaker pausing.

**What.**

- `planAsr()` (`server/asr/asr-strategy.ts`, pure, unit-tested): with both keys the default is *streaming-first* (Deepgram primary, Groq secondary); *batch-first* keeps the previous behavior. Deepgram-only and Groq-only are first-class plans — the Deepgram-*only* setup the setup screen always accepted used to crash at startup because a `GroqProvider` was constructed unconditionally.
- `FailoverAsrProvider` gains a `trigger`: `"sustained-rate-limit"` (batch primary, unchanged) or `"primary-error"` (streaming primary: a dropped socket, failed connect or failed send switches, and the failed frame is re-routed). It forwards `onUtteranceEnd` to the live provider — wrapping Groq in a failover previously lost utterance-aligned flushing silently — and forwards failover events from nested chains.
- `DeepgramProvider`: KeepAlive every 4 s of silence (Deepgram closes idle sockets after ~10 s, and SilenceGate stops forwarding during pauses), `Finalize` on SilenceGate utterance end, `endpointing=300`, and a short boosted biblical vocabulary (`keywords` / nova-3 `keyterm`) that deliberately excludes common names.
- Bilingual display listens in French on Deepgram (`deepgramLanguageFor`) instead of Deepgram's English default.

**Amendment (2026-11-13).** The static Deepgram vocabulary remains a bounded
list rather than all 66 books, but now also biases toward several difficult,
less-common Old Testament names (including Nehemiah, Ezekiel, Micah, Nahum and
Zechariah, with their French forms). Common short names remain deliberately
excluded to avoid encouraging their insertion into unrelated speech. Regression
tests cover the French, English and bilingual URL parameters.

**Invariant kept.** Partial transcripts still never trigger detection (§47 invariant 1). The latency gain comes from fast *finals*, not from acting on partials, which would display "Jean 3" before "verset 16" is spoken.

## 96. Adaptive Gain and Live Microphone Health

**Why.** Recorded peaks of 0.0008–0.013 of full scale (speech 40–60 dB under a normal level) were the dominant real-world accuracy problem.

**What.** `AdaptiveGain` (`server/audio/adaptive-gain.ts`) is applied *after* SilenceGate, only to forwarded frames — the gate keeps judging the raw signal against the threshold it calibrated on this room. It learns only from frames the gate classed as speech, never attenuates, is time-smoothed and soft-limited (max +21.6 dB). `MicHealthMonitor` classifies a 4 s window into `ok | listening | too-quiet | clipping | noisy | no-signal | warming-up`. New WS event `mic:health` (cadence: once per second of *processed audio*, so deterministic in tests and silent when nothing flows) and operator command `mic:auto-gain`; the setting persists.

## 97. Spoken-Reference Normalization; Explicit Beats Relative

**Why.** Probing the detector with 20 natural phrasings found 8 misses and 2 wrong verses: "1ère Jean 4:8" displayed John 4:8 instead of 1 John 4:8 — both exist, so the hallucination guard cannot catch it.

**What.** `normalizeSpokenReferences()` (shared by `RegexDetector` and `NavigationCommandDetector`): ordinals only before numbered books ("wait a second John" untouched), French/English number words in reference context (compounds up to 199), the "v." abbreviation, multi-word book names. New compact forms "Jean 3.16", "Romains 8, 28", "Ésaïe 53 5" and filler words ("Matthieu au chapitre 5"). Result: 20/20, zero false positives on 20 trap sentences (both sets are tests).

In the same utterance, a valid explicit reference now supersedes relative navigation parsed from the same words ("Psaume 23 verset 1" no longer also means "verse 1 of the current chapter"), removing a race that displayed a second, wrong verse.

## 98. Verse-by-Quotation Suggestions

**Why.** "Quote without explicit reference" was the most common coverage gap in real services.

**What.** `QuoteMatcher` (`server/detector/quote-matcher.ts`) fingerprints the bundled LSG 1910 text as overlapping 5-word runs (31,170 verses, ~0.5 s lazy build off the startup path, < 0.3 ms per transcript). A candidate needs ≥ 4 distinct runs (8 verbatim words), ≥ 35 % of the verse, and to beat every non-adjacent verse 2:1. Simulated readings with 10 % word errors: 0 wrong verses out of 487, 72 % recall.

**Scope boundary.** This is deterministic text matching, not the deferred semantic detector: it only recognizes wording close to LSG 1910 and cannot produce a non-existent reference. Because a preacher may quote without wanting a display, a match is **always** a pending suggestion (`verse:pending` with `origin: "quote"`), never shown automatically, even in auto mode. Final transcripts only; skipped when an explicit reference was already found; 60 s per-verse cooldown.

## 99. Offline whisper.cpp Backup (moved from ROADMAP "Deferred")

**What.** The last link of the chain: Deepgram → Groq → local Whisper, only when the operator enabled it and it is installed.

- `LocalAsrInstaller` downloads on demand into userData (never in the installer, never in asar): whisper.cpp **v1.8.0** Windows x64, SHA-256 verified before extraction, only `whisper-server.exe` + 4 DLLs written (minimal central-directory zip reader; files are chosen by exact name, so no zip-slip); model `base` (142 MB) or `small` (466 MB) verified against whisper.cpp's published SHA-1.
- `WhisperServerProcess` keeps the model loaded, waits for `/health`, restarts with bounded backoff, and is always stopped in `shutdown()`.
- `LocalWhisperProvider`: utterance-aligned WAV batches with per-request language and a biblical prompt, one request at a time, bounded backlog (drops the oldest rather than falling behind).
- Groq hands over after sustained network errors (3 consecutive), so a clean outage switches within about three utterances; a hanging network can take up to 3 × 15 s.
- Rejected alternative: Transformers.js + onnxruntime-node would add ~300 MB of native binaries (plus sharp) to every install.

**Limits.** Windows x64 only. The integration was verified against the real `whisper-server` built from v1.8.0 using whisper.cpp's weightless test model; transcription *quality* with the real models must be validated on the target machine.

## 100. Operator Console Redesign ("Vespers") and Hardening

- Solid, quiet surfaces replace the blurred purple/pink mesh; one signature element, the broadcast **tally** around the congregation-screen preview (red: on screen; amber: waiting for confirmation). State colors are fixed; only action color follows church branding (with contrast-safe ink).
- Live view: command bar (Enter shows), program preview, "Heard" strip, side column (pending card, mic health), tools drawer. All element ids used by `dashboard.js` kept. Stylesheet in `dashboard.css`.
- Overlay: one orchestrated reveal per verse; the fullscreen backdrop now truly covers the frame (the padded card left poster/video visible at the edges); French book names for French translations (it showed "John 3:16" to French congregations); the connection pill hides once connected instead of staying in the live stream.
- Remote: on-screen state and "Clear the screen" (`verse:clear`), language from the phone.
- Hardening: every webContents refuses cross-origin navigation and `window.open` (the dashboard preload exposes the operator bridge); self-hosted fonts (no render-blocking Google Fonts); `.woff2` served with CORS for the sandboxed preview; CI runs typecheck + tests on every push and gates the installer.

## 101. French Speech Coverage — Second Probing Round (Prepositions, Ordinals, Titles)

**Why.** Re-running section 97's method — probe the real detectors with natural phrasing, fix
only what the probe proves — over ~70 more French sentences found four shapes a French-speaking
church says constantly, and one wrong-verse bug:

- `"Jean 3 au verset 16"`, `"Jean chapitre 3, au verset 16"`, `"lisons Jean au chapitre 3 au
  verset 16"`: missed entirely. French puts a preposition in front of the keyword ("au verset"),
  and every pattern expected the number to be followed by the keyword directly. The second one
  was worse than a miss: `NavigationCommandDetector` parsed it as **two** commands (goto-chapter
  John 3 plus bare verse 16 of the *current* chapter) — a race that can display a second, wrong
  verse, exactly the failure section 97 removed for "Psaume 23 verset 1".
- `"Jean chapitre premier"` / `"au premier verset"` / `"Jean verset premier"`: missed. No pattern
  accepted a word in a number slot, so French ordinals — the natural way to say "chapter/verse
  one" — were invisible.
- `"l'Apocalypse de Jean chapitre 21 verset 4"` displayed **John 21:4**. The full French title of
  Revelation collapsed onto its last word, and John 21:4 exists, so the hallucination guard could
  not catch it: section 97's "1ère Jean" failure class, again.
- `"Actes des apôtres chapitre 2 verset 4"`: missed (multi-word book group — section 97's
  "Cantique des cantiques" limitation, still applicable elsewhere).
- `"le chapitre d'après"` / `"le verset d'avant"`: no command at all.

**What.**

- `normalizeSpokenReferences()` (still the shared pre-pass for both detectors): a French/English
  preposition directly in front of the *verse* keyword is dropped (`"au verset 16"` →
  `"verset 16"`); positional ordinals are rewritten into the `"<keyword> <number>"` order every
  pattern expects, in both word orders ("premier verset" and "verset premier") and repeatedly,
  since one phrase can carry two; the two remaining multi-word French titles (`"Actes des
  apôtres"`, `"l'Apocalypse de (saint) Jean"`) collapse to a single word, as `"Cantique des
  cantiques"` already did.
- `RegexDetector`: `SPOKEN_REFERENCE_DOUBLE_KEYWORD_PATTERN` gained the same optional
  `"le/the"` before its second keyword that its own first-keyword alternation and the navigation
  detector already had — `"Jean chapitre 3, verset 16"` matched while `"…, le verset 16"`,
  the same sentence with French's article, silently produced nothing.
- `NavigationCommandDetector`: four French relative phrases (`"chapitre d'après"`,
  `"verset d'après"`, `"chapitre d'avant"`, `"verset d'avant"`), and typographic apostrophes
  (U+2019, U+02BC, U+00B4, backtick) fold onto the straight one before phrase matching, so
  `"l’écran"` and `"l'écran"` are one phrase.
- The in-app Voice Commands reference (section 78) lists the new phrases.


**Deliberately not done, and why.**
- The preposition is *not* stripped in front of `"chapitre"`. The chapter side is already accepted
  by `SPOKEN_REFERENCE_DOUBLE_KEYWORD_PATTERN`'s own `au|à|a|dans le|in|at` link, while removing
  it would blind `BARE_CHAPTER_VERSE_PATTERN`, whose lookbehind needs the lowercase word sitting
  in front of `"chapitre"`: `"Allons au chapitre 9, verset 3"` matched only because "au" was
  there. The existing test caught this during development — the reason this note records it.
- Positional ordinals are French-only. English `"second"` is also a unit of time and `"a second
  verse"` means `"another verse"`, so `"give me a second verse"` must never become verse 2 (the
  same reasoning as section 97's `"wait a second John"` guard). English `"the first chapter"`
  therefore behaves exactly as it did before.
- A positional ordinal is **not** rewritten when a chapter is stated later in the same sentence:
  `"dans le premier verset du chapitre trois"` means chapter 3 verse 1, and the bare-verse
  rewrite would resolve against the *current* chapter — a valid but wrong verse, the one thing
  the hallucination guard cannot catch. Such an utterance produces no command, as before.
- `"chapitre premier"` with no stated book produces no command: `NavigationCommand` has no
  bare-chapter kind, so nothing is invented to serve it.
- No new clear synonyms (`"enlève l'écran"`, `"vide l'écran"`): section 65's fixed-synonym-list
  discipline, and clearing is already covered by `cancel`/`annuler`/`effacer`.

**Boundary check.** No new command kinds, no new WS actions, no interface or contract change, no
new provider or dataset, and no bypass of `KnownValidVerseIndex` — this is the same detector
surface with better spelling coverage. Both wrong-verse regressions are pinned by test
(`"l'Apocalypse de Jean"` must never appear as `john`), the guard is asserted in both the
normalizer and the navigation detector (the latter asserts an *empty* command list), and the
detector's own probe list is now 29 recognized phrasings against 25 trap sentences.

## 102. Transcription Corrector Hardening — 31,170-Verse Ground-Truth Audit

**Why.** The section 101 probe only ran the corrector over ~70 reference
phrasings, never over the text the app actually reads: the 31,170 bundled
Louis Segond verses, which QuoteMatcher fingerprints word-for-word. Running
`correctTranscription()` over every verse found **3,290 verses (10.6%)**
rewritten — almost all of it damage, not repair:

- Spoken numbers were rewritten into digits ("quatre-vingts" to "80"),
  so the verse's own 5-word runs no longer matched what a preacher reads.
- Accents were stripped ("Ou es-tu?" for "Où es-tu?").
- 48 verses had a real French word replaced by a reference word ("son sang
  sera versé" to "… sera verset", "si son mari les annule" to "… les
  annuler", "la somme" to "la psaume").

**What.** Two rules now keep the corrector off ordinary and quoted speech:

1. The corrector never rewrites spoken numbers and never strips accents.
   Rewriting a *spoken reference* into the compact written shape belongs to
   `normalizeSpokenReferences()` — the detector's own context-gated,
   compound-aware pre-pass (section 97), which both detectors already run.
   Same single-owner reasoning as the FRENCH_BOOK_ALIASES discipline.
2. A correction-table key that is itself a real word (or person's name) in
   one of the app's two spoken languages is applied ONLY in a reference
   context — the same gating shape "souvent"/"web"/"passé"/"bacille" already
   used, now applied to the whole ambiguous set (see AMBIGUOUS_ENTRIES in
   `transcription-corrector.ts`). "annule" is the one exception kept working
   as a whole utterance, because that is exactly how the cancel voice command
   is spoken; its measured cost is 2 verses in the whole Bible.

After the change the full-Bible probe reports **0 changed verses**, and the
name-like entries ("Lucas", "Mathieu") still only fire where a reference is
being stated — ordinary sentences ("Lucas est venu nous voir") are audited in
the probe's ordinary-speech section, not left to assumption.

**Boundary check.** No new provider, no new WS action, no interface change,
no bypass of `KnownValidVerseIndex`; partial transcripts still never enter
the pipeline. The probe script is temporary (`scripts/__probe-corrector.ts`,
deleted before commit); what stays is the regression test set and this note.

## 103. Pipeline Latency Readout and Rundown Verse Prefetch

**Why.** Competing products advertise "sermon to screen in under 2 seconds";
the operator had no measured number, and no way to tell whether a slow verse
was the app or the venue's internet. Separately, a loaded Service Rundown is
the service plan, yet each of its verse scenes was only looked up when the
operator stepped to it — a network round-trip at the worst moment, and a
failure if the internet dropped mid-service.

**Measured first (AGENTS.md section 34).** Per final transcript, the app's own
processing is sub-millisecond (corrector 0.007 ms, spoken-reference
normalizer 0.03 ms, RegexDetector 0.04 ms, quote match 0.008 ms at p50). The
variable part is the Bible lookup, so that is what the readout exposes.

**What.**

- `LatencyTracker` (`server/core/latency-tracker.ts`): the last 100 samples,
  nearest-rank p50/p95, max, last. Nulls when empty — never an invented
  number.
- AppCore times every DETECTED verse from `TranscriptResult.timestamp` to its
  hand-off (`verse:show` in auto mode, `verse:pending` in review mode) in one
  place, `deliverDetectedVerses()`, logs `verse.latency` with `durationMs` and
  the chain's `correlationId`, and includes the snapshot in `getDiagnostics()`
  (so the diagnostics export carries it).
- Exposed to the dashboard over Electron IPC (`get-pipeline-latency`), polled
  every 5 s — **not** a WS event: the public protocol and the read-only
  overlay are unchanged. Web mode (section 80) has no readout.
- The ASR provider's own delay is not included: providers do not report it
  comparably, and it is not estimated (same rule as confidence, AGENTS.md
  section 9). The dashboard label says so.
- `rundown:load` now prefetches every verse scene (after activating the first
  scene) through the same `resolveVerse()` path scene activation uses — cache,
  circuit breaker, validated response — and displays nothing. Sequential,
  capped at 50 references, abandoned by a newer `rundown:load` or `stop()`,
  logged as `rundown.prefetch-complete` / `rundown.prefetch-failed`. The
  positive cache (500 entries, 24 h) keeps them for the service.

**Rejected.** Adding the rundown's book names to Deepgram key terms per
service: the rare books are already boosted, and
`biblical-vocabulary.ts` documents that boosting common names (Jean, Marc)
makes the model insert them where they were never said.

**Boundary check.** No new WS command or event, no provider change, no bypass
of `KnownValidVerseIndex`; partial transcripts still never reach detection
(covered by a test that a partial records no latency).

## 104. Planned-Book ASR Bias for a Loaded Service Rundown

**Why.** A loaded Service Rundown is the operator's own confirmed plan for the
service — unlike blind global vocabulary boosting, it is safe to bias
recognition toward exactly the books it names, common ones included.

**What.** `AsrProvider.setPlannedBooks?(bookIds)` — an optional method,
identical guarantee to `setCurrentVerseRef`: a lexical-bias hint only, never
influences detection, validation, or the hallucination guard (AGENTS.md
sections 8-9, 13-14).
- `plannedBookTerms()` (`server/asr/biblical-vocabulary.ts`) maps canonical
  book ids to a display name (French where `FRENCH_BOOK_ALIASES` has one,
  English name from `BOOK_CATALOG` otherwise), deduplicated.
- `DeepgramProvider.setPlannedBooks()` stores the ids and adds their terms as
  extra `keyterm`/`keywords` query parameters — capped at 15 — the next time
  `buildUrl()` runs, i.e. the next `start()`. It never forces a live
  reconnect, so audio already streaming mid-service is never interrupted.
- `FailoverAsrProvider` forwards it to both sides immediately (both already
  exist as objects; each provider applies it at its own next connect).
- `GroqProvider` does not implement it: its static prompt already names all
  66 books (`buildPrompt()`), so a planned-book addition would be redundant
  and would only spend the prompt's tight 224-token budget for nothing.
- `AppCore.applyPlannedBooks()` calls it on `rundown:load`, deduplicated,
  extracted from the rundown's own `"verse"` scenes; a harmless no-op when
  the active provider (e.g. Groq-only) doesn't implement it.

**Boundary check.** No new WS command or event, no bypass of
`KnownValidVerseIndex`, no change to what gets detected or displayed —
exercised by a dedicated regression test that a plain provider without the
method is unaffected.

## 105. Comprehensive Phonetic and Grammatical-Number Book-Name Tolerance

**Why.** Requested directly: rather than waiting for each book's own mishearing
to surface one at a time in a live log (the pattern sections 102/149 and the
two Habakkuk fixes earlier this session followed), proactively cover common
mishearings and singular/plural mismatches across all 66 books, in French and
English, before they cause a missed detection in a real service.

**What.** `PHONETIC_BOOK_ALIASES` (`server/detector/regex-detector.ts`) — a
second alias tier, deliberately separate from `FRENCH_BOOK_ALIASES` (each
book's one correct French name). Two evidence classes, cited per entry:
- **Observed live** — an exact mishearing from a real session's log (this
  session's: "Théorème"/"Théonome" for Deutéronome, "Écrisage" for
  Ecclésiaste, "Phélemone" for Philémon, "saloniciens" for Thessaloniciens).
- **Grammatical** — the canonical id's number (singular/plural) doesn't match
  the near-universal spoken form: English "Psalms" (plural) vs. the id's own
  singular "psalm"; "Revelations" (a very common everyday English
  mis-pluralization) vs. the actually-singular "Revelation"; "1 Chronicle" /
  "1 Chronique" (singular) vs. the always-plural id; the same singular
  pattern for Corinthians/Ephesians/Philippians/Colossians/Thessalonians in
  both languages.

`normalizeBookName()` now checks `FRENCH_BOOK_ALIASES`, then
`PHONETIC_BOOK_ALIASES`, before falling through to the identity/English-id
case — unchanged shape, one more tier.

**Deliberately excluded.**
- Short, already-common-word books (Job, Ruth, Acts, Judges, Kings, Numbers,
  Hebrew) — `FRENCH_BOOK_ALIASES` already accepts real-word collisions there
  (jean/marc/luc/actes/romains/jacques/pierre/hebreux), gated only by the
  surrounding "BOOK N:M" pattern; a second common-word alias for the same
  book only compounds that risk for no demonstrated gap.
- "Esther" -> "Easter": the French "H"-drop pattern (`ester`) was added, but
  the equivalent English alias was not — "Easter" is a real, unrelated word
  one edit away, and that specific collision is worth avoiding even at this
  pattern's low overall risk.
- "Song of Solomon": out of scope for an alias table. The detector's book
  group only ever captures one (optionally numeral-prefixed) word (this
  file's class doc comment); no alias, single-word or not, can make a
  three-word title match — that needs a regex change, a separate concern.

**Verified before committing** (temporary probe scripts, deleted after use,
matching section 102's own precedent): every `PHONETIC_BOOK_ALIASES` entry
resolves to a real `BOOK_CATALOG` id and never disagrees with
`FRENCH_BOOK_ALIASES` on a shared key; a battery of ordinary French/English
words that could plausibly precede "N:M" in ordinary speech (chapitre,
section, titre, hebrew, job, king, act, easter, …) does not accidentally
resolve to a book. What stays: the regression test set in
`regex-detector.test.ts`, including a round-trip check over every entry in
both alias tables.

**Boundary check.** No new WS command/event, no bypass of
`KnownValidVerseIndex` — an alias only changes which `book` string a
detected reference carries; the chapter/verse combination is still
validated downstream exactly as before, so a wrong or absent alias still
never produces displayed content on its own.

**Amendment (2026-09-30).** The very next production run's log, reading
through Habakkuk again, produced two more mishearings of the same book
neither already-added alias covered: "Abououct" and "Bakouct" (a blend of
the two 2026-09-29 entries — leading vowel dropped like "Bakouk", trailing
"ct" like "Babouct"). Both near-missed and were added to
`PHONETIC_BOOK_ALIASES` the same way, with regression tests; the pattern
this section describes — proactive coverage doesn't close off finding more
live mishearings later — holds as expected.

**Amendment (2026-11-13).** Added a small set of non-fuzzy spelling variants
for difficult names, including Habakkuk, Zechariah, Zephaniah, Obadiah,
Malachi, Philemon and Matthew. These are explicit alias-table entries, not
automatic edit-distance guesses; each alias is tested through the same
reference patterns and still has to pass `KnownValidVerseIndex`. The shared
transcript screen and Deepgram language guard also recognize these aliases as
book words. The ASR correction layer preserves them so a common personal name
such as "Mathieu" is not rewritten before the detector can apply its explicit
book alias. A live final transcript's "Phelemon chapter one verse two" near
miss added `phelemon` (and the related ASR variant `philimon`) as explicit
Philemon aliases and added the canonical French/English names to Deepgram's
static vocabulary hints.

**Cross-book follow-up (2026-11-13).** Added explicit spelling variants across
both testaments, including numbered Samuel, Ecclesiastes, Ezekiel, Hosea,
Obadiah, Nahum, Zechariah, Malachi, Galatians, Corinthians, Thessalonians and
Timothy. The aliases are exercised as full references, and a catalog-wide test
checks that every book still normalizes from its English name and has a French
name. This remains a curated spelling-alias approach, not fuzzy matching.
Deepgram's global hint list stays deliberately short; Groq's static prompt
already includes all catalog book names.

Voice navigation keeps its existing specific-phrase behavior (including
"go to the next verse"). It additionally accepts a short, fixed set of
whole-utterance alternatives such as "go to the next one", "go back one
verse", French "avance d'un verset", and the live ASR near-miss forms "go to
the next best"/"go to the nearest west". These alternatives must occupy the
entire utterance, so they cannot trigger from matching prose. No fuzzy
matching or new protocol is introduced; navigation still uses the current
validated position and the existing verse-source path.

## 106. Viewer Authentication for the Stage Display and Live Companion Pages

**Why.** Found while auditing the uncommitted WebSocket hardening recorded in
SECURITY.md item 13. That hardening is correct — `handleConnection()` now
re-checks the *negotiated* `socket.protocol` instead of trusting
`handleProtocols()` to have run — but it surfaced two things at once.

First, two shipped viewers were connecting with **no subprotocol at all**:
`apps/stage/public/stage.js` and `apps/live/public/live.js` each built
`ws://host:port/?token=…` and then opened `new WebSocket(url)`. Because `ws`
only calls `handleProtocols` when a client offers at least one protocol, those
sockets arrived with `protocol === ""`, and the role assignment
(`protocol === operatorToken ? "operator" : "viewer"`) silently classified
them as viewers — the token appended to their query string was read by
nothing. Committing the hardening as-is would therefore have turned a real
security fix into a silent outage of both pages: terminated on arrival,
reconnecting forever behind a DISCONNECTED indicator, with no test covering
page-to-server handshakes.

Second, neither page was documented here at all: the commit that introduced
`apps/stage`, `apps/live`, `stage:alert`, `stage:clear-alert`, `timer:state`,
outline detection and the glossary/service-summary work added no section for
them. In the same audit, `apps/stage/public/` turned out to ship `stage.css`
and `stage.js` with **no HTML page**, so `/stage` had nothing to serve.

**What.**
- `stage.js` and `live.js` now authenticate exactly like `overlay.js` and
  `remote.js` already did: the WS URL carries no token, and the token is
  presented as the `Sec-WebSocket-Protocol` subprotocol
  (`new WebSocket(wsUrl, [token])`). Both also handle the empty-token case by
  reporting it rather than opening a socket the server is guaranteed to
  terminate (the overlay's own `if (!token)` precedent) — otherwise the
  browser throws on an empty protocol and the page silently never retries.
- `apps/stage/public/index.html` — the missing page, built from the element
  ids `stage.js` already queried and the classes `stage.css` already styled
  (clock, countdown badge, operator alert banner, verse card, status footer).
  No new behavior: it is the markup those two files were already written
  against.
- `apps/web/status-payload.ts` — `buildPageUrls()`/`buildStatusPayload()` are
  now the single source of truth for every advertised page URL, replacing the
  literal duplicated between `/api/status` and `/api/setup`. Read-only pages
  (overlay, Stage Display, Live Companion) get the viewer token; only the
  phone remote gets the operator token, since a viewer page holding the
  operator token would be exactly the escalation AGENTS.md section 20
  forbids. Web Server Mode's startup banner now prints all four URLs instead
  of two.

**Boundary check.** No new WS command or event, no change to the action
registry, no change to role semantics (both pages stay viewers, exactly as
before), and no bypass of validation: this only makes the *existing* viewer
role the only way those pages can connect. `/stage/index.html` joins
`/overlay/index.html`, `/live/index.html` and `/remote/index.html` as a
token-bearing page URL — the compromise SECURITY.md item 3 already records
for pages whose host (OBS Browser Source, a browser tab) has no other
credential channel.

**Tests.** `apps/server/ws/client-handshake.test.ts` asserts that every
shipped page opening a WebSocket presents a protocols array and keeps the
token out of its connection URL, and that the set of such pages is exactly
the five expected ones — so renaming or adding a page fails loudly instead of
silently voiding the guard. Verified fail-closed by reintroducing both
mistakes: each produces a named violation. `apps/web/status-payload.test.ts`
pins the URL/token mapping, including that no viewer page URL ever contains
the operator token. The server half of the contract (a viewer token is
accepted, an unknown token is refused at the handshake, a tokenless
connection is terminated and never registered as a viewer) remains covered
against a real socket by `apps/server/ws/server.test.ts`.

## 107. A Second French Bible Translation (Darby), Selectable Live

**Why.** Requested directly: French support previously meant exactly one
translation, Louis Segond 1910, with no way to choose otherwise. This is
explicitly a scope change against AGENTS.md section 4's v1 lock
("multiple translations," "offline Bible database" are both listed as
NOT v1) — confirmed with the user before any code was written, and scoped
down from the original ask (which also named NIV and, ambiguously, a
second French translation) to **public-domain translations only**: NIV is
copyrighted by Biblica/Zondervan and was excluded outright; among French
options, J.N. Darby's translation is public domain and was added, while
Segond 21 (also copyrighted) was not.

**What.** `GetBibleVerseSource` (`apps/server/verse/get-bible-verse-source.ts`)
took its translation ("ls1910") baked into `DEFAULT_BASE_URL` itself,
permanently locking it to Louis Segond. Verified directly against the live
getbible.net API before writing any code (this class's own established
discipline — see its class doc comment): the same host serves every
translation under `/v2/{translation}/{book_nr}/{chapter}.json`, confirmed
concretely for a second, public-domain French translation, abbreviation
`darby` ("Bible J.N. Darby (2024) in French with Strong's numbers") — same
JSON response shape, same book_nr numbering as ls1910's own (both
independently verified against a real request, not assumed identical).
`translation` is now a constructor parameter selecting both the request
path and the `Verse.translation` field on the result.

**Live switching, not a restart.** `LocalizedVerseSource`'s `french` field
was `readonly`, fixed for the process lifetime. It now accepts
`setFrenchSource(source, translationId)`, letting a live translation switch
swap the underlying `VerseSource` directly — no AppCore teardown, no
dropped WS connections, unlike `allowPhoneRemote`'s own live-toggle (whose
restart is forced by the WS server's listen host being fixed at
construction, a constraint this class's `french` field never had). A new
`set-french-translation` IPC handler (`apps/desktop/main/index.ts`) does
exactly this: builds the right source via a new shared `buildFrenchSource()`
helper, calls `setFrenchSource()`, persists to `ConfigStore`, returns.

**Cache-key correctness — the real bug this surfaced.** `getTranslationId()`
previously returned just the display mode ("english"/"french"/"bilingual")
for `resolveVerse()`'s cache key (ARCHITECTURE.md section 16's "include
translation identity in the cache key," originally satisfied because mode
and translation were a 1:1 mapping). Once one mode ("french") could map to
two different underlying translations, that stopped being true: switching
from Segond to Darby without changing `getTranslationId()` would have
served back a stale Segond-cached verse under the same "french" cache key —
a real, silent wrong-translation-displayed bug, not cosmetic. Fixed by
folding the active French translation into the id itself
(`french:ls1910` / `bilingual:darby`, etc.); English is unaffected (one
translation, always has been). Covered by
`localized-verse-source.test.ts`'s new tests for both the id format and
`setFrenchSource()` actually changing which source is called.

**Offline fallback stays Segond-specific.** The bundled offline Bible
(section 77) is Louis Segond 1910 text — it only ever backs the `ls1910`
source. Selecting Darby means a live-API-only lookup, no offline fallback;
if getbible.net is unreachable, a Darby lookup simply fails loudly (AGENTS.md
section 46 — an honest, documented gap, not a silent one), the same
"degrades to the plain live source" honesty section 77's own comment
already established for when the bundle itself fails to load.

**Config.** `ConfigStore.frenchTranslation` (`"ls1910" | "darby"`, validated
against a new `FRENCH_TRANSLATIONS` list), absent-defaults-to-`"ls1910"`
for every existing install, same backward-compatible shape as
`verseLayout`/`verseConfirmationMode`. Not a setup-screen control — live
dashboard toggle only (a new "French Translation" segmented control),
matching `verseConfirmationMode`'s own "ongoing choice, not a one-time
install decision" reasoning.

**Renderer book-name rendering.** `apps/overlay/public/overlay.js` and
`apps/remote/public/remote.js` each independently decide whether to render
a French book name via a small `FRENCH_TRANSLATIONS` set keyed on
`verse.translation`. Both updated to include `"darby"` alongside the
existing Segond aliases — missed, both book names would have silently
fallen back to English for a Darby-sourced verse.

**Boundary check.** No change to `KnownValidVerseIndex` or the
detection/validation pipeline — a translation choice only changes which
`VerseSource` a validated reference is looked up against, exactly the same
seam `FreeApiSource`/`GetBibleVerseSource` already occupied. No new WS
command; `set-french-translation` is Electron IPC only, like
`set-verse-confirmation-mode`.

## 108. Preset Overlay Visual Templates ("Verse Card Style")

**Why.** Requested alongside section 107, as a distinct ask: a handful of
ready-made visual looks for how the verse card itself appears — "Classic,"
"Banner," "Minimal," "Elegant" — the operator picks from, independent of
`verseLayout` (fullscreen/lower-third is *where* the card sits; this is
*what it looks like* there). Not a v1 scope-lock item — no AGENTS.md
override needed, unlike section 107.

**What.** Four CSS classes on `#verse-card` (`apps/overlay/public/index.html`):
`classic` (no extra class — the overlay's existing, unmodified appearance,
zero regression risk for every current install), `tpl-banner` (solid
high-contrast card, thick accent-colored top border, sans-serif),
`tpl-minimal` (no card chrome at all — transparent, border/shadow/blur all
removed, text-only), `tpl-elegant` (thin accent-colored border, generous
padding, soft accent glow, increased reference letter-spacing). Each
template also gets a `#verse.fullscreen`-scoped override: fullscreen's own
existing rule (`#verse.fullscreen #verse-card`) has higher CSS specificity
than a bare `#verse-card.tpl-*` rule and would otherwise silently erase
every template's chrome back to fullscreen's plain transparent default —
the one layout mode the app actually defaults to (section 82), and so the
one case this feature would most need to keep working in. Deliberately
does not touch `#verse-text`/`#verse-secondary-text`/`#verse-reference`
`font-size` anywhere: `overlay.js`'s `fitVerseText()` always sets it as an
inline style, which silently overrides any stylesheet declaration
regardless of specificity (the same constraint `#verse-secondary-text`'s
own comment already documents).

**Wiring — reuses the branding:update precedent, not a new mechanism.**
`organizationName`/`accentColor` (section 94) were already "static for the
process lifetime, synced to every viewer on connect via branding:update,
never a live command" — `overlayTemplate` joins them exactly, on the same
`AppCoreOptions` and the same `branding:update` payload
(`packages/contracts/ws.ts`'s `BrandingUpdatePayload` gained the field).
`apps/overlay/public/overlay.js`'s existing `applyBranding()` now also
toggles the right `tpl-*` class on `#verse-card` from the same payload.

**A restart, deliberately, like branding.** Because it rides the same
"static, synced on connect" mechanism as organizationName/accentColor,
changing it costs the same as changing those: a torn-down and rebuilt
AppCore (`sameServiceConfig` in `apps/desktop/main/index.ts` now compares
`overlayTemplate` for exactly this reason, mirroring the comment already
there for organizationName/accentColor). The new `set-overlay-template` IPC
handler is therefore shaped exactly like `set-allow-phone-remote`
(persist, then `shutdown()`-then-`startServices()`), and the dashboard
confirms with the operator first, naming the same consequence (mic/ASR/all
WS clients briefly disconnect) that toggle's own confirmation dialog
already names.

**Config.** `ConfigStore.overlayTemplate` (validated against a new
`OVERLAY_TEMPLATES` list), absent-defaults-to-`"classic"`. Not a
setup-screen control — a live dashboard toggle (a new "Verse Card Style"
segmented control of four buttons), same non-setup-screen reasoning as
section 107's translation toggle, just with a restart-and-confirm cost
instead of a free hot-swap.

**Tests.** `app-core.test.ts` gained a dedicated
`branding:update`-includes-`overlayTemplate` test, mirroring the existing
organizationName/accentColor sync test exactly.

**Boundary check.** Purely a rendering hint — AppCore's detection/
validation/WS-command pipeline is entirely unaware `overlayTemplate`
exists; it flows straight from config to the branding broadcast and
nowhere else. No new WS command (reuses the existing `branding:update`
event), no security-boundary change.

## 109. NDI Output Hardening (Measured Defects, Not Guesses)

**Why.** Section 62 shipped NDI as an optional transport and listed frame cadence and the
real-world proof as open. Running the *current* offscreen-window setup in real Electron (Xvfb,
the `scripts/ndi-window-probe.ts` probe) found four defects, each reproduced before any change:

| # | Observed with the shipped code | Consequence in a receiver |
|---|---|---|
| 1 | Offscreen window created with no size: frames were **800×600** | Wrong resolution and aspect for any production switcher |
| 2 | No `transparent`: background pixel `[255,255,255,255]` | Overlay arrives on **opaque white**, not as an alpha overlay |
| 3 | Electron paints **premultiplied** BGRA (50 % red → `[0,0,128,128]`); NDI documents BGRA as *"not pre-multiplied"* | Translucent cards, shadows and anti-aliased text edges arrive too dark |
| 4 | `paint` fires only when Chromium repaints: **2 paints in 2 s** on an idle overlay | A source that sends nothing for minutes looks frozen or "no signal" |

**What changes** (all inside `apps/desktop/main/`, section 62's ownership unchanged):

- **One window factory** (`createNdiWindow`) replaces two copy-pasted constructors: `transparent: true`,
  `frame: false`, `backgroundColor: "#00000000"`, `backgroundThrottling: false`, then
  `setContentSize(1920, 1080)` immediately after creation. Measured: `enableLargerThanScreen` *breaks*
  transparency and a bare `width/height` is clamped to the display, so a 1366×768 laptop would otherwise
  emit a 1366×768 source; `setContentSize` after creation gives an exact 1920×1080 with alpha intact.
- **Straight alpha.** `unpremultiplyBGRA()` (pure, unit-tested) converts before sending. Opaque and
  fully transparent pixels are skipped, so the cost is paid only by edge pixels, and only on frames that
  actually changed (the converted buffer is cached for repeats).
- **Steady cadence.** A single self-rescheduling, `unref()`'d timer re-sends the latest frame: 30 fps while
  the overlay changed in the last 2 s, 10 fps when idle. Never more than one send in flight and one pending
  frame (section 62.2's bound is kept); a repeat never queues behind a real change.
- **Bounded failure policy** (AGENTS.md sections 36–38). Consecutive send failures are counted, not logged per
  frame; at 5 the output enters `error` and recovers with capped exponential backoff (1 s → 30 s, at most
  5 attempts) by recreating the sender. After the attempts it stays in `error`, observable, and never spins.
- **Races and teardown.** `start()`/`stop()` carry a generation token so a `stop()` during an in-flight
  `send()` cannot leak a sender; a rejecting `destroy()` is logged, not thrown.
- **Renderer crash recovery.** `render-process-gone` on the offscreen window reloads it (bounded), because
  a dead renderer otherwise leaves the NDI source silently frozen.
- **Observability.** `NDIOutputStatus` gains `stats` (frames sent / repeated / superseded, failures,
  resolution, measured fps over a bounded window), surfaced in the dashboard's NDI status line.

**Unchanged.** NDI stays optional and additive (section 62.4): a missing native module is `unavailable`,
Browser Source keeps working. The overlay page is unaware of NDI.

**What is still not proven.** The probe exercises the real Electron offscreen path, and the sender is unit-
tested against a fake `NDIModule`. No NDI receiver and no NDI runtime were available in the development
environment, so the final hop (grandiose → network → a receiver) is **unverified here**; section 62.5's
licensing and per-platform packaging gates are unchanged and still release gates.

## 110. Phase 2 Feature Note — Overlay Style System (Palettes, Brand Items, Overlay Settings)

**Scope change, recorded.** `ROADMAP.md` lists *"Branding engine (as a distinct subsystem)"* as Deferred
and AGENTS.md section 4 lists *branding engine* in the locked set. The owner explicitly requested a
church logo and name that can be positioned freely, grouped colour palettes with several design models,
and a dedicated Overlay settings area with live editing. This section is that approval's architecture
note (section 59.3), and `ROADMAP.md` moves the item out of Deferred accordingly. It stays a *bounded
slice*: styling of the existing overlay, not a general design tool, not a plugin or theme marketplace, not
per-service scheduling of looks. Sections 92, 94 and 108 are subsumed: their inputs seed the defaults below.

### 110.1 Ownership and boundaries (AGENTS.md section 5 kept)

- **Contracts**: `packages/contracts/overlay-style.ts` — types and the closed enum lists only.
- **Pure domain**: `apps/server/overlay/` — `palettes.ts` (the catalog and WCAG contrast helpers) and
  `overlay-style.ts` (defaults, `normalizeOverlayStyleSettings()`, `resolveOverlayStyle()`). No I/O,
  deterministic, unit-tested. The detector, ASR and verse source know nothing of it.
- **AppCore** holds the current resolved style and broadcasts it; it does not interpret colours.
- **Overlay page** is still a read-only viewer (section 20): it *receives* style, it never sends commands.
- **Renderer** never touches the filesystem or secrets: it calls narrow preload methods.

### 110.2 Data model

`OverlayStyleSettings` (what is stored): `paletteId` (a catalog id or `"custom"`), optional `customColors`,
`card` (one of `classic | banner | minimal | elegant | glass | ribbon`), and `brand.name` / `brand.logo`.
Each brand item has `visible` plus a **placement**: `x`, `y` (percent of the frame, item centre), `scale`
(0.25–4), `rotation` (−180–180°), `opacity` (0–1). The name adds `text` (≤ 60 chars), `font`
(`serif | sans | mono`, the faces already bundled), `size` (12–160 px at 1080p), `weight`, optional `color`
(absent = palette text) and `plate` (the translucent pill the old watermark had). The logo adds `version`
(0 = none; bumps cache-bust the image).

`OverlayStyle` (what viewers receive, event `overlay:style`) = settings + `revision` + the **resolved**
colours, so the overlay never needs the catalog. Seven colour roles: `backdrop`, `card`, `cardOpacity`,
`text`, `textSecondary`, `accent`, `border`.

### 110.3 Palettes

A catalog of ~24 built-in palettes in six groups — **Classic**, **Light**, **Liturgical** (Advent, Christmas,
Lent, Easter, Pentecost, Ordinary Time), **Bold**, **High contrast**, **Clear text** — each with English and
French labels, plus **Custom** (the operator picks every role). *The default palette reproduces today's
overlay exactly*, so an existing install changes nothing until the operator chooses.

Every built-in palette is gated by a test: body text ≥ 4.5:1 (≥ 7:1 in High contrast) against its
backdrop, secondary text ≥ 4.5:1, accent ≥ 3:1 (the reference line is large text), and translucent cards
are checked composited over both black and white (worst-case video). Clear-text palettes have no card by
design and are tested against the fullscreen backdrop only. Custom colours are not blocked (the operator's
choice); the dashboard shows the live ratio and a warning below 4.5:1.

### 110.4 Live apply path (no restart, no new WS command)

`renderer → IPC set-overlay-style → main validates → AppCore.setOverlayStyle() → broadcast overlay:style`,
then the config is persisted (debounced, atomic temp-file + rename per AGENTS.md section 29). Section 108's
restart-and-confirm cost for `overlayTemplate` goes away: it was a consequence of constructing branding at
AppCore build time, not a requirement. The public WS *command* registry does not grow (AGENTS.md
section 19): `overlay:style` is a server-only **event**, validated in `ACTION_REGISTRY`, synced to every
viewer on connect (the section 94 late-join pattern) so an OBS reload or the NDI window is never stale.
`branding:update` is still sent unchanged for older viewers. Ordering (section 22): `revision` increases
on every change and the overlay resets its high-water mark on each (re)connect, so a restart cannot make
fresh state look stale.

### 110.5 Validation and security (AGENTS.md sections 15, 17, 28)

`normalizeOverlayStyleSettings()` treats its input as untrusted: unknown keys dropped, enums checked
against the closed lists, numbers clamped, text length-capped and control characters stripped, colours
accepted **only** as `#rrggbb` (so a value can never inject CSS into a `style` property). The overlay
writes text with `textContent` and colours/geometry through CSS custom properties — never `innerHTML`.
A corrupt stored style degrades to defaults field-by-field (recoverable state is preserved) and is logged.

### 110.6 Logo

Picked through a native dialog in the main process, then **validated, not trusted**: ≤ 5 MB input; the
format is decided by magic bytes (PNG/JPEG/WebP; **never SVG**, which can carry script and would be served
same-origin); decoded with `nativeImage`, bounded to 4096 px and downscaled to ≤ 1024 px wide, then stored
as a normalized PNG in the user-data directory (atomic write). It is served by `StaticServer` at
`/brand/logo` (GET/HEAD, ETag/304, `nosniff`, `no-referrer`, the existing hardening) so the overlay's CSP
(`img-src 'self'`) is unchanged. No remote URLs, no base64 blobs over the WebSocket.

### 110.7 Dashboard and preview

A new **Overlay** view (sidebar) contains: palette picker (grouped swatches + custom), card design, church
name, logo, per-item placement (drag on the live preview, arrow-key nudge, sliders, nine anchor presets,
reset), and the NDI status/toggle (section 109). Both English and French strings. The preview is the *real*
overlay in the existing preview iframe plus an interaction layer, so what the operator sees is what
OBS/NDI render. A design-sample mode (`?designPreview=1`) shows a clearly-placeholder card ("Your verse
will appear here") in that preview only; it contains no Bible text, so the hallucination guard
(sections 13–14) is untouched: nothing here displays an unverified verse.

### 110.8 Tests required

Palette contrast gate; normalization (clamps, enums, hex-only, length, unknown keys, corrupt input);
`resolveOverlayStyle` (custom vs catalog, defaults identical to legacy); AppCore broadcasts `overlay:style`
on change and on viewer connect; registry validation; ConfigStore round-trip + corrupt-field recovery;
logo validation (magic bytes, SVG refused, oversize refused); `/brand/logo` route (200/304/404/HEAD,
headers); NDI `unpremultiply`, cadence, failure/backoff, generation-token teardown.

### 110.9 Implementation status and deviations (recorded after the build)

Implemented: contracts, palette catalog (24 palettes, six groups, contrast-gated), normalization,
`overlay:style` event with late-join sync, `AppCore.setOverlayStyle()`, `ConfigStore.overlayStyle`,
`OverlayStyleController` (debounced atomic persist, logo ownership), logo import and `/brand/logo`,
the overlay page's CSS-variable refactor plus `glass` and `ribbon` designs, `?designPreview=1`, the
dashboard Overlay view (palette picker, custom colours with live contrast, card design, name and logo
editors, drag/wheel/arrow/anchor placement, reset) in English and French, and the NDI panel moved into
that view.

Deviations from the design above, and why:

- **Default palette.** Reproducing today's overlay *exactly* fails the contrast gate at the legacy
  scrim opacity over white video, so `gilt-night` uses card opacity 0.62 and a slightly brighter
  second-language colour (`#f2f4f7` instead of 75% white). Dark translucent palettes use 0.74.
- **Legacy inputs seed the style once.** `overlayTemplate` seeds the card design, `organizationName`
  seeds a visible church name, and `accentColor` becomes a custom palette that is the default plus that
  accent, so an existing install looks the same until the operator edits it.
- **`set-overlay-template` is kept** as a compatibility IPC but now applies live; the restart and
  confirmation are gone. The old Settings card was removed.
- **One outbound message from the overlay.** In `?designPreview=1` only, the page posts where its
  brand items are (percent of frame) to its parent so the editor's handles fit. The page never
  listens for messages, so this is not a control channel (section 20).
- **Corruption logging.** `ConfigStore.decode()` repairs a corrupt `overlayStyle` silently because it
  has no logger; the repaired value is what gets used and later persisted.
- **Contrast helper duplicated** in the renderer (about 15 lines) because the renderer has no build
  step; the catalog itself is fetched over IPC (`get-overlay-style-meta`), so there is one source of
  palettes.

Not proven: the native logo dialog, `nativeImage` decoding and real Electron IPC were not run (no
desktop session); delivery of the styled frame to a real NDI receiver (section 109).

## 111. Operator Console Finish Pass (Recent Verses, Shortcuts, Toasts, Rundown, Media, Glass)

Renderer-only (`apps/desktop/renderer/`). No WS message, IPC channel, config field or server code
changed.

- **Recent verses.** The Live view keeps the last 9 references seen in `verse:show` this session,
  in memory only (the History view stays the persistent record). Clicking a chip, or `Alt+1`–`9`,
  sends an ordinary `verse:override` with `{ book, chapter, verse }`, so a recall is validated and
  looked up exactly like a typed reference (section 14, AGENTS.md section 50). Cached verse text is
  never re-displayed on its own.
- **Keyboard shortcuts.** Every shortcut clicks the existing button for that action (Show pending,
  Clear, Start/Stop listening, view switch), so there is no second command path. `Ctrl+M` is avoided
  because the default Electron menu binds it to Minimize; the mic toggle is `Ctrl+Shift+M`. A
  read-only reference opens with `?` or the header keyboard button.
- **Toasts.** `log(…, "error")` also shows a toast (bounded to 3, identical messages refreshed, not
  stacked). The reconnect cycle opts out because the status pill already reports it.
- **Header.** Each toggle has a visible caption (Verses / Detection / Interface): two of them used
  to read "EN | FR" with nothing saying which was which. A wall clock and an on-air timer (time
  since the current item went live) were added.
- **Reference field.** Turns green when the text parses as `Book C:V` with the same client-side
  parser the Show button uses; the server remains the authority on whether the verse exists.

### 111.1 Rundown and Media Library redesign, glass surfaces

Still renderer-only; same commands (`scene:next`/`previous`/`goto`, `rundown:load`, `media:select`,
`poster:set`/`clear`, `media:set-duration`), no new ones.

- **Rundown.** A Now / Next pair, a progress bar and large transport buttons, beside a vertical
  running order (done / live / next states). All of it is derived from the last `rundown:state`;
  when the rundown was loaded by another console the length is unknown and the UI says so instead
  of guessing. `PageDown`/`PageUp` drive Next/Previous when not typing, so a presentation clicker
  works; they do nothing while no rundown is loaded.
- **Rundown builder.** Draft rows reorder by drag and drop (arrow buttons kept for keyboard users),
  can be duplicated, and verses shown this session can be added in one click. Enter in the verse
  field adds the scene. Adding a recent verse stores only its reference; the server validates and
  looks it up when the scene goes live.
- **Media library.** Title search (accent-insensitive), type filter with counts, sort (library
  order, name, type) and a tile-size slider (remembered in `localStorage` as a per-viewer
  convenience). Tiles are 16:9 with type, on-screen and poster badges; a video tile plays a muted
  preview on hover, locally only — nothing is sent until it is clicked. The now-playing bar floats
  at the bottom of the view.
- **Glass.** Panels are translucent over a fixed lit backdrop. Real `backdrop-filter` blur is
  applied only to non-scrolling surfaces (header, rail, modals, now-playing bar, toasts) because
  blurring scrolling content repaints every frame. Panel opacity is high enough to keep the text
  contrast of the previous solid surfaces; `prefers-contrast: more` makes panels nearly opaque.

Not proven: verified in a browser harness with a stubbed preload and a fake WebSocket, not in a
running Electron window. GPU cost of the blurred surfaces was not measured on a low-end laptop.

## 112. Backend Hardening: Media Import, Drag-and-Drop, Persistent Stores

Found by reading the code paths and writing a failing test for each defect first. No WS message or
public contract changed. One new renderer-to-main IPC (`import-media-drop`) and one preload method
(`importDroppedMedia`), described below.

**Defects fixed**

- **Lost or duplicated imports.** `MediaLibrary` checked title uniqueness, then did async file work
  before recording the cue, so two simultaneous imports of the same title could both pass. All
  mutations (`import`, `rename`, `setAutoClearDuration`, `remove`) now run one at a time.
- **Half-failed writes.** A failed metadata write left a cue in memory with no file on disk (or a
  copied orphan file). `import` now rolls back the cue and deletes the copy; `rename` and
  `setAutoClearDuration` restore the old value; `remove` persists metadata before deleting the file,
  so a failure leaves a fully usable cue instead of a listed cue whose file is gone.
- **Temp-file collision.** `MediaLibrary`, `SessionHistoryStore` and `ConfigStore` named temp files
  `pid.Date.now().tmp`, so two saves in the same millisecond shared a name and raced the rename.
  Writes are now serialized per store, temp names carry a counter, and a failed write removes its
  temp file. `ConfigStore` is serialized per save, but callers that load, change one field, and save
  can still overwrite each other's field. That read-modify-write pattern is not fixed here.
- **Corrupt metadata silently overwritten.** An unparseable `media-cues.json` or
  `session-history.json` was treated as empty, and the next write replaced it, destroying the history.
  It is now renamed to `<file>.corrupt-<time>` first, and `load()` returns a report (loaded, skipped,
  quarantined path) that both entry points log.
- **Tampered stored filenames.** `/media/<id>` serves `join(mediaDir, storedFilename)` and the
  filename was read back from JSON unchecked, so an edited entry like `..\..\x.png` could make the
  static server read outside the media directory. `load()` now accepts only `<ulid><allowed
  extension>` and drops duplicates and malformed entries.
- **Wrong files accepted.** Only the extension was checked. Import now also requires a regular,
  non-empty file within a per-kind size limit (image 50 MB, audio 500 MB, video 4 GB) whose first
  bytes match the format its extension names (`media-signature.ts`). This is a signature check, not
  a decoder: it proves the file is the claimed container, not that it plays. Titles are trimmed and
  limited to 120 characters.
- **Duplicate title forced re-picking the file.** `confirm-media-import` cleared the pending file
  before importing, so a title error meant starting over. A title error now keeps the pending file so
  the operator edits the title in the open dialog.
- **Web upload route** answered operator mistakes with HTTP 500 and trusted body field types. Now 400
  for `MediaImportError` and a type check on the body.

**Drag and drop.** Dropping files on the dashboard shows a drop overlay and queues up to 20 files,
named one at a time through the existing title dialog. The renderer never reads a path or file bytes:
the preload resolves the path with `webUtils.getPathForFile()` and sends it to `import-media-drop`,
which runs `checkDroppedPath()` before any filesystem access. It accepts only a local drive-letter
path with a supported extension; UNC and `\?\` paths are refused because merely stat-ing a network
path makes Windows contact that server. The same `MediaLibrary.import()` validation then applies as
for the file picker.

**Second pass: concurrency, WebSocket server, Deepgram**

- **Config lost updates.** Handlers that did `load()` then `save({ ...existing, x })` could overwrite
  each other's field when two interleaved. `ConfigStore.update(mutate)` does load, change and write as
  one step on the same queue; every such handler now uses it (through `persistConfig()` in main, which
  logs a failed write instead of refusing a toggle that already took effect). `set-asr-strategy` and
  `set-local-asr` use it directly.
- **WebSocket server crash paths.** `onCommand`, `onAudioFrame`, `onViewerConnected` and
  `broadcast()`'s `send` ran unguarded inside `ws` listeners, so any throw became an uncaught
  exception and ended the process mid-service. They now go through `guarded()`, which reports through
  `onRejected` and keeps the connection up. New bounds (AGENTS.md section 36): at most 64 connections
  and 100 JSON commands per second per connection, excess dropped and reported once per window. Audio
  frames are not counted against the command limit.
- **Deepgram.** Valid JSON that is not an object (`null`, a number) threw inside the socket listener;
  external messages are now shape-checked. A throwing transcript consumer is reported via `onError`.
  `start()` had no connect timeout, so a blackholed connection left the microphone starting forever
  and `active` set; it now fails after `connectTimeoutMs` (10 s) and can be retried.
- **Checked and found sound:** the Groq provider (request timeout, bounded buffers, rate-limit
  backoff, consecutive-failure handling) and the failover/hybrid wiring were read; no change made.

**Tests added.** 38 in total (25 for the media and history work above, then config `update`, WS, Deepgram): signature check, content mismatch, empty file, directory, missing file, title
limits, concurrent same-title imports, 12 concurrent imports, rollback on write failure (import and
remove), corrupt-file quarantine for media and history, tampered-filename load, retryable-title
classification, dropped-path checks, history and config concurrency.

Not proven: the real Electron drop (`webUtils.getPathForFile`, IPC) was not run; the renderer flow was
exercised in a browser harness with a stubbed bridge. Files over 4 GB and real disk-full conditions
were not exercised.

## 113. Offline faster-whisper Backend (second local engine behind the same chain)

**What.** The operator can now choose which engine is the offline last resort: whisper.cpp
(section 99, unchanged, still the default) or faster-whisper (CTranslate2), the engine of the
open-whisper project (MIT). The chain order does not change: Deepgram → Groq → local. Cloud
stays primary; this is not a local-first mode.

- **Same contract, new backend.** `apps/server/asr/faster-whisper-sidecar/server.py` is a small
  stdlib HTTP server around faster-whisper that speaks whisper.cpp's `/health` + `/inference`
  contract, so `LocalWhisperProvider` and `WhisperServerProcess` are reused. The only change to
  them is an optional `buildArgs` hook. The `AsrProvider` boundary is untouched; no new provider
  class, no new WS action, no contract change.
- **Engine logic adapted from open-whisper** (`whisper_client.py`): CPU `int8` by default, a
  warm-up inference before `/health` reports ready (CUDA failures only surface on a real run),
  segment filters (compression ratio, average log-prob, no-speech probability), a back-to-back
  n-gram repetition guard, VAD filtering. Attribution: THIRD_PARTY_NOTICES.md. The rest of
  open-whisper (Tauri shell, SQLite, ChromaDB search, LLM summaries) is deliberately not used.
- **Installer, on demand, never shipped** (`faster-whisper-installer.ts`): an embeddable CPython
  3.12.10, the 24 wheels faster-whisper needs, and a Systran CTranslate2 model (`base` or
  `small`), all pinned to exact URL + SHA-256 in `faster-whisper-manifest.ts` and verified before
  anything is written. **pip is never run**: wheels are zip files and are extracted with the
  existing minimal reader into a staging folder (every entry name is checked to stay inside
  site-packages), then swapped into place; `engine.json` is written last, so a crash never leaves a
  half engine that looks installed. The embeddable Python ignores `PYTHONPATH`, so the installer
  writes `python312._pth`. The sidecar script is re-copied from the app on every `status()`.
- **Config/UI.** `localAsrEngine` ("whisper.cpp" | "faster-whisper") in the config store, an engine
  selector in Settings (EN/FR), the download size shown before installing, engine change restarts
  services like the model change already does.

**Measured** (real install, CPU, no GPU; Windows SAPI speech, `base` model): sidecar ready in
~9 s; "Lisons Jean chapitre trois, verset seize." → "Lisons Jean chapitre 3 verset 16." in ~1.7 s
with the biblical prompt and `language=fr`; without the prompt it produced "Jean-chapitre III vers
ses seises", the same prompt-dependence section 73/99 describe. Auto language detection misfired on
English speech; the app always passes the language.

**Limits.** Windows x64 only (same as 99). CPU only: CUDA needs cuBLAS/cuDNN DLLs that are not
downloaded (deferred). Synthetic speech, not a real service recording: accuracy against whisper.cpp
on real preaching is **not** measured. The embeddable Python needs the Microsoft VC++ runtime on the
machine. Models are downloaded fully into memory before hashing (as in 99), which is why only
`base`/`small` are offered.

**Rejected.** Bundling Python in the installer (hundreds of MB for churches that never enable it);
running open-whisper's full FastAPI/WebSocket backend (SQLite, ChromaDB, LLM features out of scope, a
second WebSocket protocol next to ours); asking the user to install Python.

## 114. References Split Across Speech: Long-Window Assembly, "un Corinthiens", Rolling Quotation Window

**Why (measured, not guessed).** A real service log (2026-10-05, French, Deepgram streaming) showed
only two verses reaching the screen in ~3 minutes although a reference was spoken in the same
sentence over a dozen times. Replaying the log's phrases through the real detectors found:
- **"Un corinthiens 5 le verset 2"** was detected as the non-existent book "corinthiens" and rejected
  by the known-valid index. A French preacher says "un" for 1; section 102 had left "un" alone because
  of "un Jean". That is only a problem for books that also exist unnumbered.
- **A reference split across finals more than 4 s apart** ("Corentin 5" ... 8 s ... "2."): the
  assembler window was 4 s, shorter than a preacher's pause plus ASR latency. The same applied to the
  user's own example ("Genesis 5" then "verse 2").
- **Mishearings of Corinthiens** ("Corentin", "Corretien", "Corretine").
- **A verse read aloud across a cut** was invisible to the quotation matcher, which only ever saw
  one final at a time.

**What.**
- `TranscriptAssembler` gets a second, longer window (25 s, up to 8 fragments) that is only used for
  an OPEN reference: an older fragment that ends on a book name, with or without a chapter and no
  verse ("Genesis 5", "dans le livre de Romains"), plus a new fragment that opens with the missing part
  ("au verset 7", "chapitre 8 verset 28", or a bare "2." alone, only within 12 s of a book+chapter). Only
  those two fragments are joined, never the chatter in between. It runs before the old loose 4 s rule,
  which otherwise returned "chatter + verse 7" (no book) and hid the real book. Without a book test
  (`isBookWord`) the long window stays off, so existing behaviour is unchanged.
- `normalizeSpokenReferences`: "un/une/one" before a book that only exists in numbered volumes
  (Samuel, Rois, Chroniques, Corinthiens, Thessaloniciens, Timothée) reads as volume 1. Jean and Pierre
  are still excluded.
- Numbered-only aliases for the live mishearings; a bare "Corentin 5" stays unresolved, never guessed.
- `RollingTranscriptWindow`: the last 30 s / 80 words of finals as one run, fed to `QuoteMatcher`
  so a verse read across a breath is recognised. Still a pending suggestion, never an automatic display.
- The `transcript.received` log line now records `state` (partial or final).

**Boundary check.** No new WS action, contract or provider. Every assembled text still goes through the
same detector, `KnownValidVerseIndex` and Bible source; nothing is shown on a guess. A bare book
("Corinthiens 5 verset 2") is still ambiguous between the two epistles and shows nothing.

**Not solved.** A book the ASR drops entirely ("un chapitre 3, le verset 2"), a wrong number heard by
the ASR ("Éphésiens 8" for 5), and a bare "Corinthiens" with no volume. Those need either a better
transcript or an operator choice; the next candidate is offering both epistles as pending suggestions.

## 115. Volume Inference: "Corinthiens 5 verset 2" Means the Epistle on Screen

**Why.** Preachers drop the volume ("Corinthiens", "Samuel", "Rois") and section 114's log showed it
constantly. The detector must not guess between 1 and 2, so a bare numbered book showed nothing at all,
and the relative "verset 2" could even show verse 2 of whatever chapter was on screen.

**What.** `volume-inference.ts` supplies what a human listener uses: context.
- Hints: the volume of the book currently on screen, else the volume planned in the loaded rundown, and only
  when that names exactly one volume of that family (a rundown with 1 and 2 Corinthians gives no hint).
  Books that exist only in numbered volumes take part; Jean and Pierre do not (a bare "Jean" is the Gospel).
- `applyVolumeHints` rewrites only a BARE book ("Corinthiens 5 verset 2" to "1 Corinthiens 5 verset 2"),
  never one the preacher qualified (`deux`, `deuxième épître aux`, `2`), and never a family with no hint.
- AppCore runs it only when the normal pipeline found nothing, then sends the rewritten text through the
  SAME detector, `KnownValidVerseIndex` and Bible source. The result is delivered as `verse:pending` with
  `origin: "inferred"` in **every** mode, because the volume is a guess: the dashboard says so and the
  operator confirms. It never auto-shows.
- A hinted bare volume counts as an explicit reference for the navigation path, so the relative "verset 2"
  no longer races it and shows the wrong verse.

**Boundary check.** No new WS action or contract change. Nothing is displayed on inference alone.

**No context at all.** Every volume is tried. A volume that lacks that chapter/verse drops out on its own
("Corinthiens 15 verset 3" exists only in 1 Corinthians), which often leaves exactly one. When both fit, the
pending suggestion carries the other as `alternatives` and the dashboard shows one "Show X instead" button per
alternative; choosing it is an ordinary `verse:override`, so it takes the validated manual path. No new WS action.

## 116. Local Transcription Pipeline: Context Prompt, Cuts at Pauses, Speed Metrics

Applies to both offline engines (whisper.cpp and faster-whisper) because both sit behind `LocalWhisperProvider`.

**Context prompt.** Whisper treats its prompt as the text spoken just before the audio. The prompt used to be a fixed
sentence. `buildPrompt()` now carries (1) the biblical base prompt, (2) the books of the loaded rundown plus the book on
screen (the same `setPlannedBooks` / `setCurrentVerseRef` signals Deepgram already receives, forwarded by
`FailoverAsrProvider`), and (3) the tail of the previous sentence, the continuity trick open-whisper uses. Bounded to
700 characters, trimmed from the front because Whisper weights the newest words. It is context only: output still goes
through the corrector, detector, index and Bible source.

**Cuts at pauses.** The hard cap (8 s) used to cut at an arbitrary sample, splitting a word or a reference ("Genesis 5 |
verse 2"). `findQuietCut` looks for the quietest 80 ms in the last 1.5 s; if it is clearly below the surrounding speech
the batch is cut there and the remainder starts the next batch. Continuous speech with no dip is sent whole, exactly as
before. Section 114's assembler then has fewer artificial cuts to repair.

**Speed is measured.** Every batch logs audio length, time taken and real-time factor (`local-whisper.batch`, debug); one
slower than 1.2x its own audio logs `local-whisper.slow` (warn), so "the backup cannot keep up on this machine" is a
grep, not a guess. Backlog dropping (oldest first) is unchanged.

**Limits.** Prompt conditioning can make Whisper echo a prompt word into silence; the existing hallucination and
silence checks still apply, but no accuracy gain is claimed until measured on real preaching. The quiet-cut threshold
(below half the median) was chosen on synthetic speech.

## 117. Local Transcription Hardening (ideas from OpenWhispr, MIT)

Applies to both offline engines behind `LocalWhisperProvider`. Ideas were studied in OpenWhispr and reimplemented;
no code was copied. No WS action, provider interface (`AsrProvider`) or detection path changes.

**Decoder thresholds.** Every whisper.cpp `/inference` request now carries `entropy_thold=2.8` and
`logprob_thold=-1.25` (OpenWhispr's tuned values; whisper.cpp v1.8.0's server parses both form fields). The
faster-whisper sidecar ignores those fields and passes its equivalents to `WhisperModel.transcribe`
(`log_prob_threshold=-1.25`, `compression_ratio_threshold=2.4`, `no_speech_threshold=0.6`, names checked against
faster-whisper 1.2.1, the pinned version).

**Prompt-echo guard** (`prompt-echo.ts`). Prompt conditioning (section 116) can make Whisper read the prompt back
into silence. A transcript sharing one contiguous run of at least 8 words with the prompt, that run being at least 80%
of the transcript (accents, case, punctuation ignored), is dropped and the same audio is sent once more with no prompt. The retry's result is
used as-is: with no prompt there is nothing to echo, so a sentence the preacher really said is never lost to a
coincidental match. Both events are logged (`local-whisper.prompt-echo`, `local-whisper.prompt-echo-retry`) with the
session `correlationId`; the transcript text is not logged. At most one retry per batch. The 8-word floor is
measured, not guessed: with a 6-word floor the real faster-whisper engine flagged a genuine "Lisons Jean chapitre 3
verset 16" (5 words shared with the reference-shaped prompt), and the prompt-less retry transcribed it worse.

**Request timeout scales with audio.** The fixed 30 s timeout is replaced by `computeLocalTranscriptionTimeoutMs`:
30 s floor (the old budget), 5 s per second of audio (half OpenWhispr's 10x real-time budget, because the live
backlog drops stale batches anyway), 120 s ceiling, and the ceiling for an invalid duration — never infinite. An
expired request is aborted (`AbortController`), logged as `local-whisper.timeout`, and reported as
"Local transcription timed out after N ms", which `FailoverAsrProvider` sees like any other provider error.

**Wake from sleep.** A machine that sleeps mid-service can leave the engine process alive but hung, so its exit
handler never fires. `WhisperServerProcess.onSystemResume()` re-checks `/health` with a 3 s bound and, if it does not
answer, kills the process (detached first, so its exit does not schedule a second restart) and starts a new one.
`watchSystemResume(source, target)` debounces resume events (2 s settle) and calls the engine that is current at
fire time; the desktop main process passes Electron's `powerMonitor` as the `source`, so `apps/server` still imports
nothing from Electron. Each startup `/health` poll is now bounded by the same 3 s, so a wedged socket cannot outlive
the readiness deadline.

**Model download (whisper.cpp engine, `LocalAsrInstaller`).** The model (142-466 MB) now streams to a stable
`<model>.partial` instead of memory. A later attempt resumes it with `Range: bytes=N-`; a server that ignores the
range (200) rewrites the file from zero, and a 206 starting anywhere else is refused. Before downloading, free space
on the models volume must cover 1.2x the model size minus what is already on disk (OpenWhispr's margin); if the
platform cannot report free space the check is skipped and an out-of-space write still fails the install. The
received size must equal the size the server declared (a cut connection stays an error and keeps its partial for
resume) and may never exceed 1.5x the expected size. Integrity is unchanged in strength: the SHA-1 is computed over
the complete file before the rename, and a mismatch deletes the partial so corrupt bytes are never resumed. The
engine zip and the faster-whisper installer keep the previous whole-file download.

**Segment-quality filter** (`segment-quality.ts`). Provider contract change, local engines only: `/inference` is now
called with `response_format=verbose_json` instead of `json`; `text` is still read exactly as before. whisper.cpp
v1.8.0's server returns per-segment `avg_logprob` and `no_speech_prob` in that format (and no `compression_ratio`,
marked not implemented in its source); the sidecar now returns `segments` with `text`, `start`, `end`,
`avg_logprob`, `no_speech_prob` and `compression_ratio` for the segments it kept (its own stricter filter from
section 113 is unchanged; with plain `json` it still returns only `text`). A segment is dropped when
`no_speech_prob >= 0.8` AND `avg_logprob <= -1.0`, or when `compression_ratio > 3.0` — deliberately past Whisper's
own 0.6 / -1.0 / 2.4, because a dropped real reference costs more than noise the detector will reject anyway. Each
drop logs `local-whisper.segment-dropped` (reason and scores, not the text) with the `correlationId`. When nothing is
dropped the engine's `text` is used unchanged; when something is, the text is rebuilt from the kept segments. A
response without a readable `segments` array, or a segment missing a score, disables that rule: a clean no-op, never
an error.

## 119. Cloud ASR Durability and Bilingual Streaming

**Auto-return to the streaming primary.** With Deepgram primary (`trigger: "primary-error"`), `FailoverAsrProvider` now retries the primary on its own after a failover (`autoReturn` option, wired in `apps/desktop/main/index.ts`). Attempts happen only inside `onUtteranceEnd`, after the utterance end was forwarded to (and flushed by) the live secondary, so no speech is cut; there are no timers, and `stop()` cancels by settling any in-flight attempt and refusing new ones. The attempt is the existing `returnToPrimary()` with its rollback: a failure leaves the secondary running, is not an operator error, is reported through `onAttempt` (logged as `asr.auto-return.ok|failed`), and doubles the wait (30 s, 60 s, 120 s, 240 s, cap 300 s). A primary that dies again within one cap-window of a return keeps doubling instead of flapping; after a longer stable period the wait resets to 30 s. While a return is mid-flight `sendAudio` waits rather than writing into the stopped secondary. `onAutoReturned` lets AppCore clear the "failover" status (the manual `asr:return-primary` path already did).
The `"sustained-rate-limit"` trigger (Groq primary) is deliberately **not** auto-returned: section 86 states the operator must return explicitly with no automatic oscillation, and a 429 storm is exactly when bouncing back would worsen it.

**Groq 429.** `Retry-After` (seconds; the HTTP-date form and junk are ignored) now takes precedence over the body hint and pauses sending for that long (capped at 60 s); audio keeps buffering under the existing `MAX_THROTTLED_BUFFER_MS` bound. Previously the hint was only attached to the error and the next flush re-sent immediately.

**Bilingual streaming (verified against developers.deepgram.com).** Nova-3 `language=multi` code-switches English, Spanish, French, German, Hindi, Russian, Portuguese, Japanese, Italian and Dutch (Nova-2 only Spanish + English); Deepgram recommends `endpointing=100` for it, and `keyterm` works with multilingual streaming (500-token cap, already respected). `deepgramLanguageFor("bilingual")` is therefore `"multi"`; `DeepgramProvider` upgrades Nova-2 to Nova-3 for a multi connection and uses `endpointing=100` unless an explicit value was given; planned books are boosted under both their French and English names. Single-language modes are unchanged. Not measured on real audio: French quality under `multi` versus `fr` should be compared on a recording of the target church.

**Groq limits (verified against console.groq.com).** whisper-large-v3(-turbo): 20 RPM, 2,000 RPD, 7,200 audio-seconds/hour, 28,800/day; a request is billed at least 10 s. If the hourly limit counts billed seconds, the 18 requests/min bucket with short utterance-aligned requests could reach 10,800 s/hour while Groq is the active provider. The docs do not say whether billed or actual seconds are counted, so no audio-seconds counter was added: the limit only matters while Groq carries the audio (batch-first or after a Deepgram failover), where a 429 already degrades to buffering plus `Retry-After`. Open item if Groq becomes a long-running primary.


## 118. Local Engine: Bilingual Language Lock and Cost-Neutral Speedups

(Numbered 118 because 116 and 117 are taken. Applies to both offline engines behind `LocalWhisperProvider`; the chain
stays Deepgram -> Groq -> local, no `AsrProvider`, WS or detection change.)

**Bilingual prompt.** In auto/bilingual mode (`language` undefined or `"auto"`) `buildPrompt()` used the French base
prompt, biasing Whisper away from English. It now carries the French and English base prompts and each planned book
under both display names ("Jean, John"), inside the same 700-character, trim-from-the-front rule. Once a language is
locked (below) the prompt is that language's own. Explicit `fr`/`en` modes are unchanged.

**Language lock** (`language-lock.ts`). Section 113 recorded that auto-detection misfired on English. In bilingual mode
the clip is sent with `language=auto` only when a detection is due; the choice is then restricted to French/English by
the engine's own probabilities (never a third language) and kept: later clips are sent with the explicit language.
Detection repeats after `LANGUAGE_REDETECT_EVERY_CLIPS` (2) clips, when the last decoded clip's mean `avg_logprob` is
below -0.8, when the pick's share of fr+en was below 0.7 or unknown, never on a clip under 2 s (it reuses the lock), and
always on the first clip. If the engine decoded the detection clip in another language than the pick, that clip is
decoded once more explicitly (logged `local-whisper.language-locked` on a change). Unlike a sidecar-only design, the
lock lives in the provider so one implementation serves both engines; the only engine-side parts are
(a) faster-whisper sidecar: when `language` is auto it calls `WhisperModel.detect_language(audio=...)` (signature
`-> (language, probability, [(code, probability), ...])`, read from the pinned faster-whisper 1.2.1 wheel), keeps fr/en,
and returns `language` and `language_probabilities`; any failure falls back to the previous behaviour. (b)
whisper.cpp v1.8.0 has no restricted-language option (checked in `examples/server/server.cpp`); its `verbose_json` reply
carries `language` (full name) and `language_probabilities`, which the provider uses.

**Cost-neutral speedups.** (1) whisper.cpp v1.8.0 runs an extra `whisper_lang_auto_detect` (one more encoder pass) for
every `verbose_json` reply unless the request says `no_language_probabilities=true`; section 117 switched to
`verbose_json`, so this pass was being paid on every clip. Now only detection clips omit the field (reasoned from
source, not measured). Auto-detect clips are also rarer than before (one in five, not all). (2) The engine child runs at
`PRIORITY_BELOW_NORMAL` via `os.setPriority` (maps to BELOW_NORMAL_PRIORITY_CLASS on Windows) so it can never starve OBS
or NDI; best effort, a refusal is logged (`local-whisper.priority-failed`). Flash attention is already the v1.8.0
server default.

**Not changed, on purpose.** Thread count (`cpus-1`, 2..8): physical-core count is not available from Node and no engine
was installed to measure; `beam_size=1`, VAD parameters and the temperature fallback (a quality guard section 117's
thresholds feed) are kept; no extra "empty clip" skip, because the silence gate owns that (AGENTS.md 11). Known: the
postprocess term table rewrites "Jesus" to "Jésus" in transcript text even for English; detection is unaffected.

**Limits.** Sticky locking trades CPU for responsiveness: a preacher alternating languages every sentence (consecutive
interpretation) can lose the first clip after each switch until the low-confidence rule fires. Real-time factor and
accuracy were **not measured** (no local engine installed on the development machine).

## 120. Interpreter Echo Guard (English preacher, French interpreter)

**Why.** With consecutive interpretation the same verse is detected twice, in two languages: the preacher says "John 3:16", the interpreter repeats "Jean 3:16" seconds later. The second detection re-showed the verse and restarted its auto-clear timer.

**What.** `InterpreterEchoGuard` (`server/core/interpreter-echo-guard.ts`, pure, clock-injectable) is consulted in `AppCore.deliverDetectedVerses()` for **live detection only**; manual overrides, voice navigation and rundown scenes never pass through it. The first (fast) detection always wins. A repeat of the same book/chapter/verse is suppressed when (a) the transcript language (small stopword and book-name vote, `guessSpokenLanguage`) differs from the first one and arrives inside the echo window (initially 30 s, then twice the slowest of the last five observed interpreter delays, clamped to 15–45 s; a gap above 30 s is a deliberate return and is never learned), or (b) it arrives within 8 s in the same language (overlapping chunks). The language vote counts book names double, ignores words shared by both languages ("a", "on", "in") and needs a lead of at least two votes; anything weaker is "unknown", which never counts as an echo: ambiguity can only show a verse, never hide one. The guard forgets everything when the operator takes control (manual show, manual clear, navigation, rundown), so an intentional return to a verse is never hidden. A suppressed echo is logged (`verse.echo-suppressed`) and does not refresh the original record. Review-mode pending verses are covered by the same check.

**Limits.** A preacher who deliberately returns to the same verse within the window after clearing it will not see it re-detected (use the manual override). The language vote is heuristic and has no audio-level speaker separation.

**Corroboration (review mode).** When the interpreter independently says the reference that is waiting for approval, the server re-sends `verse:pending` with `corroboratedBy: "interpreter"` and the dashboard says two voices agree. It never confirms by itself: approving stays the operator's decision, and the field is not part of the later `verse:show`.

**Language badges.** `transcript:partial|final` payloads carry a display-only `language` (`en`/`fr`/`unknown`, same vote as the guard); the "Heard" strip shows an EN/FR badge so the operator sees whose voice was transcribed. Nothing downstream reads it.

**Ideas not built (need their own scope decision).** Two-microphone or stereo lanes (preacher vs interpreter) for true speaker separation; an LLM-assisted near-miss interpreter that only ever proposes a pending suggestion through the existing guard.

## 121. Optional AI Helpers (Anthropic Claude): Reference Repair, Bilingual Notes, Translation

**Scope.** Approved by the owner in chat as the first, deliberately narrow slice of the "AI copilot" (section 59 / ROADMAP item 8). Everything is **optional and inert without an Anthropic API key** (setup screen, stored encrypted like the other keys). The model is only ever a helper behind the small `TextCompleter` interface (`server/ai/claude-client.ts`, a thin fetch adapter to the Messages API, default `claude-haiku-4-5`, 6–20 s timeouts, `CallBudget` per-minute caps, errors scrubbed by `scrubSecrets`). It is never a live agent, never receives audio, and never gets a new Bible lookup path.

- **Reference repair.** For a sentence the deterministic detector flagged as a near-miss (section 91), `ReferenceRepairer` asks the model which single reference the speaker announced. The answer is only a **candidate**: it goes back through `RegexDetector`, `KnownValidVerseIndex` and `VerseSource` like any spoken reference (section 15: an LLM-proposed reference is never trusted) and always lands as a **pending suggestion** (`origin: "ai"`), never on screen by itself, with the same cooldown as quotation suggestions. 6 calls/min.
- **Bilingual notes.** `ClaudeSermonNotes` implements the existing `summarize()` surface of the section 65.7 notes channel and replaces the Groq generator when a key is set: French first, English after, cited verses listed. Still a read-only observer of final transcripts.
- **Translation.** Each sufficiently long final transcript whose language is known (section 120 vote) is translated FR<->EN and broadcast as the display-only `translation:final` event (`{id, from, to, text}`, server-only sender). The operator's "Heard" strip shows it under the heard text; nothing downstream reads it and it never reaches the congregation overlay. 20 calls/min.

**Privacy/cost.** With a key set, transcript text (not audio) is sent to Anthropic; the setup screen says so. Calls are capped per minute and fail soft: a timeout or 429 simply means no suggestion/translation for that sentence.

**Not done / open.** Only the operator dashboard displays translations (stage/live pages do not yet). Not exercised against the live API in this session (tests use a fake completer): validate the prompts on a recorded service. A congregation-facing subtitle overlay stays out of scope.

## 122. Quote-Matcher Index Built in Time Slices

**Measured first (AGENTS.md section 34).** Of the startup/per-request paths, only the quotation index build was a real event-loop stall: `new QuoteMatcher(LSG)` indexes 31,170 verses in 0.7–1.1 s of synchronous work (tokenizing ~250 ms, run hashing and `Map` inserts the rest). It already ran off the startup path (section 98), but it still froze the Electron main process (audio, WS, dashboard) for that long once at launch and the same when a rebuild was needed. Everything else measured was already cheap: the regex detector takes ~54 us per line, `match()` ~0.01 ms, the bundled Bible parses in ~48 ms asynchronously, and no synchronous filesystem calls exist outside tests.

**What.** `QuoteMatcher.buildAsync()` fills the same index in ~15 ms slices, yielding with `setImmediate`. The constructor is unchanged for callers and tests. `lazyQuoteMatcher()` in `desktop/main/index.ts` uses it, and keeps its pending flag until the build finishes so two builds never overlap. Until ready, `match()` returns nothing, as before.

**Result.** Longest event-loop stall during the build: ~700–1000 ms down to ~36 ms; total build time about the same (~0.8 s). A test asserts the async index equals the synchronous one and that timers keep firing during the build. Detection output and invariants (partials never trigger detection, quote matches stay pending suggestions) are untouched.

## 123. AI Transcript Cleanup (Phase 2, owner-approved scope change)

**Scope change (AGENTS.md section 4, ROADMAP item 17).** Approved by the owner in chat together with sections 124-126 (four additional AI features on top of section 121). Shared rules for all four: optional and **inert without an Anthropic key**; one `TextCompleter` (`server/ai/claude-client.ts`) and one `CallBudget`, no second client; transcript **text only** (no audio); errors scrubbed with `scrubSecrets` (the client already does it, and the AppCore log lines go through the logger); every queue, cache and in-flight set bounded; the model is never trusted directly (section 15); partial transcripts never reach any of them (`passesTranscriptGate`); each feature has its own live toggle, **default OFF**, persisted in `ConfigStore` (`aiTranscriptCleanup`, `aiSemanticDetection`, `aiSermonCopilot`, absent in older files = false) and switched through the one `set-ai-feature` IPC handler / `AppCoreHandle.setAiFeature()`. Tests use fake completers only; the prompts have not been validated against the live API.

**Why.** Cloud ASR still garbles the words that matter most for detection: book names ("Corentin"), spelled-out numbers, accents ("Esaïe"/"Isaie"), and French/English mixing. The deterministic corrector (section 87) and near-miss repair (section 121) cover known shapes; a model can fix open-ended ones.

**What.** `TranscriptCleaner` (`server/ai/transcript-cleaner.ts`) asks the model to correct recognition errors in one final sentence (book names, numbers, accents, FR/EN) without adding, removing or translating anything. Only a final transcript that already looks reference-related (a chapter/verse keyword, a catalog book name, or a digit) is sent; that keeps the cost and the traffic proportional to what matters. The answer is sanity-checked (single line, 0.5x-1.6x of the original word count, not identical) before it is used.

**Latency (section 70, 5 s budget).** The raw-text detection path is **not touched and not delayed**: it runs first, exactly as before. The cleanup runs beside it with its own hard timeout (3 s, enforced both by the client's abort and by a `Promise.race` in the cleaner, so a hanging completer cannot leak), at most 2 in flight, and `CallBudget` 20 calls/min. On timeout, error, budget exhaustion or an unusable answer the system simply keeps the raw result (logged `ai.cleanup-*`). The design choice versus "clean, then detect": serial cleanup would put 0.5-1 s of model latency in front of **every** detection; the parallel form costs nothing on the existing path.

**Validation (section 13/14 intact).** The corrected text is only a **candidate**: it is run through the same `RegexDetector`, `KnownValidVerseIndex` and `VerseSource` (via `resolveVerse`: cache, circuit breaker, response validation). A reference already found in the raw text is skipped. A reference found **only** because of the correction is never auto-shown, even in auto mode: it becomes a pending suggestion (`verse:pending`, `origin: "ai"`, `suggestedBy: "cleanup"`), with the same 60 s per-verse cooldown as quotation suggestions, and it does not replace a detected verse that is already waiting for approval in review mode (20 s protection). The original transcript is what is broadcast, logged and exported; the cleaned text is never broadcast, never used for navigation commands, media cues, glossary or notes.

**Tests.** `transcript-cleaner.test.ts` (prompt, output checks, timeout fallback, budget), AppCore integration (a garbled book name becomes a pending `ai` suggestion that is validated and never shown; a non-existent reference is rejected; a model timeout falls back to raw with the raw path unaffected; flag off / no key means zero calls; partials never call), `config-store.test.ts` (round trip, absent = off, corruption), `ai-features` names/defaults. The `set-ai-feature` IPC glue in `desktop/main/index.ts` and the dashboard card are thin and were not exercised in a running Electron app.

**Not done / open.** Prompt quality and real latency on a recorded service are not measured. The cleaned text is not shown to the operator (could be a debugging view later).

## 124. AI Semantic Verse Suggestions (Phase 2, owner-approved scope change)

**Scope change (ROADMAP item 18).** This moves the formerly Deferred "Semantic / paraphrase-aware verse detection" (section 3, ROADMAP) into Phase 2 as an **optional, key-gated, suggestion-only** proposer. It is not vector search, not a new Bible database and not a replacement for `RegexDetector`: the deterministic path is unchanged and always runs first. The shared rules of section 123 apply (default OFF, no key = inert, text only, bounded, fakes in tests).

**Seam.** `VerseDetector.detect()` is synchronous and AGENTS.md section 12 forbids API calls in a detector, so the proposer cannot be a `VerseDetector`. It is the asynchronous "reference interpreter" the ROADMAP always described, a sibling of `ReferenceRepairer`: `SemanticVerseProposer` (`server/ai/semantic-verse-proposer.ts`) returns at most one CANDIDATE reference, and `AppCore` runs it through the exact path every other proposal takes.

**What.** For a paraphrased or loosely quoted passage ("God so loved the world that he gave his only son") where nothing was cited, the model is asked, over a rolling window of the last ~45 s / 120 words of final transcript, which single verse is being quoted or paraphrased. It must answer `{"book","chapter","verse","confidence"}` with `high | medium | low`, or `{"none":true}`. Only `high` is used.

**Where it is allowed to run (all must hold).** The feature is on, a key is present, the transcript is final (`passesTranscriptGate`), the sentence has at least 6 words, it carried **no validated explicit reference** (the regex path owns those), the verbatim `QuoteMatcher` found nothing in the same window (that deterministic suggestion wins), at least 10 s since the previous semantic call, nothing else in flight, and `CallBudget` of 4 calls/min allows it.

**Validation (never trusted).** The proposal is rendered as "Book chapter:verse", re-read by `RegexDetector`, checked by `KnownValidVerseIndex.exists()`, then fetched through `resolveVerse` (cache, circuit breaker, response validation) from the `VerseSource`. A proposal failing any step is dropped and logged (`ai.semantic-rejected`).

**Output is ALWAYS a pending suggestion.** `verse:pending` with `origin: "ai"`, `suggestedBy: "semantic"`; it is never `verse:show`, in auto mode as well as review mode. The dashboard labels it as a meaning-based guess. It shares the 60 s per-verse cooldown map with quotation, repair and cleanup suggestions (a verse is not suggested twice by two helpers, and one already on screen is skipped), and, like section 123, it never replaces a detected verse that is waiting for approval.

**Tests.** `semantic-verse-proposer.test.ts` (prompt, strict JSON parsing, confidence gate, bounds); AppCore: a paraphrase becomes a pending `semantic` suggestion and is not shown; a non-existent proposal is rejected; a sentence with an explicit reference does not call the model; a verbatim quotation (quote matcher) does not call the model; off by default / no key; partials never call; interval and budget limits; cooldown.

**Not done / open.** Accuracy on real sermons and the 10 s / 4-per-minute limits are untuned (no live API in this session). A model that is confidently wrong yields a wrong *suggestion*, which the operator must still approve.

## 125. Live Sermon Copilot: Operator-Only Suggestions (Phase 2, owner-approved scope change)

**Scope change (ROADMAP item 19; builds on the deliberately narrow section 121 and the one-shot section 93).** Optional, default OFF, key-gated, with the shared rules of section 123. It is **not** a chat agent, takes no free-form operator prompt, performs no actions, and has no Bible lookup path of its own.

**What.** About every 45 s (`copilotIntervalMs`), if at least 200 characters of new final transcript arrived, `SermonCopilot` (`server/ai/sermon-copilot.ts`) is given (1) the last ~2 min / 450 words of **validated final transcript** (finals that passed the transcript gate and the hallucination guard; the original ASR text, not the cleaned text of section 123) and (2) the references already shown this session (`SessionRecorder`, which only ever holds verified verses). It answers one JSON object: up to 3 `relatedVerses` (book/chapter/verse) and a `keyPoint` (`caption`, at most 140 characters, and up to 4 `slide` lines of at most 70 characters), in the language of the sermon. One call per cycle, 3 calls/min budget, one in flight, never overlapping.

**Validation.** Related verses are CANDIDATES: each is read back through `RegexDetector`, checked by `KnownValidVerseIndex`, skipped when already shown this session, and fetched with `resolveVerse` from the `VerseSource` (cache, circuit breaker, response validation). The caption and slide lines are plain AI text: length-bounded, control characters stripped, rendered with `textContent` only, labelled as AI-generated. Nothing is parsed out of them.

**Operator-only.** The result is the server-only event `copilot:suggestions` (`{ id, relatedVerses: Verse[], keyPoint | null }`, registered with no allowed sender). It is sent with the new `ChurchOverlayWsServer.broadcastToOperators()`, so viewer-role clients (overlay, stage, live pages) never receive it, and the overlay has no code to display it. The dashboard card (in the tools drawer next to the sermon notes, EN/FR) lists the verses with a **Show** button, which sends the ordinary `verse:override` (validated and looked up again like any typed reference, section 50), and the key point with a **Copy** button. A suggestion is never put on screen without an operator action.

**Tests.** `sermon-copilot.test.ts` (prompt, strict parsing, bounds, hostile fields); AppCore (suggestions reach the operator socket but not the viewer socket; related verses are validated and fetched, a fake/unknown one is dropped, an already-shown one is skipped; no `verse:show`/`verse:pending` is ever produced; off by default / no key / no new text / budget / overlap); `action-registry.test.ts` (new event: payload validation, no inbound sender); `server.test.ts` (`broadcastToOperators`).

**Not done / open.** Prompt quality and suggestion usefulness are unmeasured (no live API). The dashboard keeps only the latest suggestion set; there is no history and no re-sync on reconnect.

## 126. Post-Service Extras: Quote Cards, French + English Recap, Notes Export (Phase 2, owner-approved scope change)

**Scope change (ROADMAP item 20; extends section 93).** The one-shot, operator-triggered service summary gets three additions behind one new button in the Sermon Notes card. Same rules as section 93 and section 123: no live agent, nothing during the service, no new Bible lookup, nothing displayed on the overlay, no running toggle (an explicit button press is the opt-in, like the summary). Unlike the section 93 summary, which keeps using the Groq key, the extras need the **Anthropic key** (shared `ClaudeClient` / `TextCompleter`, `CallBudget` of 3/min and one request at a time in the main process); without it the button returns a clear error and nothing is sent.

**Inputs (only already-validated data).** `buildServiceExtrasInput()` (`server/ai/service-extras.ts`, pure) formats exactly two things: the verses actually shown this session (`SessionRecorder` entries, each already passed `KnownValidVerseIndex` and the verse source), numbered and bounded (last 60, 300 characters each), and the sermon-notes text the operator's dashboard already accumulated (last 6000 characters). No raw transcript, no audio.

**Outputs, each checked in code.**
- **French + English recap.** One call returns `recapFr` and `recapEn` (2-4 sentences each, at most 1200 characters, control characters stripped). Both are required; an answer missing either is an error shown to the operator, never papered over.
- **Quote cards.** The model only *selects*: it returns the numbers of up to 3 listed verses (indexes are range-checked and de-duplicated, so a card can only be a verse that was really shown, with its verified text and reference) and up to 2 sentences copied word for word from the notes (kept only if they are an exact substring of the notes after whitespace/case normalization, at most 160 characters; a paraphrase or invention is dropped). Verse cards reuse the existing card renderer (section 65.8); note cards carry a "Sermon note (AI)" label instead of a reference, so an AI-written line is never presented as Scripture.
- **Notes export.** `buildServiceNotesMarkdown()` (pure) writes `service-notes.md` (recap in both languages, the verses shown with times and verified text, the notes, the list of cards, an AI-generated disclaimer) plus `quote-card-ai-N.png` for each selected card into a folder the operator picks, through the same main-process dialog pattern as `export-session`. Nothing is written without the folder choice.

**Flow.** `generate-service-extras` (IPC, main process only) builds the input from `getSessionEntries()` plus the notes text the renderer sends, calls the generator, keeps the validated result in memory for the export, and returns `{ extras }` or `{ error }`; `export-service-extras` writes the files. Errors are returned, scrubbed with `scrubSecrets` (AGENTS.md section 46).

**Tests.** `service-extras.test.ts`: input building and bounds; strict parsing (missing recap, out-of-range / duplicate / non-integer card indexes, invented or paraphrased note quotes, hostile text); generator with a fake completer; Markdown output for both languages, with and without cards. The Electron dialog / PNG glue in `desktop/main/index.ts` is thin and not unit-tested (it needs a running Electron).

**Not done / open.** Prompt quality, real card legibility with long notes lines, and the dialog glue were not exercised against the live API or a running Electron app in this session.

## 127. AppCore Seam: SuggestionArbiter and AiSuggestionCoordinator (refactor, no behaviour change)

**Why.** `app-core.ts` had grown past 2,500 lines and kept absorbing each AI feature (AGENTS.md section 26, no god objects). The AI suggestion logic and the small state it shares with the deterministic suggestion paths were the fastest-growing part, so they were extracted first, behind the existing tests (AGENTS.md sections 30 and 57).

**`core/suggestion-arbiter.ts` (`SuggestionArbiter`).** Pure and clock-injectable, same style as `InterpreterEchoGuard`. It owns the per-verse cooldown map (60 s, pruned above 200 entries) and the "a DETECTED verse is waiting for approval" hold (20 s). Quotation matching, near-miss repair, transcript cleanup and semantic suggestions all ask it `canOffer()` before a lookup and call `markOffered()` only once the suggestion is really about to be offered, so a failed lookup never hides a verse. The hold is released when any verse is shown or when a non-detected suggestion takes the pending slot.

**`core/ai-suggestion-coordinator.ts` (`AiSuggestionCoordinator`).** Owns the three live-toggled helpers of sections 123-125 (cleanup, semantic, copilot): their flags, budgets, rolling windows, in-flight guards and the copilot timer. It never imports the detector, the index, the verse source or the WebSocket server: AppCore passes ports (`detectValidated`, `validateProposal`, `resolve`, `offerPending`, `sendToOperators`, ...), so the hallucination guard (detector, known-valid index, verse source, pending only) is unchanged and still enforced by what the ports do. AppCore keeps its call sites (`cleanupTranscript`, `onFinalAnalyzed`, `setFeature`, `stop`).

**Unchanged on purpose.** Event names and log levels (`component: "app-core"`), the order of the guards, the re-checks after every `await`, and the WebSocket protocol. Not touched here: the implicit pending-slot state machine, whether repair and quotation should also respect the review-mode hold, and the operator-only audience of `translation:final` and AI `verse:pending` (all are behaviour changes, to be decided separately).

**Tests.** `suggestion-arbiter.test.ts` (fake clock: cooldown, hold, pruning), `ai-suggestion-coordinator.test.ts` (stop mid-call and mid-lookup, failed lookup, hold, partials and defaults, copilot operator-only), plus the unchanged AI blocks of `app-core.test.ts`.

## 128. Choosing the AI Service: Anthropic or the Free Groq Text Models (Phase 2)

**Why.** Sections 121-126 made every optional helper depend on an Anthropic key, so a church without one had no AI at all. Groq already holds the transcription key and exposes small text models on a free plan; a second adapter behind the same interface gives a free option without a new account.

**Seam (unchanged).** Every helper depends only on `TextCompleter`. `GroqTextClient` (`server/ai/groq-text-client.ts`) implements it over Groq's OpenAI-compatible chat endpoint (default model `openai/gpt-oss-20b` — the earlier `llama-3.1-8b-instant` default answered 404 on developer keys and disabled every helper, live log 2026-10-12; temperature 0, bounded timeout and tokens, errors through `scrubSecrets`). `createTextCompleter()` (`server/ai/ai-provider.ts`) picks the implementation.

**Selection rule (AGENTS.md section 46, no silent fallback).** `aiProvider` (`"anthropic"` or `"groq"`) is an explicit operator choice stored in the config and changed from the AI card of the dashboard (`set-ai-provider`, which restarts the services like `set-asr-strategy`). Absent means Anthropic when an Anthropic key exists (exactly the old behaviour), otherwise no AI until one is chosen. A chosen provider without its key yields no completer: the helpers stay inert and the dashboard says why. It never switches to the other provider on its own, errors included.

**Safety is unchanged.** Parsers stay strict and every proposal still goes detector, known-valid index, verse source, then `verse:pending` (sections 123-125). A smaller model costs suggestions, not correctness. Call budgets are per helper, so a burst cannot exhaust a free plan's daily limits by itself.

**Privacy.** With the Groq option, final transcript text (never audio, never partials) is sent to Groq, which already receives the audio for transcription. SECURITY.md item 22 states this.

**Open.** The free plan's limits and the model name come from Groq's public documentation (sources disagree on the daily token figure) and were not exercised against the live API: tests use a fake `fetch`. Limits are shared at organisation level, so a heavy AI day could eat into the transcription quota: measure on a real service before relying on it.

**Tests.** `groq-text-client.test.ts` (request shape, Authorization header, scrubbing, malformed bodies, timeout), `ai-provider.test.ts` (selection rule, no silent fallback), `config-store.test.ts` (round trip, old file, corruption).

## 129. French/English Only Transcripts and a Silent Preview (fix, no scope change)

**Why.** Two field reports from a live service. (1) Playing a library video sounded doubled with an echo: the dashboard's Live preview iframe loads a second copy of the overlay page (section 69), and that copy played the cue's audio next to the real output (OBS / audience window). With the laptop both feeding and listening to the mixer, the doubling was amplified. (2) Quiet or noisy audio produced transcripts in Hindi/Urdu and other scripts the church does not speak.

**Silent preview.** `renderOverlayPreview` (`desktop/renderer/dashboard.js`) adds `muted=1` to the preview URL, and the design editor already sends `designPreview=1`. `overlay.js` mutes its `<video>` and `<audio>` elements for either flag. Only the real output makes sound. The overlay is still a read-only viewer and gains no control channel (AGENTS.md section 20). A second real output (OBS source plus an open browser tab) would still double: keep one.

**Language guard.** `hasForeignScript` (`server/asr/script-guard.ts`, pure) is true when text holds any letter outside the Latin script. French and English use none, so such a transcript is never real speech from this church. `AppCore`'s `asr.onTranscript` drops it first, for every engine (Groq, Deepgram, local Whisper, failover), partial or final, before correction, detection or display. Each drop is logged at debug as `asr.foreign-script-dropped` with a 40-character preview (AGENTS.md section 46: observable, not silent).

**Third Latin-script language.** Spanish/Portuguese share the Latin alphabet, so `isLikelyThirdLatinLanguage` (same file, pure) adds a conservative check: at least two distinct Spanish/Portuguese-only marker words, or one hard mark (`ñ ã õ ¿ ¡`) in a clip of three words or more. It applies to FINAL transcripts only, and `AppCore` keeps the text whenever `guessSpokenLanguage` says it is clearly French or English, so a French sermon quoting "Señor" is not dropped. Words French or English also use (`que`, `de`, `es`, `con`, `mais`) are excluded from the markers.

**Visibility.** Both drops log `asr.foreign-script-dropped` / `asr.third-language-dropped` at debug; the fifth drop in a row logs once at warn (`OFF_LANGUAGE_WARN_AFTER`), because a live mic whose every clip is dropped must not be silent. A kept transcript resets the run. Groq's older hand-written Unicode block list was replaced by the shared `hasForeignScript`, so there is one guard.

**Also bounded and observable.** `SessionRecorder` keeps at most `MAX_SESSION_ENTRIES` (5000) entries, oldest dropped first (section 36 of AGENTS.md). `AppCore.stop()` logs `asr.stop-failed` at warn instead of swallowing a provider stop error, and the overlay logs a console warning when a browser blocks media autoplay. The failover and hybrid providers still swallow some `stop()` errors (they have no logger); that is left for a separate change.

**Tests.** `script-guard.test.ts` (French/English accents and digits kept; Hindi, Urdu, Punjabi, Chinese and mixed text rejected; Spanish/Portuguese flagged, French/English including `que`/`mais`/`pour` never flagged), `session-recorder.test.ts` (bound). The mute flag is plain browser JS with no harness: verify by playing a video with the dashboard open and listening for a single copy.

## 130. Sermon-Prep Import: Queued Verses and Planned Books from Pasted Notes (Phase 2, owner request)

**Why.** Before a service the operator usually has the pastor's notes or outline. Typing each reference by hand during the sermon is slow, and the ASR does not know which books to expect. Building a full rundown (section 64) for this is too heavy, and loading one activates its first scene on air.

**What.** `parseSermonPrep(text, index)` (`server/rundown/sermon-prep.ts`) is pure and deterministic: no network, no AI, no filesystem, no new dependency (plain text only, AGENTS.md section 40). It splits the text into lines and `;`-separated segments (so the list keeps the notes' order), runs the existing `RegexDetector` on each, maps written abbreviations (`Jn`, `Rm`, `1 Co`) through the existing `resolveQuickBook`, and keeps a reference only when `KnownValidVerseIndex.exists()` is true. Duplicates keep their first position. Bounds: input over `MAX_SERMON_PREP_CHARS` (20,000) is refused (`too-long`), not truncated; at most `MAX_SERMON_PREP_REFERENCES` (50, the rundown prefetch cap) are kept and the result says `truncated`. Rejected candidates are counted (`rejectedCount`), never kept.

**Where it lives.** `AppCore.importSermonPrep()` / `getSermonPrep()` / `clearSermonPrep()` keep the last result in memory (references and book ids only, never the pasted text) and are reached through Electron IPC (`import-sermon-prep`, `get-sermon-prep`, `clear-sermon-prep`), like `get-pipeline-latency` (section 103). No new WS command or event; the public protocol and the read-only overlay are unchanged. A reloaded dashboard rebuilds its list from the server's copy (AGENTS.md section 49). Logs carry counts only (`sermon-prep.imported`, `sermon-prep.rejected`, `sermon-prep.cleared`).

**Display path unchanged.** An import displays nothing and looks nothing up. Each queued verse's "Show" button in the dashboard (Rundown view, "Sermon notes: queued verses" card) sends an ordinary `verse:override`, which runs `resolveQuickBook`, the known-valid index and `resolveVerse()` again (AGENTS.md sections 13, 14, 50). The renderer builds every node with `textContent`; the pasted text is never put in `innerHTML`.

**Planned books (section 104 reused, not duplicated).** The planned-book list is now the union of the loaded rundown's verse-scene books and the import's books, rundown first, deduplicated (`pushPlannedBooks()` in `AppCore`). The same list feeds `AsrProvider.setPlannedBooks?` (a lexical hint only; Deepgram's 15-term cap and apply-at-next-connect are unchanged) and volume inference (section 115). Clearing the import removes only its books. Rundowns behave exactly as before when nothing is imported.

**Not reused: the Rundown store.** The import is not converted into a `Rundown`, because `rundown:load` activates scene 0 on air and the rundown's cursor and interrupt semantics (section 64.2) do not fit a pick-any-order list. The import is a queue of references, not scenes.

**Limits (honest).** Chapter-only references ("Psaume 23") and ranges past the first verse ("Jean 3:16-18" gives 3:16) are not expanded. The French word `Est` is a detector stopword, so `Est 4:14` (Esther) is not found; written in full, `Esther 4:14` is. Web mode (section 80) has no IPC and therefore no import; the buttons are disabled there. The queued verses are not prefetched yet (the rundown prefetch could be reused later).

**Bilingual display (sections 63, 107): already built, not rebuilt.** `LocalizedVerseSource` has a `bilingual` mode that returns French as the primary `Verse` with English in `secondary`, and the overlay stacks them. The remaining gap: in bilingual mode the primary language is always French. It is not chosen from `guessSpokenLanguage()` (`server/core/interpreter-echo-guard.ts`), which today only drives the interpreter-echo guard, the operator translation and the transcript language tag. Closing it needs an order-aware cache key (`bilingual:<translation>` would otherwise serve the wrong order), a swap in `LocalizedVerseSource`, and a decision on which transcript's guess sets the order for overrides and rundown verses. That is not a clearly small change and is left for a separate decision.

**Tests.** `sermon-prep.test.ts` (French outline in order, English notes and abbreviations, dedup, index rejection counted, prose/times/dates yield nothing, size and count bounds, determinism); `app-core.test.ts` (import queues validated references without any lookup, merges books with a later rundown's, rejected input keeps the previous import, clear removes only the import's books); `i18n.test.ts` covers the new English and French strings. The dashboard card itself is plain browser JS with no harness and was not exercised in a running Electron app.

## 131. Typed-Reference Preview and Verse Stepping (Phase 2, owner request)

**What it does.** While the operator types a reference in the Live view ("jn 3 16"), the dashboard shows the resolved book, reference and verse text under the box, labelled "Preview, not on screen". It waits 250 ms after the last keystroke and shows only the newest answer. `Alt+Left` and `Alt+Right` show the previous or next verse of the last verse shown. The existing `Alt+1`-`9` recall of recent verses gets a visible hint next to the Recent strip.

**Two WebSocket actions, both deliberate (AGENTS.md section 19 keeps the set minimal).** `verse:preview` is a command, operator-only, payload `{ seq, reference }` where `seq` is an integer chosen by the dashboard. `verse:preview-result` is a server-only event, payload `{ seq, reference, verse }` where `verse` is a bare `Verse` or `null`, and a null verse carries a `reason`: `not-found` (the known-valid index rejects the reference) or `unavailable` (the reference is valid but the Bible source failed or its circuit breaker is open). The dashboard shows "No such verse" only for `not-found`, and a separate "unavailable right now" message otherwise. The result is sent with `broadcastToOperators`, so the overlay, stage and live pages, which hold the viewer token, never receive it. Both entries are in `ACTION_REGISTRY`; no client may send `verse:preview-result`.

**Invariants.** A preview goes through the same known-valid index check and `resolveVerse()` (cache, negative cache, circuit breaker) as a real override, so it cannot fetch anything a real verse could not. It never calls `beginDisplayIntent()` or any `broadcast*Verse()`, never updates `currentVersePosition`, the history or the Recent strip, and cannot supersede an in-flight display intent. The preview text is written with `textContent` only. Previous/next is an ordinary `verse:override` of `verse +/- 1`, validated again by the server; stepping past the end of a chapter shows nothing (no rollover to the next chapter), and verse 0 is never sent.

**Not done.** Verse ranges such as `John 3:16-18` are not supported: they would change how verses are stored and shown (cache, history, Recent strip, every viewer).

**Load bound.** Each pause in typing still triggers a Bible lookup, and the preview shares the circuit breaker with real verses by design. To bound that load the server runs ONE preview lookup at a time: while it runs, only the newest waiting request is kept, and older ones are superseded and never answered (the dashboard drops stale answers by `seq` anyway). A typing burst or a buggy operator client therefore costs at most about one source call per source round trip, instead of up to the general 100 commands per second socket limit. Cached references never reach the source.

**Tests.** `action-registry.test.ts` (schema, operator-only, server-only result); `app-core.test.ts` (the answer reaches the operator and nothing reaches a viewer, an index-rejected reference answers with a null verse, a viewer cannot send `verse:preview`). The dashboard code is plain browser JS with no harness: it passes `node --check` but was not exercised in a running Electron app against the real Bible source.
## 132. Echo Warning and Service Health Report (Phase 2, owner request)

**Echo warning.** When the laptop seems to be hearing its own output, the dashboard shows one non-blocking line, in French or English following the dashboard language, under the transcription health warning. It triggers on either of two signals, implemented by `EchoWatch` (`server/core/echo-warning.ts`, pure bookkeeping, no timers):

- `media-loud`: a video or audio cue is playing (`MediaPlaybackController.currentPayloadForSync()` reports `playing`, kind not `image`) while the mic reading shows speech at a usable level (speech heard, state neither `too-quiet` nor `warming-up`) on every mic:health tick for 5 s in a row.
- `repeated-sentence`: the same final sentence (lowercased, accents and punctuation removed, at least 4 words) is transcribed twice within 1.5 s.

A warning stays up 8 s after its last trigger, then clears; stopping the mic clears it at once. **It never mutes, drops or changes anything:** the hook in `asr.onTranscript` only calls `observeFinalTranscript()` and carries on, so every transcript is still delivered exactly as before.

**Protocol.** No new WebSocket command or event. `AsrStatusPayload` gets one optional field, `echoWarning?: { reason, since } | null`. Absent means "no change", `null` clears it. `broadcastAsrStatus()` adds it while a warning is active; `syncEchoWarning()` sends the appearing and clearing updates only when the state changes. `isStatusUpdatePayload` validates the field.

**Service health report.** `ServiceHealthLog` (`server/core/service-health.ts`) passively records, bounded and in memory: transcripts dropped by the Spanish/Portuguese check or the foreign-script check (a count plus up to 50 samples of the first 40 characters), mic dropouts (a run of `no-signal` readings is one dropout; stopping the mic closes an open one), and echo warnings. The post-service export (`export-session`) now also writes, in `service-report.json`, a `health` object (verses with times, dropped transcripts, mic dropouts with durations, pipeline latency p50/p95/max, echo warnings), and a short `service-health.txt` in French then English. Nothing is invented: an empty log reports zeros and "no measurement".

**Known limits.**
- Nobody tested this with a real mixer. The thresholds (5 s, 1.5 s, 8 s hold, 4 words) are reasoned, not measured; expect to tune them after a real service.
- The server does not learn when a video ends by itself, so the playing state can stay on after the video finishes and cause a false `media-loud` warning until the operator clears or pauses the cue. Partial mitigation: when the cue has an operator-set duration (`autoClearMs`), `isMediaAudible()` stops counting it as playing once its position reaches that duration. A cue without a duration still has the limit, so setting a duration on videos and songs is the way to avoid it.
- A preacher speaking over a video, singing along with it, or repeating a sentence on purpose can trigger the warning. It is a hint, not a fault.
- The dashboard line and the export were not exercised in a running Electron app. The dashboard code is plain browser JS with no harness and was only syntax-checked with `node --check`.
- The export still stops with "Nothing was shown this session yet" when no verse was shown, so a service with no verses produces no health report.
- The web build's export routes do not include the health report.

**Tests.** `echo-warning.test.ts` (thresholds, streak reset, short phrases, expiry and renewal, reset), `service-health.test.ts` (counts, dropout open/close, bounds, French and English report, empty report), `app-core.test.ts` (a repeated sentence raises `echoWarning` while both transcripts are still delivered; a foreign-script transcript is dropped as before and counted), `action-registry.test.ts` (the `echoWarning` field's schema).

## 133. Cinematic Verse Cards and Transitions (Phase 2, owner request)

**Why.** The owner asked for premium, cinematic verse cards: more designs, and motion that feels choreographed rather than a fade-and-pop, especially when one verse replaces another mid-sermon.

**What the audience sees.** Every verse now enters in layers instead of all at once: the card settles in (a short rise and fade), then the words come into focus line by line (each word rises a little and goes from a soft blur to sharp, with a small left-to-right ripple inside each line), then the accent rules draw outward and the reference arrives last; on designs with a surface, one soft band of light crosses the card behind the text. A new verse over an old one no longer pops: the old text lifts away and blurs out (220-380 ms, per design) while the card dims slightly and stays in place, then the new verse is revealed the same way. In the split design the reference arrives with the rule, before the text. The exit is a short accelerating fade with a slight drop and softening (420 ms). A typical verse is fully on screen in about 0.9-1.1 s; the slowest design on a long verse settles by about 1.3 s (pinned by tests). Text is never animated once it has settled: every motion class is removed and the resting style is plain static text.

**Six new card designs** (appended to the closed `OVERLAY_CARD_DESIGNS`, after the six existing ones, which keep their look and only gain the shared choreography):

- `cinema`: letterbox bars (10vh, card colour, a fine accent hairline on the inner edge) close in from the frame edges; the verse rests on a full-width band of the card colour rising out of the bottom bar; a warm accent light leak crosses the band; the words drift in sideways like a film title; small spaced capitals for the reference. The bars are a separate `#verse-letterbox` element outside `#verse` (a transformed ancestor would capture `position: fixed`) shown by the sibling selector `#verse[data-card="cinema"] + #verse-letterbox`.
- `manuscript`: an illuminated page: framed leaf with a hairline inner rule, accent drop cap (a raised initial when the verse is one line), ragged-right serif text, a diamond ornament and a small-capital reference. Motion is ink settling: the initial blooms first, then the lines sharpen in place with no travel.
- `stained`: a cathedral window: an arched card with a faint leaded lattice, lit from inside by a soft accent glow that blooms before the words and then breathes very slowly (9 s, opacity/scale only).
- `poster`: editorial typography: big left-set serif lines under a giant accent quotation mark, the card dissolving into the picture on the right; in fullscreen the backdrop light drifts slowly (a 28 s Ken Burns move of the light, never of the text). Lines arrive one by one.
- `split`: minimal and modern: the reference in its own right-aligned column against a vertical accent rule, the verse in clean sans on the right. The rule draws first, then the two columns open away from it.
- `bold`: high energy without noise: heavy left-set sans, an accent bar wiping across the top edge, the reference as a solid accent slab; the card lands with a small overshoot and the words pop in quickly (the shortest entrance of the set).

Every colour comes from the palette's seven roles through the existing CSS variables (two more rgb triples, `--ov-text2-rgb` and `--ov-border-rgb`, are derived by `overlay.js` from the validated `#rrggbb` values); no design hardcodes a colour, and the clear-text palettes (card opacity 0) still remove every card surface, including the new designs' layers.

**Follow-up designs (additive, same contract).** Three more closed-list designs, `halo`, `signal` and `folio`, are appended to `OVERLAY_CARD_DESIGNS`. `halo` is a centered, soft-focus spotlight with a high-contrast scrim; `signal` is a broad broadcast lower-third with a leading citation tag and a left-keyed accent edge; `folio` is a framed archival page with ragged-right serif text and a compact mono reference. Each has a design-specific CSS entrance layer but uses the shared `verse-motion.js` state machine, finite per-design reveal profile, existing text nodes and palette variables. They do not add messages, settings fields, providers, or dependencies. All have fullscreen and narrow-frame layouts; clear-text palettes remove their card surfaces and decoration; reduced motion disables the design animations under the shared media query.

**App icon refresh (same application assets).** The detailed `assets/icons/logo.svg` and reduced-detail `logo-small.svg` are the editable source marks. The existing `assets/icons/make-icons.py` generator remains the source-to-raster pipeline: 512 px PNG (BrowserWindow/Linux), Windows ICO at 16/24/32/48/64/128/256 px, macOS ICNS at 16/32/64/128/256/512/1024 px, plus the 180 px touch icon and the three LAN-page SVG favicons. Electron Builder still consumes the same paths; no package or runtime dependency changed. The dev-only card gallery also displays the 512 px app icon and simplified small-size mark beside the verse designs.

**Transition style (additive, no new WS action).** `OverlayStyleSettings` gains `transition: "cinematic" | "gentle" | "cut"` (closed `OVERLAY_TRANSITIONS`, default `"cinematic"`). It travels inside the existing `overlay:style` payload and through the existing `set-overlay-style` IPC, normalizer, revision ordering and debounced persistence (section 110); a settings file saved before this section has no field and normalizes to `"cinematic"`. `isOverlayStylePayload` stays strict (a payload missing the field or carrying another value is rejected). The dashboard Overlay view shows it as a second segmented group under the card design; the design preview iframe replays the entrance whenever the design or the transition changes, so the operator can judge it there. `gentle` is a short plain fade (and a short cross-fade between verses); `cut` is no motion at all.

**How it works.** `apps/overlay/public/verse-motion.js` is new, pure and DOM-free (a classic script in the page, `window.VerseMotion`; CommonJS in Node for tests): it splits text into reveal units (`splitRevealUnits`, which keeps no-break spaces and glues lone French punctuation such as `:` `!` `»` `«` to its word so no line starts with it), finds the drop cap, groups units into lines from their measured tops (`groupLines`), computes every unit's start delay with a per-design spread cap (`revealPlan`), chooses the choreography (`pickVerseTransition`) and gives the auto-fit its per-layout, per-design limits (`fitLimits`). `overlay.js` builds one `span.vc-w` per unit with `textContent` only (never `innerHTML`), runs the existing auto-fit BEFORE any animation starts (transformed words would inflate the measured size), then measures lines and sets each word's `--d` delay. A small explicit state machine on `#verse` (`idle -> entering -> idle`, `idle -> swap-out -> swap-in -> idle`) drives classes `vc-enter`, `vc-swap-out`, `vc-swap-in`, `vc-fade`, `vc-fade-out`, `vc-cut`; a verse arriving during the outgoing half only replaces the pending verse (latest wins); a clear or the local Escape cancels everything. A refit requested mid-animation (resize, style change) is deferred to the moment the reveal settles. The auto-fit's last-resort shrink moved from an inline `transform` to a `--fit-scale` variable so the entrance keyframes can include it.

**Invariants.**
- The overlay stays read-only (AGENTS.md section 20): no message is ever sent, no new WS action or event exists, and the only new input is one optional, validated field of an existing event.
- Verse text reaches the DOM only through `textContent` / text nodes; only names from the closed lists become class or attribute values.
- Only `opacity`, `transform` and `filter` are animated (no layout properties), and nothing animated is left behind after settling. No network, no remote fonts or scripts (the bundled Instrument Serif/Sans are used), no new dependency.
- `prefers-reduced-motion: reduce`: a simple short fade, nothing moves or loops (also chosen in JS, so the timing matches).
- Late join: a `verse:show` arriving while nothing is shown within 1.5 s of the socket opening (the server's connect-time resync, a late-joining OBS source or a reconnect) gets a short fade, not the full intro.
- Long verses: the existing auto-fit still shrinks the type down to its legibility floor and then scales the card; the cinema design reserves the letterbox height. Bilingual verses work in every design (the secondary line is revealed after the primary).

**Known limits (honest).** The animation CSS cannot be unit tested here (TESTING.md: no browser in `npm test`); it was checked by rendering the real overlay page in headless Chrome (1920x1080) and looking at settled frames and mid-animation frames (animations paused at fixed times), not in OBS itself, so CEF version differences (OBS ships its own Chromium) are unverified. Per-word blur is the most expensive part: above 60 words the blur and the in-line ripple are dropped. The stained-glass glow and the poster fullscreen drift are the only continuous animations (both slow, compositor-only, off with reduced motion). With light palettes the cinema letterbox bars are light (they use the card colour, by design). Very long single words are not hyphenated (each word is an atomic span).

**Gallery (dev only).** `scripts/card-gallery.mjs` (run after `npm run build`) writes a git-ignored `card-gallery/` folder: `overlay-sim.html` is the real overlay page (index.html, verse-motion.js, overlay.js and fonts inlined, copied verbatim) with a fake in-page WebSocket, and `index.html` shows every design side by side with a short and a long or bilingual verse, palette, layout, transition and background pickers, and Replay buttons for the enter, verse-to-verse and exit choreography. Nothing in it is shipped or served.

**Tests.** `apps/overlay/verse-motion.test.ts` (reveal units and French punctuation, drop cap, line grouping, delays in reading order within each design's cap, settle bounds, swap faster than enter, dense verses, transition choice including late join, reduced motion, gentle and cut, fit limits unchanged for the six existing designs); `apps/overlay/card-designs.test.ts` (every design has a CSS rule, an `overlay.js` entry and English and French names; the transition list matches the contract; no `innerHTML` in the verse path; the overlay never sends; reduced-motion block present); `overlay-style.test.ts` (new designs accepted, transition default/closed list/legacy settings/strict payload); `i18n.test.ts` covers the new strings.

## 134. Review Hardening and Lint Gate (Phase 2 maintenance, owner request)

**Why.** The owner asked for the installed review tooling to be used on the app. Four read-only reviews (TypeScript correctness, security, silent failures, test coverage) and one accessibility audit were run by model agents reading the code; none of them ran the app. Every finding below was re-checked against the source before any change. No architecture boundary, public interface, WS action or security boundary changed.

**Fixed (each with a regression test where the behavior is testable without a browser):**
- **Offline engine restart no longer dies silently** (`WhisperServerProcess.scheduleRestart`, section 99). A restart whose launch threw before any child existed (port allocation, spawn) was swallowed by an empty catch, leaving the offline backup dead while the failover chain still counted it. Now the failure is logged (`local-whisper.restart-failed`), retried with the same backoff (1 s doubling to 30 s) for at most 8 consecutive attempts, then logged as `local-whisper.restart-abandoned`. One pending timer absorbs duplicate requests (the exit handler and a failed launch can both ask); `stop()` cancels it. A successful start still resets the counter. Behavior change: an engine that fails 8 times in a row is no longer retried forever; the operator's next mic start calls `ensureStarted()` again.
- **A source outage is no longer reported as "verse not found"** (`OfflineFallbackVerseSource`, section 77). When the live source threw and the offline source had no answer (`null`), the wrapper returned `null`, so `resolveVerse` saw a confirmed miss and its negative cache could remember an outage as a missing verse. It now rethrows the primary error in that case, exactly as `LocalizedVerseSource` already does; a verse the offline source does have is still served.
- **Stale mic readings no longer feed the service log or echo watch** (`AppCore`, section 132). `mic:auto-gain` can arrive while the mic is stopped; the resulting `mic:health` broadcast also fed `serviceHealth.observeMicState` and `echoWatch.observeMic`, which could open a dropout that was never closed or start an echo episode with the mic off. `AppCore` now tracks `micRunning` (set after a successful `asr.start()`, cleared on `mic:stop`) and skips only those two observers when it is false; the `mic:health` broadcast itself is unchanged.
- **A throwing typed-reference preview no longer leaves a stale request queued** (`verse:preview`, section 131). The `finally` block now also clears the queued request.
- **`resolveVerse` validates the source's answer** (sections 13-15). A source verse whose reference differs from the one requested, or whose text is blank, is treated as a source failure: logged as `source-failed`, counted by the circuit breaker, never cached (positively or as "not found") and never returned. No current source can trigger it (all build the verse from the requested reference and reject blank text), so this is defence in depth for a future or faulty source. Note for a later change: the free English source does not compare the API's own `reference` field with the request; it trusts the API's text for the URL it asked for.
- **The offline fallback now says when it is serving** (`OfflineFallbackVerseSource`, section 46). While its breaker is open it logs `breaker-open-serving-offline` once per outage (reset when the live source answers again), so the operator can tell which source produced the text.
- **Less silent failure elsewhere:** `HybridAsrProvider.setApiKey` logs `hybrid.stop-failed` instead of discarding a failed stop; the faster-whisper installer's sidecar refresh treats only a missing file as expected and lets permission or I/O errors surface.
- **Web build static pages** (`/overlay`, `/stage`, `/live`, `/remote`) now send `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff`, like the desktop static server.
- **Dashboard accessibility (markup and CSS only, no new strings):** the Overlay view's `#ov-target` group now has an accessible name (existing `overlay.placeTitle` key); the setup screen's two toggle groups start with the correct `aria-pressed` (the existing `wireOptionGroup` keeps it in sync); the overlay position anchors are 32 px, the MASTER.md floor, instead of 24 px.

**Lint gate.** `npm run lint` (ESLint 9 with `typescript-eslint` "recommended", no type-aware rules, plus `no-empty` with no allowance for empty catch, AGENTS.md section 25) runs over `apps/`, `packages/` and `scripts/` TypeScript and in CI after the typecheck. Both packages are dev dependencies only (AGENTS.md section 40: nothing enters the packaged app; the production dependency audit is unchanged). The browser pages (vanilla JS) are not linted; they remain covered by the source-reading tests. The first run found 8 errors (unused imports, a dead local, an unused parameter, a `let` never reassigned, and a test double that records its own instance, kept with a one-line documented disable); all were fixed rather than silenced. Three warnings remain: unused `no-control-regex` disable directives, which are harmless and left in place. Result at this change: 0 errors, 3 warnings; `npm test` 1280 tests, 1277 pass, 0 fail, 3 skipped (the real-engine tests that need installed binaries).

**Reported by the reviews and deliberately NOT changed here** (each is a candidate for its own focused change):
- Silent failures: `local-asr-installer.ts` and `engineInstalled()` in the faster-whisper installer treat any filesystem error as "absent" instead of only `ENOENT`; `FailoverAsrProvider` discards stop errors without a log (it has no logger today); the AI helpers return `null` on an unparsable model answer, indistinguishable from "no suggestion".
- Test gaps, highest risk first: `mic:start` when `asr.start()` rejects (and whether `micCalibrating` should clear); WS server-level tests for schema-valid-but-wrong-shape JSON; `scene:next`/`scene:previous` at the rundown boundaries and with nothing loaded; a source returning a verse whose reference differs from the request (the hallucination guard, rules 13-14); LRU/TTL boundary conditions; ASR failover with both providers failing and a bounded switchover queue. The reviewer flagged `timer:*` as possibly having no `AppCore` handler; that was not verified here.
- Security (low, defence in depth; see SECURITY.md): no `Origin` check on the WS upgrade, IPC handlers do not check `senderFrame`. The `Origin` check is deliberately not added blindly: phone remotes and OBS load pages from LAN or loopback addresses, so the allowed origins must be decided first.
- Accessibility: transient status regions that appear with their content (near-miss, echo warning, typed preview, ASR warning) can be missed by screen readers; canvas editor and its position fields lack proper names; dense controls are 28 px against the 32 px floor; sidebar icon-only names need checking at narrow widths.

**Tests.** `local-whisper-server.test.ts` (a restart whose launch throws is logged and retried, and a later attempt brings the engine back), `offline-fallback-verse-source.test.ts` (an outage with no offline answer is rethrown, never reported as not found; serving while the breaker is open is logged once), `resolve-verse.test.ts` (a source verse for a different reference, or with blank text, is rejected, logged and never cached).

## 135. Proposal: A Bounded Extension Mechanism (NOT APPROVED; no code; owner request to propose)

**Status.** A proposal for the owner to accept, change or reject. AGENTS.md sections 6 and 41 and the ROADMAP "Dynamic plugin loading" entry stay in force until the owner approves one of the options below. Nothing in this section is implemented.

**Why it is being asked.** The owner asked for plugins to bring innovation. The honest starting point: no concrete extension has been requested, and the app already has four typed extension seams chosen at build time (`AsrProvider`, `VerseDetector`, `VerseSource`, `ReferenceInterpreter`; section 50), which is how local Whisper, Deepgram, the French source and the AI proposer were all added without a plugin system. A mechanism should only be built for a named use case.

**Options.**
- **A (recommended): no runtime mechanism; make the existing seams easier to extend.** Document each seam's contract in one place and ship a small shared conformance test helper per seam (for example, the checks every `VerseSource` must pass: validated shape, null for unknown, rethrow on outage, never an unvalidated response). Cost: tests and docs only. Risk: none to the invariants. It does not let anyone add a feature without editing the repo, which is the point.
- **B: statically registered, in-repo "integrations" for read-only outputs.** A closed TypeScript interface (`OutputIntegration`: `onVerseShown(verse)`, `onVerseCleared()`, `onStatus(status)`), implemented by modules that live in this repository and are listed in one source file. The operator turns each on or off in the dashboard. An integration receives only events that already passed the hallucination guard (the same payloads `verse:show` carries), can send nothing back into the pipeline, gets no commands, no secrets (any key it needs goes through `ConfigStore` and the main process like the Anthropic key), no renderer code and no filesystem access beyond its own folder. Its failures are caught at its boundary, logged with the correlation id, and never reach the pipeline. Candidates that would fit: a ProPresenter or Planning Center export (both currently locked), a text-file or OSC output. NDI (section 62) is the existing example of an output transport and would not be moved. Cost: one interface, one registry file, a conformance test, a dashboard toggle list. Risk: each integration widens what leaves the machine; this needs the section 59.3 note per integration.
- **C (rejected): dynamic loading** (plugin directories, discovery, manifests, runtime install, config-driven resolution). It would let unreviewed code run inside the process that holds the keys and drives the congregation screen, and breaks invariants 1-3 and the Electron security model (section 27) unless re-argued from scratch.

**What would change under B.** One new interface in `packages/contracts`, one registry module, a dashboard section, SECURITY.md (a new trust boundary), ROADMAP.md. Nothing in the WS action registry, no new inbound path, no change to the detector, cache or lookup order.

**Tests required under B.** Conformance suite (an integration throwing or hanging cannot delay or alter `verse:show`; it is never called for a verse that failed validation; its queue is bounded); the registry is a closed, source-controlled list; disabled integrations receive nothing.

**Decision needed from the owner:** A, B (and the first integration that justifies it), or neither.

## 136. Rundown Persistence Across Restarts (Phase 2 follow-up — APPROVED and implemented)

**Status.** Approved by the owner as proposed and implemented (both desktop and web builds).

**Problem.** A loaded rundown lived only in `RundownController` memory. Restarting the app mid-service (or after preparing it on Saturday) lost it.

**Implementation.**
- `RundownStore` (`apps/server/core/rundown-store.ts`, beside `SessionHistoryStore`) persists one `rundown.json` under the existing user-data directory (`userData` in desktop, `data/` in web) with atomic temp-file, `fsync`, close, rename (AGENTS.md section 29), serialized writes (`writeChain`), `flush()` on clean shutdown, and deep-cloned input/output snapshots. Missing file is an empty start; an oversized, unparseable, or schema-invalid file is moved aside to `rundown.json.corrupt-<time>` and reported, never overwritten.
- Saved on each successful `rundown:load` without blocking live scene activation (a write failure is logged as `rundown.persist-failed` and reported via optional `onRundownPersistError`). Validated with the exported `isRundownPayload` from `action-registry.ts` (bounds: `MAX_RUNDOWN_SCENES = 200`, `MAX_RUNDOWN_BYTES = 1 MiB`), enforced on `rundown:load`, in `RundownStore`, and in the dashboard builder with a visible error (never silently truncated).
- Only the scene list is restored, never the live cursor: `RundownController.restore()` holds `cursor = null` so `currentState()` stays `null` and nothing appears on screen after a restart until the operator steps in (`scene:next` enters scene 0; `scene:goto` jumps to any scene). No new WS command or event: desktop `get-startup-status` and web `/api/status` surface `savedRundown` from `AppCoreHandle.getSavedRundown()`.
- `AppCore` takes `rundownStore` as an optional dependency, so all existing callers/tests are unchanged.

**Tests.** `rundown-store.test.ts`, `rundown-controller.test.ts`, and `app-core.test.ts` (round trip, missing file, corrupt/invalid/oversized quarantine, scene-count and byte-size bounds, concurrent serialized saves, snapshot isolation, write-failure recovery and non-blocking `rundown:load`, restart restores scene list without restoring live cursor).

## 137. OBS Control over obs-websocket v5 (scope change — APPROVED and implemented)

**Status.** Approved by the owner (Tier 1 + Tier 2 opt-in default-OFF; loopback `127.0.0.1` only; exclusions confirmed; moved out of the locked list in `AGENTS.md` section 4 with those limits) and implemented. Protocol details were verified against the obs-websocket v5 specification before code: OpCodes `0` (`Hello`), `1` (`Identify`), `2` (`Identified`), `5` (`Event`), `6` (`Request`), `7` (`RequestResponse`); `EventSubscription::Scenes = 4` (`1 << 2`); close code `4009` (`AuthenticationFailed`); SHA-256 auth derivation verified against the official protocol vector.

**Tiers (both implemented).**
- **Tier 1:** status, validated scene list, and operator-clicked `SetCurrentProgramScene`. Nothing happens without a click.
- **Tier 2 (opt-in, default OFF):** verse scene follow. When a validated verse transitions hidden → visible, switches to `verseScene` once; when cleared, reverts to `normalScene` ONLY if OBS is still on `verseScene` and this app set it (any manual scene change in OBS or via the dashboard drops ownership and is never overridden).
- **Excluded in every tier:** starting or stopping the stream or recording, editing sources/filters/audio, studio-mode transitions, remote hosts, and any write other than `SetCurrentProgramScene`.

**Implementation.**
- `apps/desktop/main/obs-control.ts` (Electron main process, using existing `ws` + `node:crypto`, no new dependency). `AppCore`, detector, and overlay know nothing about OBS.
- Explicit connection state machine (`DISCONNECTED`, `CONNECTING`, `AUTHENTICATING`, `CONNECTED`, `RECONNECTING`) with `canTransitionObsState()` guard and bounded reconnect backoff (5 attempts max; auth close `4009` stops retrying immediately).
- Password encrypted at rest via `ConfigStore` + `safeStorage` (`obsPasswordEncrypted`), decrypted only in main, never exposed to renderers (`getStatus()` exposes only `hasPassword: boolean`), never logged.
- Desktop-only named IPC (`get-obs-status`, `set-obs-config`, `obs-set-scene`) and preload wrappers (`getObsStatus`, `setObsConfig`, `obsSetScene`). **No new WS action or event.**
- Every OBS frame is size-capped (`256 KiB`) and schema-validated (at most `200` scenes, names `1..256` chars); malformed/oversized/unknown frames are dropped and logged. `setScene()` rejects any name not in the last validated scene list. Failed/timed-out switches are logged with correlation id and never retried automatically.
- Narrow optional `AppCore` callback `onVerseVisibilityChanged(visible, correlationId)` fired only on hidden ↔ visible transitions after a verse passes validation and broadcasts; wired in `apps/desktop/main/index.ts` to `obsControl.onVerseVisibilityChanged()`.

**Tests.** `apps/desktop/main/obs-control.test.ts` (deterministic `FakeObsServer`: official SHA-256 known vector, valid/invalid state transitions, challenge/response auth & wrong password, malformed/oversized/unknown frame drops, bounded reconnect exhaustion, unknown scene rejection, no password in any log line, failed/timed-out switch not retried, Tier 2 disabled by default / single switch / revert only while app scene live / manual OBS change never reverted), `config-store.test.ts` (encrypted round trip & backward compatibility), `app-core.test.ts` (`onVerseVisibilityChanged`), `i18n.test.ts` (EN/FR parity). Manual OBS Studio checklist added to `TESTING.md`.

## 138. Transcription Pipeline Review (audio and ASR, Phase 2 maintenance, owner request)

**Why.** The owner asked for the installed review tooling to be applied to the transcription pipelines. Two read-only model reviews covered (a) capture, normalization, silence gate, gain and frame delivery, and (b) the ASR providers, failover and transcript handling. They read the code; they did not run it, and no latency, accuracy or WER measurement was taken (AGENTS.md section 34). Each item below that is marked "fixed" was reproduced by a failing test against the old code, or confirmed by reading it, before the change. No boundary, public interface or WS action changed.

**What the reviews cleared** (read, found correct): a partial transcript cannot reach verse detection (`passesTranscriptGate`; the one `detector.detect` call on a partial only feeds the near-miss log); provider confidence is never invented (Deepgram sets it only when the API sends a number; Groq and local Whisper set none); float-to-int16 conversion clamps and rounds, the adaptive-gain limiter cannot overflow, endianness is explicit little-endian; calibration and gain state reset on `mic:start`; the local Whisper backlog, the Groq buffer and the auto-return backoff are bounded; Groq, local Whisper and the Deepgram connect all have timeouts.

**Fixed (each with a test):**

- **Deepgram socket leaked when `stop()` ran during connect** (`DeepgramProvider`, section 86). `stop()` closed the socket only if already open. A socket still connecting then opened, `start()` carried on, and a live, *billed* connection kept delivering transcripts after the mic was stopped. `start()` now closes a socket that finished opening after a stop and returns quietly (a deliberate stop is not an error). Reproduced first: the new test failed on the old code.
- **Failover `stop()` could leave the secondary running** (`FailoverAsrProvider`, section 95). `stop()` did not wait for an in-flight activation, so a secondary whose `start()` was pending finished starting after the stop. It now waits for the activation, and stops the primary even if `secondary.stop()` throws. Both cases reproduced first.
- **The web build lost the end-of-utterance flush** (`HybridAsrProvider`, section 80). `AppCore` finds `onUtteranceEnd`, `setCurrentVerseRef` and `discardBufferedAudio` by name (`"x" in asr`); the hybrid wrapper had none, so in web mode Groq fell back to fixed-length cuts and never got the verse-aware prompt. They are now forwarded to the real provider (and are no-ops without a key). Behavior change: web mode now cuts at sentence boundaries like the desktop app. Not forwarded on purpose: `onRateLimitedSustained` (hybrid has no second provider to fail over to).
- **Discarded audio is now logged** (`GroqProvider.discardBufferedAudio`, called on failover). Up to the throttled buffer (15 s) was deleted with no trace; it now logs `asr.audio-discarded` with the duration (AGENTS.md sections 11 and 46).
- **A Groq 429 no longer loses the refused chunk's audio** (`GroqProvider.transcribeAndEmit`, section 80). When a chunk's request got HTTP 429 the audio was already detached from the buffer and never re-queued, although the operator is told transcription "resumes in Ns"; a verse spoken in that chunk was lost. The chunk is now put back at the front of the buffer (older audio first), within the existing `MAX_THROTTLED_BUFFER_MS` bound; if it cannot fit it is dropped and logged as `asr.audio-discarded` with `reason: rate-limited-buffer-full`. Reproduced first: the second request carried 1 s instead of 2 s. Timeouts and network failures are NOT re-queued yet (below).
- **Groq timeout/network failures are not success-shaped or retried.** The bounded request timeout covers response-body reading as well as connection setup. A timeout/network failure logs the discarded chunk, reports through the existing ASR error path, emits no transcript, and rejects the audio send; audio is deliberately not replayed because the provider may already have processed it. Sustained-network failover is signaled once at the configured threshold.
- **Stopping while Groq is rate-limited reports its undelivered tail.** A final flush that remains buffered after the bounded throttle check is logged as `asr.audio-discarded` (`reason: stop-undelivered`), cleared rather than replayed into a later mic session, and makes `stop()` reject. The regular 429/error status remains visible to the operator.
- **History references are copied at store boundaries.** `SessionHistoryStore.record()` snapshots the nested reference and `getEntries()` returns fresh nested objects, so caller mutation cannot alter in-memory or persisted history.
- **Server-side audio sequence gaps are observable per microphone session.** AppCore tracks uint32 sequence ordering/wraparound, counts gaps, missing frames and out-of-order frames with saturating counters, throttles anomaly logs, and writes a session summary at stop. This is server-only telemetry; the binary audio and public WebSocket protocols are unchanged.
- **Silence-gate metrics no longer accumulate across sessions** (`SilenceGate.resetMetrics`, called at `mic:start`). The counters and the RMS peak were never reset, so `mic.stopped` and the status payload mixed every session since the process started, which misleads the "nothing is detected" diagnosis. `startCalibration()` is deliberately unchanged (calibration frames still count within a session).


**Follow-up verification of the remaining review items (each reproduced or verified with a test):**

- **Groq seam deduplication (`GroqProvider`):** Reproduced — `deduplicateOverlap` ran on every chunk even when no audio overlap had been retained, stripping a repeated reference ("Jean 3 verset 16" -> `""`) and emitting an empty final. Fixed by tracking `bufferStartsWithOverlap` so seam deduplication runs ONLY on chunks whose leading audio came from `flushWithOverlap()` (8 s max cap), and dropping any all-overlap empty remainder (`transcript.empty-dropped`) instead of emitting `""`.
- **Stale transcript dropped silently after failover (`FailoverAsrProvider`):** Confirmed — a late transcript from the inactive side was dropped without a log. Fixed by adding an optional `logger` to `FailoverAsrProvider` (wired from `apps/desktop/main/index.ts`) and logging `asr.stale-transcript-dropped` (`warn` for finals, `debug` for partials) with `side`, `state`, and `correlationId`.
- **`handleAudioFrame` end-of-utterance flush on `sendAudio` error (`AppCore`):** Verified already handled — `sendAudio` was already wrapped in `try/catch`, so `onUtteranceEnd()` still runs when `sendAudio` throws on the hangover-expiring frame. Pinned with a regression test in `app-core.test.ts`.
- **`lastAssembledText` never reset (`AppCore`):** Reproduced — a byte-identical split reference repeated after `verse:clear` was suppressed forever. Fixed by resetting `lastAssembledText` (and `transcriptAssembler`) on `mic:start`, `mic:stop`, `verse:clear`, standalone complete references, and whenever `transcriptAssembler.push()` returns `null`.
- **`mic:stop` during a pending `mic:start` (`AppCore`):** Reproduced — a late-resolving `asr.start()` after `mic:stop` logged `mic.started` and flipped `micRunning` back to `true`. Fixed with a monotonic `micLifecycleSeq` + `micDesiredRunning` guard: a superseded start logs `mic.start-superseded`, leaves `micRunning` false, and stops the late-started ASR provider.

**Fixed after the review.** Browser microphone frames now use a 64 KiB
`WebSocket.bufferedAmount` high-water mark; stale frames are dropped rather than
queued without bound. Disconnected, congested, failed-send, and capture-sequence-gap
counts are shown in the operator microphone card. Reconnection restarts the server
mic pipeline when capture is still active, and sends a pending stop if the operator
stopped while disconnected. The pure browser sender has deterministic tests and is
included in the lint gate. This measures browser-side send/drop conditions, not
end-to-end packet loss, because individual frames are not acknowledged by the server.

**Local provider: web and GitHub research (sections 99, 113, 118), nothing here is implemented or measured.** The owner asked for ideas from GitHub and the web. Findings, with sources: the local faster-whisper sidecar already does what the common guidance recommends (`vad_filter` with a 300 ms silence window, `condition_on_previous_text=False`, `beam_size=1`, a no-speech threshold, log-probability and compression-ratio limits, a repeated-phrase guard, French/English-only language choice, a prompt-echo guard); whisper.cpp runs with `-nt -sns`. So the research mostly confirms the design. What it adds:

- **Model size is the main lever the app has not used.** Only `base` and `small` ship for both local engines (`local-asr-installer.ts`, `faster-whisper-manifest.ts`). OpenAI's Whisper (github.com/openai/whisper, MIT, last release v20250625) offers `large-v3-turbo`, a multilingual model far faster than `large-v3`; it would improve French accuracy but is much larger and, on a CPU-only laptop, may not keep up with live speech. The open CUDA gate (ROADMAP item 16) decides whether it is usable: it needs a measurement on the church's hardware, a pinned and hashed manifest entry, and a disk-space warning, not a guess.
- **whisper.cpp has its own VAD** (a `--vad` flag with a separate Silero model file appears in its changelog and CLI). I could not confirm that the bundled v1.8.0 `whisper-server` accepts it, so the first step is `whisper-server --help` on the real binary. The app already gates silence upstream (section 9), so the expected gain is small.
- **Streaming instead of per-utterance batches** (`ufal/whisper_streaming`, "LocalAgreement-2": re-decode a growing buffer and commit only the words two consecutive passes agree on) would show text earlier. It is the biggest change: the local engine currently emits a final only at the end of an utterance, and committed words would have to be treated as partials (never reaching detection, AGENTS.md section 8) until the utterance ends.
- **A different engine family:** OpenWhispr (github.com/OpenWhispr/openwhispr, MIT, the project the sidecar credits) now also offers NVIDIA Parakeet models through sherpa-onnx. Its README does not state French support, latency or hardware needs, so none of that is verified; it would be a third engine with a new native runtime, a new installer and licence review.
- **The owner also asked for the local provider to be "main".** Today local is deliberately the last link of the chain (cloud primary, never a silent switch: sections 95, 99, 113). Making it the default is an architecture decision, not a tuning change; the numbers it needs (latency and French/English accuracy on the target machine, using the WER tooling of section 87) do not exist yet. Recorded as a question for the owner, not changed.

Sources: github.com/openai/whisper, github.com/ufal/whisper_streaming, github.com/SYSTRAN/faster-whisper, github.com/OpenWhispr/openwhispr, and general web guidance on VAD and hallucination settings (blog-level, not authoritative).

**Tests.** `deepgram-provider.test.ts` (stop during connect), `failover-provider.test.ts` (stop waits for activation; a throwing secondary still stops the primary), `hybrid-provider.test.ts` (forwarding), `groq-provider.test.ts` (discard log; a 429'd chunk is re-queued and sent with the next flush; the re-queue stays bounded and a forced drop is logged), `silence-gate.test.ts` (`resetMetrics`).

## 139. Optional Offline-First ASR Mode (Phase 2, owner request)

**Decision.** The owner asked in chat for the local provider to be "main". Offered the choices, the owner picked an **optional offline-first mode**: a setting the operator turns on, with the default left cloud-first. Making local the default for everyone was not chosen, because no latency or French/English accuracy measurement of the local engines on the church's hardware exists yet (section 138; ROADMAP item 16 still lists CUDA and a real-service comparison as open).

**What it is.** `AsrStrategy` (section 95) gains a third value, `"offline-first"`. The provider chain is built by the same `asrChain()` and nested `FailoverAsrProvider` composition as today; the only differences are the order and the trigger:

- Order: `local -> [cloud chain as before]` instead of `[cloud chain] -> local`. The cloud part keeps the streaming-first order (Deepgram then Groq) when both keys exist, or the single configured cloud provider.
- Trigger: the local provider, as a primary, uses `"primary-error"` (like Deepgram): a failed start, a failed send or a reported engine error moves audio to the next provider and announces it through the existing failover status. Automatic return to the local engine uses the same bounded backoff as the Deepgram auto-return (section 115); the operator can also return manually (`asr:return-primary`).
- **Unchanged:** the default (`streaming-first`) and `batch-first` chains are byte-for-byte the same; the engine is still installed and enabled only by the operator (section 99/113), never downloaded at service start; a saved config without the new value behaves as before; the web build does not read the strategy and is unaffected; no WebSocket action, no provider-SDK import in the core, no change to detection, validation or the verse path.

**No silent fallback (AGENTS.md section 46).** If `offline-first` is selected but the local engine is not enabled, not installed or failed its checks, the chain falls back to the cloud-first order, and that is visible: a `asr.offline-first-unavailable` warning is logged at service start, and the dashboard shows "Offline-first is selected but the local engine is not ready: using cloud" in the strategy note and keeps the provider line truthful (it names the providers actually carrying audio). The offline-first button is enabled only while the local engine is ready (or already selected, so it can be turned off).

**Trade-offs, stated plainly.**

- The local engines emit a final transcript only at the end of an utterance and no partials (sections 99, 113), and the cloud streaming primary was chosen for sub-second finals (section 95: Groq's batch round trip was measured at p90 about 3.3 s). Offline-first therefore trades speed for independence from the internet. Whether the local engine is fast and accurate enough on the church's machine must be measured on that machine (one laptop was measured, below); use the section 87 WER tooling and a real service before relying on it.
- A transient local engine error now fails over to the cloud (it is a primary with the `primary-error` trigger). That is the intended visible degradation, not a silent switch.
- At least one cloud key is still required at setup (`planAsr`); a fully key-less install is a separate change.

**CPU, speed and accuracy: measured on ONE laptop** (Intel Core i5-8365U, 4 cores / 8 threads, 7.8 GB RAM; whisper.cpp v1.8.0 and the `base` model, both the exact artifacts the installer pins, hashes verified; speech synthesized with Windows' English voice, so it is clean and not a real preacher; a busy machine made repeated timings differ by up to about 2x, so read these as orders of magnitude):

- An idle loaded engine costs about 0% CPU. A decode costs about the same whether the clip is 4 s or 17 s (20-30 CPU-seconds), because whisper.cpp always encodes a full 30 s window.
- **7 threads (the previous default on this machine): about 72% of the whole machine while decoding**, real-time factor 0.3 for a 17 s clip but about 1.2 for a 4 s sentence (barely keeping up). **4 threads: about 28-37%**, real-time factor 0.6-1.0 (17 s) but 1.9-3.1 for a 4 s sentence. 2 threads: about 21% and 2.7. Lower CPU and real-time speech pull in opposite directions on this hardware.
- `-ac` (shrinking whisper.cpp's audio window) cut CPU about 5x but corrupted the text ("Turnuit me" for "Turn with me", "Chaptertry" for "Chapter 3") and silently dropped everything after about 10 s, so it is **not** used.
- Accuracy: the `base` model garbled a 17 s sentence even at full settings ("debt and gavachies on Liby Gathonson…"). The `small` model was not measured (about 3x the compute, so it would be slower still). The `base` model is good enough as an emergency backup, not as the main engine for verse references.
- Not settled: whether turning off whisper.cpp's fallback re-decoding (`temperature_inc=0`, which the faster-whisper sidecar already does) saves CPU on hard audio. On clean speech the transcripts were identical, but the timings were too noisy to compare and the noisy-audio runs were invalid (my test files had a damaged WAV header and crashed the engine; the app always sends its own canonical WAV, so the app cannot hit that). Left unchanged.

**What this means, and the safeguards that were added.** On a laptop like this one, offline-first with the `base` model is **not recommended**: it cannot be both light on the CPU and faster than speech. It stays opt-in and the cloud-first default is the fastest and most accurate path. To keep an opt-in from hurting a service: (1) in offline-first the engine is limited to **half the logical cores** (`localEngineThreads`: 4 here instead of 7; the default for the fallback role is unchanged); (2) when the engine falls more than two batches behind speech it now **reports an error once per burst** (`LocalWhisperProvider.reportOverload`), which as a primary moves transcription to the cloud with the usual visible failover status, and as the last resort tells the operator why words are missing (before, the drop was only a log line); (3) the dashboard notes that offline-first uses more processor and should be tried before a service.

**What could break.** Nothing for existing installs: the new value is only reachable by choosing it. An older app version reading a config saved with `offline-first` rejects the invalid strategy (ConfigStore validation) and reports it; the operator must reselect a strategy.

**Tests.** `asr-strategy.test.ts` (plan ignores `offline-first` for cloud ordering; the chain puts local first only when requested and available; the default chain is unchanged), `local-whisper-server.test.ts` (`localEngineThreads`: default unchanged, offline-first is half the cores, floor 2, cap 8), `local-whisper-provider.test.ts` (falling behind speech is reported once, not once per dropped batch; a fast engine never reports), `config-store` strategy validation accepts the new value, `i18n.test.ts` (EN/FR parity of the new strings).

**Not done here (needs the church's hardware).** A larger model (`large-v3-turbo`), whisper.cpp's own VAD and LocalAgreement streaming (section 138 research) remain proposals.


## 140. Live-Log Review Fixes (Phase 2 maintenance, owner request, 2026-10-12)

Driven by one real French service log. No new WS action; two additive, optional payload fields on existing operator-only events.

**What changed.**
1. **AI helpers failed with 404 on every transcript.** `GroqTextClient` defaulted to `llama-3.1-8b-instant`, which answers 404 on developer keys (section 128 listed it as the default). Default is now `openai/gpt-oss-20b`, the model `SermonNotesGenerator` already used.
2. **Bounded failure for the AI helpers (AGENTS.md sections 37, 38).** `GuardedTextCompleter` wraps the provider's `TextCompleter` in the existing `CircuitBreaker`: 3 consecutive failures open it, calls are then refused locally (no request) for 60 s, then one probe is allowed. It logs `ai.circuit-open|half-open|closed`, never changes provider, and a refused call rejects like any failure so every helper keeps its fail-soft path. `createTextCompleter` now returns the wrapper (`.inner` is the client).
3. **No silent substitution of a different reference (AGENTS.md section 46).** `resolveNavigationCommand` no longer clamps an out-of-range verse to the chapter's last verse or an out-of-range chapter to the book's last chapter ("Esaïe 4, verset 8" displayed 4:6). Both are now a no-op with a reason; the `fallback` flag and the `navigation.fallback` log are removed. This reverses the PROD AUDIT 2026-09 behaviour of section 61.
4. **"Did you mean?" instead (operator-only).** `suggestNearestReferences` (pure, re-validated through the known-valid index) offers a chapter's last verse when the verse number runs past it. It rides as an optional `suggestions` list (max 3, validated in `action-registry.ts`) on `detector:near-miss` and `verse:preview-result`. The dashboard renders buttons; a button sends an ordinary `verse:override` (or fills the box), so nothing reaches the overlay without the normal validation path and an operator action.
5. **Correlation IDs per utterance (AGENTS.md section 23).** Both providers used one id for the whole session. The id now rotates after each final transcript (Groq: every transcript), so partials and the final of one utterance share an id and the next utterance gets its own.
6. **Detector.** `nombre` (the ASR drops the plural of "Nombres") is an alias, refused in the bare "word N M" form so "un grand nombre 12 14" is not a reference; the French spaced colon ("Jean 3 : 16"), full-width colon and zero-width characters are folded; plural "versets"/"verses" are accepted as the keyword.
7. **Overlay legibility.** The second language is the same size, family and colour as the first and stays italic (the only differentiator); fullscreen caps rise (type up to 200 px, 96% x 94% of the frame, no 26em measure) so a verse is readable from the back of the room. Auto-fit still shrinks long verses to fit.
8. **Dashboard.** Show refuses a reference the server's preview already answered "not found" (red field and a log line) instead of sending it to be dropped; the typing preview no longer squeezes the input (wrapping command bar).

**What breaks.** Nothing persisted. Tests that pinned the old behaviour were changed deliberately: the Groq session-wide correlation id, the two navigation fallbacks, and the fullscreen `fitLimits` caps.

**Tests.** `guarded-text-completer.test.ts`, `nearest-references.test.ts`, `sermon-replay.test.ts` (real transcripts from the log, detector to known-valid index, no network), `action-registry.test.ts` (suggestions bounds), `resolve-navigation-command.test.ts`, `groq-provider.test.ts`, `verse-motion.test.ts`.

9. **Startup model check and a dashboard indicator for the AI helpers.** `GroqTextClient.checkAvailability()` lists the models the key may use (response shape-validated, AGENTS.md section 15) and answers `ok` / `model-unavailable` / `auth`; a network error, timeout or odd body is `unknown` and changes nothing. `GuardedTextCompleter` turns a definitive answer into status `unavailable` and opens its circuit at once (no completion is spent), and reports `ok` / `paused` / `unavailable`. AppCore runs the check once at startup and broadcasts the status as an additive optional `aiHelpers` field on `status:update` (not a new action, so the public registry does not grow; AGENTS.md section 19) and restates it on every later status update while it is not `ok`. The field carries only a fixed state and reason vocabulary (`model-unavailable`, `auth`, `repeated-failures`), validated in `action-registry.ts`, never provider error text, because `status:update` also reaches viewer pages. The dashboard shows a warning banner with a fixed message per reason (English and French). Limit: a dashboard that connects after the status changed learns it from the next status update, not at connect.
10. **Announced-chapter context for a bare "verset N".** Investigating the idea showed a sharper defect than "lost context": `NavigationCommandDetector` reads "Dans Esaïe 4, le verset 8" as only a bare `goto-bare-verse 8`, which `resolveNavigationCommand` resolved against the last DISPLAYED verse. In the live log that was Isaiah 4 (so it was a harmless no-op), but with John 3 on screen it would have displayed John 3:8, a verse nobody asked for. `extractAnnouncedChapter` (pure, `detector/announced-context.ts`) finds a catalog book plus an in-range chapter number in the utterance, with no verse attached; AppCore keeps it for 60 s (bounded), uses it as the position for a bare `goto-bare-verse` only, and drops it whenever a verse is shown or cleared. A bare verse resolved from this context is always an operator-only pending suggestion, even in Auto mode; confirmation is required before display. Only final transcripts reach it. It is context, never a reference: everything computed from it still goes through `index.exists()` and the verse source. "nombre" counts only with an explicit chapter keyword.

11. **Anthropic startup check.** `ClaudeClient.checkAvailability()` (GET `/v1/models/{model}`, no completion spent) answers `ok` / `model-unavailable` (404) / `auth` (401, 403) / `unknown`, with the same "only a definitive answer counts" rule as item 9.
12. **Package size (measured, not guessed).** Built the Windows NSIS installer before and after: the app's own code is only 10 MB (`app.asar`); the download is dominated by Electron (376 MB unpacked, `electron.exe` alone 240 MB). The only lever that does not touch Chromium is its 55 locale files (49.6 MB unpacked) of which the en/fr UI needs 1.3 MB. `build.electronLanguages` = `["en-US", "fr"]` and `build.compression` = `"maximum"` take the installer from 117.2 MB to 108.9 MB (-8.3 MB, -7%) and the unpacked app to 329 MB. Python adds nothing to the installer: the optional offline ASR downloads an embeddable CPython on demand (section 113). NDI's native module was skipped in these builds (no NDI SDK on the build machine); the section 62 browser-source fallback applies.
13. **No Electron menu bar.** The default File / Edit / View / Window bar is removed on Windows and Linux (`Menu.setApplicationMenu(null)`, plus `autoHideMenuBar` on the dashboard window); macOS keeps its menu because the copy/paste/quit shortcuts are wired through it. `CHURCHOVERLAY_SHOW_MENU=1` restores it for debugging. Side effect: the menu's accelerators (reload, devtools) are gone on Windows and Linux in normal use.

14. **Offline Python tools (`tools/`, not shipped).** Six standard-library-first utilities that work from a service's JSONL log and recorded audio: `alias_miner.py` (mis-heard book names from `correction.candidate` events), `log_to_replay.py` (real transcripts to replay-test rows, using the built detector), `asr_bakeoff.py` (WER, CER and a separate number recall), `vad_eval.py` (a port of the silence gate, speech recall per threshold, optional Silero), `quote_tuner.py` (grid search of the quotation matcher against LSG text with the built matcher), `service_report.py` (latency percentiles, gate metrics, near-misses, AI trouble). They read the alias tables and catalog from the TypeScript source, never edit the app, and are not in electron-builder's `files` whitelist. `tools/tests` (28 tests) pass. First measurement (`quote_tuner`, 200 verses, 205 negatives, synthetic noise): shingle 4 / minRuns 3 / minCoverage 0.25 reached 84.8% recall against 72.0% for the current defaults, with 0 false positives and 0 wrong verses on both. NOT adopted: the noise model is synthetic and the negatives are few, so the defaults stay until real-service negatives (`--negatives`) agree.
15. **Correction memory, groundwork only (section 141 is not written yet).** Built and tested but not wired to AppCore, the WebSocket or the dashboard: `alias-proposal.ts` (propose which word was mis-heard for a book, and re-validate any word), `learned-aliases.ts` (a bounded, validated set of operator-approved words with a hardened file parser) and an optional `RegexDetector({ learnedAliases })` that honours them in explicit forms only (a colon or "verset"/"chapitre"), never in the bare "word N M" form and never over a real catalog book. Nothing uses it yet, so behaviour is unchanged. Still to do: the operator-only protocol (approve / forget / list commands and a `correction:update` event), the file-backed store in the desktop process, the dashboard UI, and the architecture note.

**Not done.** The correction memory wiring above; a one-click pre-service self-test (there is no existing one: the header's "Vérifier" is the review-before-showing mode); browser layout regression tests. Verified by looking: the menu bar is gone in the packaged app, and the overlay shows both languages at the same size with the English in italic (real AppCore, real overlay page, Chromium). Not verified: OBS itself, and a packaged-installer run on another machine.

## 142. Production Audit Fixes, Bible Browser and Noise Modes (Phase 2 maintenance, owner request, 2026-11-11)

Owner-reported production problems, fixed by one audit round and one review-driven fix round. Per-area working notes (root causes with file and line, test lists, unverified items) are in `audit-notes/` (`verse-detection.md`, `asr-mic.md`, `overlay.md`, `dashboard.md`, `bible-browser.md`, `ai-features.md`). Section 141 stays reserved for the correction-memory wiring named in section 140 item 15.

**Scope change approved by the owner in chat:** an operator Bible browser (reading and word search, section 142.4). It adds no Bible dataset and no new translation: it reads through the existing `VerseSource` chain and the bundled Louis Segond 1910 data (sections 77 and 98). AGENTS.md section 4's other locks are unchanged.

**142.1 Verses that appeared by themselves (section 15 guard unchanged).** Two causes were reproduced with failing tests first. (a) The ASR can cut a spoken number between two finals ("John 11 verse 1" then "2"); the first final displayed John 11:1 at once. (b) `goto-chapter` ("Turn to John 11", "Jean 3 on voit") was resolved to verse 1 and shown. Fixes: a **settle window** (`referenceSettleMs`, default 1000 ms, 0 disables) holds a detection whose trailing number could still grow (checked against `KnownValidVerseIndex`) and merges only a following final that is a bare number (digits and punctuation, nothing else; "3 things I want to say" never merges). A chapter-only mention is now a pending suggestion, never auto-shown; it sets the announced chapter so a following bare "verse 12" is resolved against that chapter and is also offered as a pending suggestion, never auto-shown without confirmation. A held detection discarded by Clear, an override, a navigation or stop logs `verse.settle-dropped`. The bare "word N M" form is rejected when a unit, month, time or common prose word (dit, says, nous, they) follows. Cost: a verse that can still grow and is the last thing said (John 3:5) appears about 1 s later. Not changed: a spoken-word split ("verset un" then "deux") is not merged; a bare compact form with a common-word book ("Mark 3 16") still auto-shows.

**142.2 Transcription languages and noise (sections 86, 95, 97, 99, 113, 138, 139).** Transcription is restricted to French and English. Groq now requests `verbose_json` and honours the sticky `LanguageLock`; a label that is not fr/en is judged by the text (kept unless it reads as Spanish or Portuguese, then retried once with the lock or French). Deepgram language labels are normalised by primary subtag (`en-US`, `fr-CA`) and a transcript is judged only on 4 or more alphabetic words, never on numbers and book names. After 5 consecutive language drops a safety valve warns and lets text through. `transcript-screen.ts` is the single text screen for every engine: credits, music symbols, non-Latin script, repetition and implausible word mix are removed or dropped (the offending span is cut and the rest re-screened, so "♪ ouvrez Jean 3:16" still yields Jean 3:16), names are not counted as unknown words in normal and noisy mode. `segment-quality.ts` has per-mode thresholds and a low-confidence floor that spares segments with a digit, a book word or a navigation word. **Noise mode** (`NoiseMode` normal / noisy / tongues, operator command `asr:noise-mode`, persisted, reported in `mic:health`) tightens these rules; tongues is the strictest and may drop a name-heavy real sentence (a sentence missed, not a wrong one shown). `SilenceGate` has a robust option: speech-band (300-3400 Hz) level against an adaptive noise floor, a calibrated base that relaxes after loud pre-service music, a floor that rises only on steady noise (not on continuous speech), and non-finite input guards. `AdaptiveGain` caps a frame's gain by its own peak. **Visibility:** `mic:health` carries the effective gate threshold, the noise floor, drops per minute by reason and warnings (`no-transcripts` after 30 s of forwarded audio, `gate-closed-loud` after 20 s, `language-guard-bypassed`); every drop is counted in one `DropLedger` and logged at info, rate-limited. Not verified: real church audio (all thresholds are reasoned on synthetic signals), live Groq `verbose_json` and Deepgram per-word language fields. Tongues rendered as real French or English words cannot be detected. Browser AGC and noise suppression in `getUserMedia` are unchanged pending a listening test.

**142.3 Overlay (section 110, 133, 140 item 7).** The fit is relative to the frame: fullscreen up to 95% x 92% of the frame and a font up to 30% of the frame height, lower-third up to 11% of the frame height, found by a single synchronous binary search (no flicker), refit on resize and when fonts load. Decorative glows no longer inflate the measured height. If the last-resort fit reaches its minimum font size, the verse card is marked `data-fit-limited="true"`; the existing scale fallback still prevents overflow, but this is an indicator rather than a readability guarantee for arbitrarily long text. A WebSocket outage clears every local content channel after 20 seconds; a faster reconnect preserves the current frame while the server sends the authoritative show-or-clear state for each channel to that viewer. Language drives typography, not the primary or secondary slot: English is italic and French upright, for both text blocks and the reference parts, with the same family, weight, size and animation. Verified in Chromium (1920x1080, 1280x720, portrait, 480x270, all 15 card designs); not verified in OBS itself, in NDI output or in the dashboard preview iframe. Instrument Sans has no italic face, so English in the sans designs is a synthetic slant.

**142.4 Operator Bible browser.** A "Bible" view in the dashboard (Ctrl+7): books, chapter grid and verse reader (French or English book names per UI language), previous and next verse and chapter, and word search. Browse mode changes nothing on screen until the operator presses Show; Live mode puts every step on screen. New operator-only commands `bible:chapter`, `bible:search`, `verse:navigate` and results `bible:chapter-result`, `bible:search-result`, `verse:navigate-result` (operator broadcast only; payloads bounded; single-flight with the newest request winning). Chapter requests are validated against the catalog and `KnownValidVerseIndex` before any source call, results go through the existing cache, negative cache and circuit breaker, a malformed browser answer never trips the breaker that live display shares, and a partial chapter reports its `missing` verses. Word search is French only (an in-memory inverted index over the shipped LSG data, built in time slices on the first search rather than at startup); English words are found only in chapters already opened this session. Showing a verse is an ordinary `verse:override`. Not done: multi-verse display (a shift-click range is only highlighted), the phone remote does not get these commands.

**142.5 AI helpers (sections 93, 121, 123-126).** Four causes of "the AI features do not work": the Anthropic key could only be entered at first-run setup (now a Save, Remove and Test connection card; the renderer can set the key but never read it); the free Groq model is a reasoning model whose hidden reasoning used the whole token budget so every helper got an empty answer (`reasoning_effort` low and token headroom, sent only for gpt-oss models); no operator-visible status (a status line now distinguishes needs key, key refused, model unavailable, rate limited, paused); and the sermon-notes generator had no timeout covering the body read and could blank the notes panel on an empty answer (the timer now spans the body, an empty answer is a failure that keeps the previous notes and retries the text). A replace-only Groq key field was added. The Anthropic default model id was NOT changed and could not be confirmed; a retired id shows as "model not available" in the status line. Guard rails unchanged: AI output is only ever a pending suggestion validated through `KnownValidVerseIndex`. Nothing here was run against a live key.

**142.6 Dashboard.** The live view no longer overlaps at 1366x768 with the Activity drawer open, the Activity card is no longer clipped, the event log no longer records every status update and keystroke preview (it shows detail per entry, keeps 200 lines and is size-bounded), and an unparsable manual reference shows an inline hint with examples in both languages. Checked against a mock Electron bridge, not in real Electron. Not done: the broader visual polish pass and a full performance audit of `dashboard.js`.

**What breaks.** Nothing persisted. A bare chapter mention and a bare compact reference followed by prose words are no longer shown automatically (the operator confirms or says "verset"). Tests that pinned old behaviour were changed deliberately.

**Tests.** About 170 tests added (settle and detector, transcript screen, gate and gain on synthetic audio, providers' language handling, Bible browser service, payloads and renderer logic, AI mocked HTTP, overlay fit and language rules). `npm test` is 1566 passing, 3 skipped; three timing-based tests (WebSocket heartbeat, local-whisper overload, settle window) can fail intermittently under a heavily loaded machine, and the WebSocket heartbeat test also failed once in four runs on the code before this section.
## 143. Full-Audit Fix Rounds: Resilience, Display Safety, Config Recovery (Phase 2 maintenance, owner request, 2026-11-13)

A read-only whole-app audit (seven specialist reviews; reports in `audit-notes/full-audit/`, summary and score in `REPORT.md`) found no Critical or High security issue but six operational blockers: the app could fail without telling the operator and left no log. Fix notes per area are in `audit-notes/fixes/`. No scope change. This section supersedes the statements it names.

**143.1 Logs and crash handling (commit `2b222f1`).** The desktop app now writes a rotating JSONL log to `userData/logs/churchoverlay.log` (5 files of 5 MB, secrets redacted, write failures counted, never thrown) and keeps the last 500 lines in memory; the dashboard has an "Open logs folder" action and the diagnostics export includes the recent log. This replaces the "rotating logs" comment that was never implemented. The main process handles `uncaughtException` and `unhandledRejection` (logged with the stack, shown as a non-blocking dashboard notice, rate-limited, fatal only before a window exists). The dashboard window reloads after `render-process-gone` or `did-fail-load` (at most 3 times per 2 minutes) and has background throttling off. A missing safeStorage shows a dialog before quitting; `before-quit` awaits shutdown for at most 5 s.

**143.2 Microphone loss.** Renderer: `mic-capture-guard.js` classifies capture errors (denied, not found, in use, overconstrained, other), watches track `ended`/`mute`, `devicechange` and AudioContext state, and shows "live" only while frames flow (no frame for 3 s is "no-frames"); it re-acquires the device up to 5 times with backoff. Server: `mic-audio-watchdog.ts` reports `mic:health` state `no-audio` after 4 s without frames while the mic is on and counts a dropout. A failed `mic:start` reverts server state and sends operator-only `mic:start-failed`; `mic:start` while running is a no-op (no gate recalibration on a dashboard reconnect); `asr.start`/`stop` are bounded to 20 s.

**143.3 ASR failover.** `FailoverProvider` has one in-flight activation, an outage state with 2 s to 60 s backoff, and reports a dead secondary once (it retried on every audio frame before). Groq 401/403 is a `key-refused` state that triggers failover; 5xx chunks are requeued with bounded backoff; every discarded chunk is counted in the `DropLedger`. Deepgram reconnects when it is the last provider in the chain. The local fallback engine uses half the cores (2 to 8). This amends sections 86, 95 and 119.

**143.4 Display safety.** Display-mode voice commands match only when the whole utterance is a short imperative ("passe en français", "switch to French"); prose such as "il parle en français" no longer switches and persists the mode. A bare compact reference ("Jean 5 6") is always a pending suggestion, in auto and review mode; explicit forms are unchanged. This completes the item left open in section 142.1. Lookup tables keyed by transcribed text are null-prototype, and the transcript handler is wrapped in try/catch ("constructor 3:16" used to throw). A verse whose lookup fails sends operator-only `verse:lookup-failed` (reason `unavailable`, `not-found`, `invalid` or `superseded`) and the dashboard shows a "Bible source degraded" indicator. An override superseded by a later detection is reported instead of dropped silently. A rundown verse scene the operator cleared stays cleared when the overlay reconnects.

**143.5 Viewer role (amends section 30 and SECURITY.md).** The server enforces an allow-list of events a viewer token may receive (`VIEWER_OUTBOUND_EVENTS`). Transcripts, translations, near-misses and pending verses go to operators only. Viewers no longer receive `rundown:state`.

**143.6 Configuration (amends section 139's downgrade note).** An invalid or unknown optional or enum field falls back to its default with a warning; one undecryptable key no longer discards the other keys or the file (the encrypted value is kept until re-entered). The file carries `schemaVersion`; a newer file loads tolerantly and is backed up once before its first rewrite. An unparseable file is kept aside and `config.json.bak` is tried before giving up. Loads are serialised with saves. `get-startup-status` returns `configRecovered` and the dashboard shows a banner. `set-custom-bible-api-url` changes the English source in place on the instance AppCore holds (it used to create an orphan, after which the live language toggles stopped working). `startServices` and `shutdown` are serialised and the shutdown flush is best-effort.

**143.7 Completed afterwards on `main` (pull requests #73 and #74 and later commits, by a second contributor; summarised from the commits, verified here by build and tests only).** French verse source fetch timeout and a circuit-breaker probe that always clears; word-search index built on first search instead of at startup; overlay disconnect fail-safe and resync of all content kinds; contrast-safe announcement, definition and outline text with a contrast test; pending-verse Dismiss, age and a Ctrl+Enter guard, on the dashboard and the phone remote; confirmations before replacing a key or loading a rundown; brand-accent contrast clamp; French and English on the stage and live pages; deterministic timers in the heartbeat, settle and local-whisper tests plus a heartbeat fix so a client with a queued pong is not dropped; broader Bible vocabulary hints and cross-book spelling variants for recognition. Dependencies moved to Electron 45 and ESLint 10.

**What breaks.** Viewers receive fewer events (143.5). Chapter-only mentions, bare compact references and prose containing "en français" no longer change the screen by themselves. Tests that pinned the old behaviour were changed deliberately.

**Tests.** `npm test` on `92b8275`: 1709 tests, 1706 passing, 3 skipped, in three consecutive clean runs; `npm test` now uses `--test-concurrency=2` and the release workflow runs lint.

**Not verified.** Real Electron (the dashboard was exercised against a mock bridge only), a real microphone unplug or sleep/wake, real church audio, live Groq, Deepgram and Anthropic keys, OBS and NDI. **Not done:** an app-version handshake so already-open overlay and remote pages reload after an upgrade; installer signing and release-pipeline hardening (audit S-02); cleartext phone remote and token rotation (S-04); a supersession index for this document.
## 144. Accuracy and Performance Pass: Spoken-Conjunction Detection, Verse-Cache Warming, Request Coalescing (Phase 2 maintenance, owner request, 2026-11-15)

An owner-requested accuracy and performance round over the detection, transcript post-processing and verse-resolution paths. No scope change; every boundary (detector/verse-source/WS, section 5) is unchanged. Measured before and after per AGENTS.md section 34, with a new colocated benchmark harness (`apps/server/detector/detection-path.bench.ts`, run like the audio one: `npm run build`, then `node dist/apps/server/detector/detection-path.bench.js`).

**144.1 The spoken conjunction between the two numbers ("et"/"and").** Found by dry-running the pipeline with natural phrasing: "First Samuel chapter sixteen and verse seven" normalized correctly to "1 Samuel chapter 16 and verse 7" and then matched nothing — every reference pattern required the verse keyword to follow the chapter number directly. A preacher saying "Jean 3 et verset 16", "John 3 and verse 16", "chapter 3 and verse 5" or the French "chapitre 3 et verset 16" lost the verse entirely (or, for navigation, got a chapter jump instead of the verse, because `GOTO_CHAPTER_PATTERN`'s trailing exclusion did not know the conjunction either). The conjunction is now an optional slot BETWEEN the two numbers in `SPOKEN_REFERENCE_PATTERN`, `SPOKEN_REFERENCE_DOUBLE_KEYWORD_PATTERN`, `BOOK_CHAPTER_VERSE_PATTERN` and `BARE_CHAPTER_VERSE_PATTERN`, and the three guard lookaheads/lookbehinds (`GOTO_CHAPTER_PATTERN`, `BOOK_BARE_CHAPTER_PATTERN`, `BARE_VERSE_PATTERN`) know it too — without those, one utterance would again race two commands (goto-chapter plus goto-verse). The slot only exists where a reference keyword anchors the reading, so enumeration ("Jean 3 et 16 personnes") still matches nothing; the keyword-less compact form deliberately does not grow a conjunction. Detection outputs for previously-matching phrasings are unchanged.

**144.2 Bible-term boundaries (transcript display).** `normalizeBibleTerms()` used ASCII `\b`, which sees no boundary before "é" — "l'évangile de Jean" never capitalized "Évangile" (both the space and the apostrophe are non-word characters to `\b`). Unicode letter/digit lookarounds replace it (the same fix the detector's own patterns got); compounds like "archévangile" are still refused, plurals untouched. Its seven patterns are also compiled once at module level instead of once per transcript (partials included): 3.5 → 0.3 µs/transcript on the benchmark.

**144.3 Verse-cache warming from chapter-capable sources.** `resolveVerseDetailed()`'s miss path, when the source is chapter-capable (`getChapter`, the same Partial-cast pattern `resolveChapter()` uses), now reads the chapter ONCE, serves the requested verse from it, and warms every sibling into the bounded `VerseCache` — the same rule the Bible Browser's chapter read already applied. Every current implementation answers a chapter read with a single request (GetBible and FreeApi ship whole chapters anyway and used to discard all but one verse), so a preacher reading consecutive verses of one chapter — the dominant live pattern — pays one round-trip instead of one full-chapter download PER VERSE. Measured end-to-end in dry-run: verse 1 of John 3 751 ms, verses 2 and 3 that follow 2 ms and 1 ms. Response validation is unchanged in strictness (every verse must belong and carry text; a faulty answer is a breaker failure, never shown or cached), a verse absent from a fetched chapter stays a confirmed "not found" with its valid siblings still warmed, and sources without `getChapter()` take the unchanged verse-by-verse path. `VerseCache`'s positive bound grows 500 → 1500 entries so one Psalm-119-sized warming (176 entries) cannot evict the working set (still bounded, well under a megabyte of text; negative side unchanged).

**144.4 Request coalescing (single-flight).** Concurrent identical requests used to race duplicate downloads: `GetBibleVerseSource` now keys in-flight chapter reads by translation/book/chapter, and `FreeApiSource` keys in-flight HTTP requests by URL with ONE shared, lazily-memoized body parse (a Response body can only be consumed once — memoizing the parse result still let a second caller start a second read before the first settled). Waiters share the outcome (success, 404 or failure); slots free when the request settles, so the maps stay bounded by concurrency and a failed read is retried, never remembered. Nothing is cached by this layer — the negative cache, positive cache and breaker rules are per-caller and unchanged.

**144.5 Detection hot path.** `RegexDetector.collect()` returns early when the normalized text contains no digit (every pattern needs two digit groups; the check must stay after `normalizeSpokenReferences`, which is where number words become digits — a pre-normalization check would drop "Psaume cent dix-neuf"). The per-call pattern-array allocation is hoisted to module constants. Measured on the new benchmark: mixed transcripts 23.5 → 22.2 µs/call, digit-free partials 23.5 → 18.2 µs (the spoken-form normalization dominates the remaining cost; what this removes is the pattern scans and per-match filtering). A result memoization layer was considered and deliberately rejected: the detector reads learned aliases at detect time, so caching results per text could serve a stale answer after an operator approves an alias.

**144.6 WebSocket broadcast encoding.** `broadcastWhere()` UTF-8-encodes its payload once into a Buffer instead of once per connected client (ws re-encodes every string payload at send time). The buffer is sent with `{ binary: false }`, which keeps it a TEXT frame — verified against the ws library and pinned by a new server test asserting the `isBinary` flag is false; browser pages' `JSON.parse(event.data)` and every ws client consumer are unaffected.

**What breaks.** Nothing persisted; no WS protocol change (broadcasts were and remain text frames). Phrasings with the spoken conjunction now resolve where they previously silently did nothing, and consecutive verses of a warmed chapter resolve from the cache. One test double (`ChapterStubSource`) was corrected to serve catalog-sized chapters — a 4-verse stub chapter turned every verse past 4 into a false "not found" once warming landed, which no real source does.

**Tests.** 21 tests added (conjunction detection and its negative cases, one-command navigation assertions for the exclusion lookaheads, Bible-term boundaries, verse-cache warming including not-found/failure/faulty-answer cases, single-flight on both sources including shared failure and retry, the broadcast text frame). `npm test`: 1730 tests, 1727 passing, 3 skipped (the same live-Groq/whisper environment gates), lint and typecheck clean.

**Not verified.** Live Deepgram/Groq keys (the conjunction fix and post-processing are downstream of ASR and covered by the existing provider tests), real OBS rendering, the Electron GUI. **Not done:** verse RANGES ("verses 16 to 18") remain out of scope pending a display decision; the near-miss detection that runs on partials for operator feedback was left exactly as it is (sanctioned operator feedback, not verse display).
## 145. Innovation Pass: Verse Ranges End-to-End, Concurrent Multi-Reference Resolution (Phase 2 maintenance, owner request, 2026-11-15)

An owner-requested innovation round ("more powerful performance"), built directly on section 144's warmed, coalesced verse path. No boundary moves (section 5); everything is additive to the wire shapes.

**145.1 Verse RANGES, end to end — the display decision section 144 deferred is now made.** A preacher quoting a stretch of text — "Proverbes chapitre 1, verset 5 à 7", "Proverbs chapter 1 verses 16 to 18", the dictated "Jean 3:16-18", the ASR pause "Jean 3, 16-18" — used to be truncated to the first verse, with the operator expected to press "next verse" for the rest (section 144 explicitly left ranges "out of scope pending a display decision"). The decision: a detected range shows as ONE overlay verse whose text carries every verse of the range, each prefixed with its bracketed number ("[16] ... [17] ..."), and whose reference line reads "Book C:V-E" ("Jean 3:16-18"). One utterance, one command, one show.

Mechanically: `VerseRangeDetector` (apps/server/detector/verse-range-detector.ts) mirrors RegexDetector's three shapes (double-keyword prose, single-keyword spoken, compact written) with a range tail after the START verse. The tail is ONE shared expression, `RANGE_TAIL` in its own import-free module (range-tail.ts), interpolated POSITIVELY by the range patterns and NEGATIVELY (`(?!RANGE_TAIL d)`) by all four single patterns — so a range utterance can never also fire a truncated single, the same one-utterance-one-command rule the navigation guard lookaheads apply. `RegexDetector` itself grows `detectRanges()` (delegating to a range detector that shares its learned aliases), found structurally at the composition root via `asVerseRangeDetector()`; the `VerseDetector` contract itself is unchanged. Ranges validate through the same hallucination guard (`detectValidatedRanges`): the START verse must exist, the spoken end clamps down to the last CONTIGUOUS verse the index confirms ("16 to 40" in John 3 stops at the chapter's end, Psalm 23 "1 to 9" at 6), and `MAX_RANGE_VERSES` (12) bounds one utterance so "verset 1 à 176" can neither flood the overlay with a wall of text nor turn one detection into 176 source reads. A reversed span ("28 - 5" quantity noise) never reaches validation. The compact form keeps the single detector's everyday-word and trailing-word guards ("Marc 12 14-16 personnes" stays a quantity; learned aliases never apply to a compact form). On the wire, `Verse` gained one OPTIONAL field, `verseEnd` (packages/contracts) — every existing producer and consumer is unaffected; the overlay, dashboard, phone remote and live-view reference lines append "-E" only when it is present.

**145.2 Range resolution through the guarded path — never a second, weaker way to verse text.** `resolveVerseRange()` resolves each verse of the range through the SAME `resolveVerseDetailed()` cache -> breaker -> source path as a single reference (response validation, negative caching, breaker accounting unchanged). In practice the whole range resolves from the cache after the FIRST verse pays one chapter read (the section 144.3 warming), so a six-verse spoken range costs one network round-trip — the same as one verse, which is exactly what the old truncated single cost. Display honesty: only verses that actually resolved are joined, each with its bracketed number, so a versification gap is VISIBLE ("[16] ... [18] ..."), never papered over by adjacency; the event is logged (`range-partially-resolved`). If the start verse itself fails, nothing is shown. Bilingual secondaries join only when EVERY resolved verse carries one — never half-shown. `resolveTranscriptVerses()` drops any single reference already covered by a validated range of the same transcript (merged sentences), so nothing shows twice.

**145.2.1 The two races a range utterance would have lost.** Found by dry-running the pipeline, the same way section 144's conjunction gap was found. First, the NAVIGATION detector: its keyword patterns had no idea a range tail existed, so "Proverbes chapitre 1, verset 5 à 7" produced a goto-book-chapter-verse command for verse 5 and "Jean chapitre 3 versets 16 à 18" produced a goto-CHAPTER jump — each beginning a display intent that superseded the in-flight range lookup (the utterance showed the wrong thing, or nothing). Every keyword pattern here now ends in the same (?!RANGE_TAIL d) exclusion the single patterns use; GOTO_CHAPTER_PATTERN's and BOOK_BARE_CHAPTER_PATTERN's verse-keyword exclusions also accept the PLURAL "versets"/"verses" (which previously escaped the trailing \b), and BOOK_BARE_CHAPTER_PATTERN additionally refuses a SPACE-separated second number ("Jean 3 16-18", and the compact single "Jean 3 16", mean verses — never a chapter-only goto) while KEEPING the comma-separated pause enumeration "Abacuc, 1, 2, 3," live-observed in 2026-09. Bare verse commands ("verset 16") are untouched: a bare range reusing the current position is still the documented future item, so there is nothing for a bare pattern to yield to yet. Second, the transcript ASSEMBLER routed a range line into the fragment window (its currentHasReference check only asked the single detector, which a range line correctly leaves empty), so the range sentence sat waiting to be merged into the next one; the check now asks the range detector too, and a range line resets the assembler like any complete reference.

**145.3 Concurrent multi-reference resolution — the sequential note superseded.** resolve-transcript-verses.ts's original "references resolve sequentially on purpose" note predated both single-flight (144.4) and cache warming (144.3). What sequentiality still cost was the one remaining case: a sentence citing references in DIFFERENT chapters ("Jean 3:16 et Psaume 23:1") paid one round-trip PER chapter. References now resolve concurrently (Promise.all), with results mapped back to input order BEFORE either the SF-03 lookup report runs or verses return — callers observe exactly the sequence the sequential version produced, only sooner. Same-chapter references coalesce into one chapter read via warming + single-flight, so concurrency adds no request amplification. The transcript gate runs once, up front, for both the single and the range path.

**What breaks.** Nothing persisted; the only wire change is the additive optional `verseEnd`. One deliberate behavior handoff: a range-tailed utterance no longer produces a truncated single (the old sermon-replay fixture asserting "Jean chapitre 3 versets 16 à 18" -> "john 3:16" now asserts nothing from the single detector, with the range detector owning the line). A range-tail also removes one marginal false positive ("... verset 5 à 7" could previously half-match a quantity sentence's tail).

**Tests.** 24 tests added (range detection FR/EN across all three shapes, "jusqu'au/jusqu'à", number-word ranges, the negative cases, guard interplay, alias/stopword rules, one-utterance-one-command; clamping, the cap, dedupe, the structural capability lookup; joined-text resolution incl. one-chapter-read proof, in-range gaps, start failure, breaker failure, partial prefix, bilingual join and half-join rules; end-to-end range shows, covered-single suppression, the concurrency proof via an overlapped-read double, capability-less and partial-transcript fallbacks). The detection-path bench gained `RegexDetector.detectRanges` and two range-bearing fixtures: detect 23.2 us/transcript (the shared range lookaheads cost ~1.0-1.4 us over section 144's 22.2), digit-free partials 18.9, detectRanges 12.5. `npm test`: 1755 tests, 1752 passing, 3 skipped (the same live-Groq/whisper environment gates), lint and typecheck clean.

**Not verified.** Real OBS rendering of a range show, live ASR keys (detection is downstream of ASR and covered by the provider tests), the Electron GUI. **Not done:** enumerated verses WITHOUT a conjunction or range tail ("versets 16, 17, 18") stay three separate readings (only the first is a reference; the rest are navigation-shaped) — a list-display decision, not a range; bare ranges reusing the current position ("verses 16 to 18" with no book) remain a navigation-detector decision, not this pass's.

## 146. Frontend Pass: the Surfaces Catch Up (Phase 2 maintenance, owner request, 2026-11-15)

An owner-requested frontend round ("work on the frontend too"), after sections 144-145 improved the detection and resolution path behind the surfaces. No boundary moves (section 5); the only wire change is additive: the OPERATOR's typed reference may carry an optional `verseEnd`. A full-surface audit (dashboard, OBS overlay, live view, phone remote, stage monitor) found the gaps below; every fix lives in the surfaces' own no-build-step JS, guarded or unit-tested in the established style.

**146.1 The operator can now type a RANGE — the manual twin of section 145's spoken ranges.** Range DETECTION was complete, but the dashboard's typed-reference box still accepted only single verses, so the one person who knows best what should be on screen could not show "Jean 3:16-18" without saying it aloud. The typed-reference parser moved out of dashboard.js into its own unit-tested globalThis module (`parse-reference.js`, the `mic-capture-guard.js` pattern) and accepts a range tail: "Jean 3:16-18", "jn 3 16 18" (quick entry's fourth token), en/em dashes, spaces around the dash; a REVERSED tail is rejected to the format hint, an EQUAL tail is the plain single verse. `verse:override` and `verse:preview` carry the optional end as `TypedVerseReference` (contracts; the registry validator accepts a number, rejects anything else). AppCore's `operatorTypedRange()` applies the SAME guards as `detectValidatedRanges` — the start verse must exist in the known-valid index, the end clamps down to the last CONTIGUOUS verse it confirms, `MAX_RANGE_VERSES` (12) caps the span, and a malformed or reversed end degrades to the single verse rather than becoming an error the operator must decode — then `resolveVerseRange()` resolves it and ONE verse:show goes out, exactly like a detected range. The typing box's live preview resolves a typed range to the JOINED verse, so the operator sees exactly what Show will display. The dashboard also remembers a shown range WHOLE: recent-verse chips keep `verseEnd` (recalling "Jean 3:16-18" re-shows the range, not verse 16 alone — the old `lastShownReference`/chip payload silently truncated it), and Alt+Right after a range continues at its END (verse 19, not 17 — the middle of the range already on screen); Alt+Left still steps back from the range's first verse.

**146.2 Drift between the surfaces, found by the audit, fixed and guarded.** Six concrete defects: (1) the dashboard's French-translation list predated the Darby toggle and omitted `darby`, so a Darby verse showed "John 3:16" in the pending banner, tally chip and recent chips while the overlay read "Jean 3:16" — the list is now the same named `FRENCH_TRANSLATIONS` constant the overlay and remote already use; (2) the stage monitor's `formatReference` truncated a range's reference to its start verse ("John 3:16" on the preacher's screen while the congregation read "Jean 3:16-18") — it now appends the same -E suffix every other surface renders; (3) the live view was the one surface without the bounded backoff-aware reconnect (a fixed 2.5 s retry, socket errors swallowed) — it now backs off 1s->30s like the others, resets the attempt counter on a successful open, and logs the error; (4) the phone remote's prepared-verse list had its own silent copy of `fireVerse` that dropped an unparseable reference with no toast and never armed the verse ack — one module-scope `fireVerse` now serves quick-fire, presets and the prepared list alike; (5) a non-OK service-pack response (expired token, server error) reset the remote's button as if nothing had happened — the failure is now reported the way network exceptions already were; (6) the OBS overlay's `verse:show` handler had no payload guard, so a malformed payload would throw inside the message listener and kill the media/announcement/outline handling behind it — it now ignores the payload and stays on the last good verse, the same guard remote.js and the dashboard already had. Two parity guards lock the no-build-step copies against the next drift: `reference-parity.test.ts` (FRENCH_TRANSLATIONS and FRENCH_BOOK_NAMES equal across dashboard/overlay/remote) and `fonts-parity.test.ts` (the five font directories byte-identical).

**What breaks.** Nothing persisted; the only wire change is the optional `verseEnd` on verse:override/verse:preview (rejected for non-numeric values, ignored-and-degraded when semantically unusable). The `reference.formatHint` string changed in both languages to mention ranges. A typed "Book C:V-E" that previously FAILED to parse now shows a verse — that is the feature. The stage monitor and live view render a range's reference with the -E suffix; their reference lines still use English book names (only the overlay/dashboard/remote carry the French table) — recorded as future work with the shared-module decision it needs.

**Tests.** 11 tests added (the typed-reference parser's full contract including the pre-146 singles and the rejected/reversed tails; registry acceptance of a numeric `verseEnd` and rejection of anything else; the AppCore range-override broadcast proving ONE joined verse:show with bracketed numbers through the guarded path; the clamp/cap proof through verse:preview — "john 3:30-99" clamps to the chapter's real end, "psalm 119:1-176" caps at 12; the two parity guards). `npm test`: 1766 tests, 1763 passing, 3 skipped (the same live-Groq/whisper environment gates), lint and typecheck clean.

**Not verified.** Real OBS rendering, the Electron GUI, a live phone remote (all surfaces exercised through their unit/source guards only). **Not done:** French book names on the stage monitor and live view reference lines (needs the shared-module decision — five copies of the table is where drift came from); the dashboard's dead `.canvas-snap-guide` CSS and the fragile `:has([style*="flex"])` queue-card selector; the always-on 5 s latency poll while the window is hidden; the stale `apps/overlay/dev-preview/dashboard.js` copy. All recorded for a later pass.

## 147. Animated Worship Backgrounds (Phase 2 maintenance, owner request, 2026-11-16)

An owner-requested continuation of the frontend pass: "some animated background for overlay like fire flame ... some christian animation background for the overlay card". The overlay style (section 110) already carried palette, card design, transition and brand; what played BEHIND the card was only the opt-in `?background=nature` video loop — a URL the operator had to hand-craft into the OBS browser source, unknown to the dashboard and to `overlay:style`. This section makes the background a first-class, operator-selectable part of the style, and adds five pure-CSS animated worship scenes beside the video.

**147.1 The background is a style field, chosen in the dashboard, validated like everything else.** `OverlayStyleSettings` gains `background: OverlayBackground` from a closed contract enum (`OVERLAY_BACKGROUNDS`): `none` (the classic palette gradient, the default and the value every pre-147 setting normalizes to), `nature` (the existing local video loop, now operator-selectable — the `?background=nature` URL parameter keeps working so existing OBS sources are untouched), and five scenes: `pentecost-fire`, `winepress`, `glory-rays`, `living-water`, `heavenly-clouds`. The server's normalizer accepts the closed list and repairs anything else to `none` (same oneOf pattern as card and transition); the strict `isOverlayStylePayload` check requires the field, which is safe because `overlay:style` is a server-only EVENT (section 110.4, `allowedSenders: []`) — the only broadcaster is the server itself. The dashboard's Overlay view grows an "Animated background" picker built from the meta catalog (`backgrounds` joined `get-overlay-style-meta`), and `overlay-settings.js`'s `settingsFrom` carries `background` through — the one place a forgotten field would have silently reset the operator's choice on every unrelated overlay edit. The design gallery previews any scene through a generalized `__setGalleryBackground` hook (the old `__setGalleryNatureBackground` remains as a wrapper), and its scene select grew the five options.

**147.2 The resolver: three sources, most specific wins.** overlay.js resolves ONE effective background from the design gallery's override, then the operator's `overlay:style` choice, then the legacy URL parameter. A scene applies as `html[data-scene="<id>"]` (the attribute is set only with a closed-list id); nature keeps the whole existing video state machine (`nature-background` classes, local-source origin check, ready/fallback marking) driven by the same resolver, so the video and the scenes can never be active at once and every pre-existing behavior is preserved. `applyOverlayStyle` re-runs the resolver on every style broadcast.

**147.3 The scenes themselves: pure CSS, one GPU contract, and a living paint layer.** Each scene is a `.scene` layer inside `#scene-backdrop` (z-index 0, beside the nature plate): a static base gradient plus a cast of animated elements — five teardrop flame tongues with white-hot cores over a coal bed and bloom glow, an 18-spark ember storm with mid-flight sway, and a heat-haze band (Pentecost); a turbulence-warped juice surface with must drops dripping into the pool, rings spreading where they land, and rotating tumbling grapes (winepress); a slow conic fan of light turning above the frame, six swaying beams, falling dust motes and a breathing glow (glory rays); a turbulence-warped water surface under rolling baptismal bands, sliding light glints and rising bubbles (living water); and dawn clouds at seven depths under two sweeping light shafts (heavenly clouds). Two kinds of motion coexist under one contract. The cast animates ONLY `transform` and `opacity` per `@keyframes scene-*` — GPU-compositable in OBS, enforced by a source guard (blur, gradients and blend modes exist only as static paint). On top of that, two animated SVG filters — `#scene-fire-warp` and `#scene-liquid-warp`, `feTurbulence` + `feDisplacementMap` with SMIL-morphed `baseFrequency` — displace the fire and liquid layers every frame, which is what makes the flames LICK and the surfaces roll instead of pulse; they are paint-time effects, not composited transforms, so a second guard pins them to the `prefers-reduced-motion: no-preference` block: under reduced motion the filters are never attached, every CSS animation stops, and each scene freezes into its static gradient — the same fallback contract as the nature video. Exactly one scene is ever `display: block` (the others cost nothing). Legibility is layered, not left to chance: each scene carries its own scrim, and the fullscreen verse gradient becomes a LIGHT translucent veil over scenes (`html[data-scene] #verse.fullscreen`, 0.18→0.42 — lighter than the bright nature video's 0.34→0.58); an opaque fullscreen gradient would have hidden the scenes completely, which the first rendering pass caught. The palette's card and the contrast gate keep their role above all of it.

**What breaks.** Persisted settings gain the field on the next write; stored settings without it normalize to `none`, so nothing visual changes until the operator picks a background. The wire's `overlay:style` payload now carries `background` — server-broadcast only, so no client sender exists to break. The gallery's page-backdrop select reuses its old values for stage/bright/none and gains the scenes (transparent page behind the overlay's own scene). The old `?background=nature` URL keeps working with its original meaning.

**Tests.** 8 tests added (background normalization: defaults, closed-list acceptance, repair-to-none, legacy stored settings, strict payload acceptance/rejection/missing-field; and the parity guards: overlay.js's own BACKGROUNDS list equals the contract, every scene has a display rule and DOM markup with no orphan rules, every background has English and French names, the dashboard builds the picker from meta and carries `background` through settingsFrom, the reduced-motion freeze exists, the gallery previews every scene through the validated hook, and the keyframes GPU contract). Scenes were additionally rendered headlessly (Chromium via Playwright against the gallery's fake-socket page) in fullscreen and lower-third layouts, and the nature state machine was exercised for the URL parameter, the gallery override and the scene-over-URL precedence. `npm test`: 1774 tests, 1771 passing, 3 skipped (the same live-Groq/whisper environment gates), lint and typecheck clean.

**Not verified.** Real OBS rendering, the Electron GUI, and the scenes against every palette at runtime (the contrast gate is unchanged and computed against the card, not the backdrop). **Not done:** per-scene palette pairing suggestions in the dashboard (a scene can look moody under a light palette — the operator sees the live preview); a liturgical-year auto-rotation; scene motion intensity control. All recorded for a later pass.
**147.4 Filmed backgrounds, intensity and veil, no blur (owner request, 2026-12-13).** The owner found the CSS scenes "not realistic" and asked for real footage: discreet moving images that never pull the eye from the verse (flames, a mountain, light coming closer, pressed grapes and other biblical images). Fifteen Pexels clips were chosen with him and are added as `film-*` ids in a second closed list, `OVERLAY_FILM_BACKGROUNDS` (`OVERLAY_BACKGROUNDS` is now `none`, `nature`, the five scenes, then the films): `film-burning-bush`, `film-light-rays`, `film-misty-mountain`, `film-starry-sky`, `film-bokeh-lights`, `film-dawn-mist`, `film-calm-sea`, `film-bread-wine`, `film-pentecost-flames`, `film-grapes`, `film-shepherd`, `film-wheat-harvest`, `film-oil-lamp`, `film-doves`, `film-cross-sunset`. A film reuses the nature video element and its state machine, generalized: overlay.js builds the file name `backgrounds/<id>.mp4` only from the validated id, refuses any source that is not same-origin or `file:` (`isLocal`), and guards its `playing`/`error` handlers against a late event from the previous file. The `nature-background` class now means "the video layer is on" for both nature and films, so the readability veil and the no-blur rules apply to both. Under `prefers-reduced-motion: reduce` a film is unloaded and its local still `backgrounds/<id>.jpg` is shown as the video's poster (class `film-still`; nothing decodes); nature keeps its painted fallback. A missing file falls back exactly as nature always has.

Two new style fields drive how much of any background shows: `backgroundIntensity` (0.2 to 1, default 0.85, the opacity of the video or the scene layer) and `backgroundVeil` (0 to 0.8, default 0.3, the darkness of the scrim and of the fullscreen verse veil). The normalizer clamps both and rounds to hundredths (so slider float noise cannot churn revisions); older stored settings get the defaults; overlay.js clamps them again and applies them as the CSS variables `--bg-intensity` and `--bg-veil`, which only change opacity and colour, so OBS still composites without repainting. The dashboard shows two sliders under the background picker (disabled while the background is "none") and `settingsFrom` carries both fields through. Dropping the frosted-glass blur over any background (commit "no frosted-glass blur over animated backgrounds") is part of this pass: the owner said the blur "spoils the beauty"; legibility comes from the veil plus a deeper text shadow.

The footage is encoded by `scripts/encode-film-backgrounds.mjs` (ffmpeg; 1280x720, 25 fps, H.264 CRF 30 capped at 900 kb/s, no audio, at most 16 s, plus the still), from downloads named by Pexels id. Credits are in `apps/overlay/public/backgrounds/README.md` and `THIRD_PARTY_NOTICES.md`. **Tests:** normalization of the new ids and of intensity/veil (defaults, clamping, rounding, legacy settings, strict payload), and source guards: films load only `backgrounds/<id>.mp4` through `isLocal`, freeze to their still, intensity and veil are CSS variables, no card blurs over a background, the dashboard carries both fields, the gallery previews every film, and the encoding script maps exactly the contract's ids. Rendered headlessly in Electron with stand-in clips, including reduced motion. **Not verified:** real OBS on Windows with the final encoded files. **Not done:** removing the five CSS scenes (kept until the owner decides).

**147.5 The drawn CSS scenes are removed (owner request, 2026-12-13).** Once the filmed backgrounds were merged, the owner asked for the five drawn scenes to be deleted completely ("supprime-les totalement"). `OVERLAY_SCENE_BACKGROUNDS` and its type are gone, so `OVERLAY_BACKGROUNDS` is now `none`, `nature`, then the fifteen films. Removed with them: overlay.js's `data-scene` attribute and the scene ids in its own list, every `#scene-backdrop` style, `@keyframes scene-*`, the two SVG turbulence filters and the scene markup in the overlay page, the scene veil and no-blur selectors (the `nature-background` ones stay and still cover films), the ten en/fr labels, and the gallery's scene options. The dashboard picker is built from the meta catalog, so the five buttons disappear with no change to the settings screen. Sections 147.1 to 147.3 above describe the scenes as they were. **What breaks:** a stored setting that still names a scene normalizes to `none` (the classic gradient) on load, and a payload carrying a scene id is now rejected; the operator picks a film again. **Tests:** a source guard checks that the contract equals `none`, `nature` and the films, and that no scene id, `data-scene`, `#scene-backdrop`, scene keyframe or warp filter is left in the page, the script, the translations or the gallery; the normalizer test checks the five old ids fall back to `none`. The scene-only guards (display rules, reduced-motion freeze of the scenes, keyframe GPU contract, warp filters) were removed with the code they checked.

## 148. Security Hardening Pass: Token Rotation, Handshake Rate Limits, Log Masking, Pinned Release Chain (S-02/S-03/S-04/S-09, owner request, 2026-11-16)

The audit's four P0 security items closed in one pass: a captured remote token or a flooded handshake no longer means losing the overlay mid-service, and the release chain no longer trusts moving tags. No boundary moves (section 5); the wire protocol is unchanged — the only protocol-adjacent change is behavioral (a rotated token revokes the sessions holding it), and every threshold is a documented constant, not a magic number in a handler.

**148.1 Live token rotation and revocation (S-04).** `ChurchOverlayWsServer.setTokens()` (apps/server/ws/server.ts) swaps the accepted tokens without restarting anything: each token that CHANGED terminates exactly the sessions authenticated with the OLD one (reported through `onRejected`, never silent) and leaves the other role untouched — a no-op rotation revokes nothing. The new `rotate-token` IPC handler (apps/desktop/main) persists the fresh token and its generation date through `ConfigStore.update` (atomic, on the save queue), swaps the running server, rebuilds both token-bearing URLs (the OBS overlay link and the phone-remote link) from the live values without tearing down a listener, and reloads the NDI window when the viewer token rotated (that page would otherwise reconnect forever with the dead token). The dashboard grows per-token Rotate buttons (OBS panel = viewer token, Phone Remote panel = operator token) with an explicit confirm that spells out the consequence — every link already handed out stops working — plus token-age lines with a 7-day stale alert (`operatorTokenGeneratedAt`/`viewerTokenGeneratedAt`, absent on pre-existing configs, never guessed). Two session-liveness fixes make rotation survivable by its own author: the dashboard's WS reconnect re-reads the live connection info instead of retrying with the captured token (a rotation would otherwise brick the dashboard's own session until restart), and the phone-remote link the operator re-copies always reflects the current tokens. The FIRST `allowPhoneRemote` activation (either entry point — setup checkbox or dashboard toggle) now shows an explicit trusted-network warning whose acknowledgment persists (`allowPhoneRemoteWarningAck`); the main process also records it at enable time so both entry points converge, and the warning text is i18n-complete in EN and FR.

**148.2 Handshake and /api rate limiting, reserved operator slots (S-03).** `HandshakeRateLimiter` (apps/server/ws/handshake-rate-limiter.ts, shared `packages/shared/ip-utils.ts` for address normalization) limits the WS handshake per client address: sliding window of 10 attempts/minute, a self-inflicted 60 s ban after 3 refused attempts, bounded map (4 096 addresses, insertion-order eviction — AGENTS.md section 36), loopback exempt (the app's own pages connect from 127.0.0.1 and reconnect freely). It plugs in through `verifyClient`, the one ws hook that answers an unwanted upgrade with a real HTTP status (429 + `Retry-After`) instead of leaving the socket hanging; the offered protocols are classified by the server's constant-time comparator before admission, so role-aware capacity decisions never compare attacker-controlled strings with `===`. Viewer connections now stop at `maxConnections - reservedOperatorSlots` (default 1) — a flood of overlay/phone pages can never lock out the one client that controls the service — and an operator arriving at the FULL cap evicts the OLDEST viewer (`connectedAt` bookkeeping, bounded and deleted on close) instead of being refused; the connection backstop in `handleConnection` counts OPEN clients so a just-evicted viewer cannot block its replacement. The same discipline guards /api: `createApiRateLimiter` (apps/web/api-auth.ts, 60 req/min per address, 429 + `Retry-After`, loopback exempt) is installed BEFORE the token check and the body parser, so an anonymous flood is stopped first and an unauthenticated caller still pays nothing large. Thresholds, all in one place: handshake 10/min, ban 60 s after 3 refusals, /api 60/min, reserved operator slots 1 — each overridable (handshake `maxAttemptsPerMinute: 0` or `reservedOperatorSlots: 0` restores the old behavior), each unit-tested.

**148.3 No usable token in a printed URL (S-09).** `apps/web/redact-url.ts` masks the token in every URL the process prints — both the `#token=` fragment the pages use and the legacy `?token=` form — to a 4-character fingerprint, enough to tell two links apart, useless to authenticate with. The web mode's startup console prints masked URLs by default and says so; `CHURCHOVERLAY_PRINT_FULL_URLS=1` opts back in for a trusted console, and the real links remain available to the authenticated `/api/status` caller. The dev tools got the same discipline (`scripts/dry-run.ts`, `scripts/dev-preview.ts` — the latter used to print the OPERATOR token in full), so "paste my log into an issue" no longer hands over credentials.

**148.4 The release chain trusts commits, not tags (S-02).** Every external action in both workflows (checkout, setup-node, cache, upload/download-artifact, softprops/action-gh-release) is pinned to a FULL COMMIT SHA verified at write time with `git ls-remote <repo> refs/tags/<tag>{}`, each carrying the version it names in a comment; upgrading is a deliberate, reviewable diff. BUILD and PUBLISH are separate jobs: the build job holds only `contents: read` (checkout, tag/package.json match check, npm ci, lint, test on Windows, electron-builder, checksum generation, artifact upload), and the `release` job — the only one with `contents: write`, running solely on a version tag — downloads the artifact and publishes. Every release now ships `SHA256SUMS.txt` (GNU `sha256sum -c` compatible, generated with `Get-FileHash`) as a release asset AND inline in the release notes, so a congregation downloading the installer can verify it instead of trusting the page.

**What breaks.** Three deliberate behavior changes, each behind a flag or an explicit handoff: (1) a rotated token disconnects the sessions holding the old one — clients reconnect with the new token (the dashboard does so automatically); (2) with the default cap of 64, viewers now stop at 63 so one slot always remains for an operator (`reservedOperatorSlots: 0` restores the old first-come behavior — the raw-cap test opts out explicitly); (3) the web mode's startup console prints masked URLs by default (`CHURCHOVERLAY_PRINT_FULL_URLS=1` restores full links). Config gained three optional fields (`allowPhoneRemoteWarningAck`, `operatorTokenGeneratedAt`, `viewerTokenGeneratedAt`); a file from an older version loads unchanged, a corrupt new field degrades to its default with the standard per-field warning, and nothing is defaulted silently. No wire-protocol change: the WS handshake, message validation and viewer allow-list are byte-for-byte as before.

**Tests.** 32 tests added across the pass: config round-trip/absence/corrupt-degrade for the three S-04 fields; `setTokens` per-role revocation semantics, unchanged-token no-op, and re-admission with the new token against a REAL server; the limiter's window, ban and expiry, per-address independence, IPv4-mapped-IPv6 bucketing, loopback exemption and the hard cap on tracked addresses (including the insertion-order eviction the allowed path must enforce too); `offeredRole` classification; reserved-slot refusals and oldest-viewer eviction against a real server with the raw-cap test opting out; the /api limiter's 429 + `Retry-After`, sliding window, loopback exemption and disable switch, end to end over real HTTP. `npm test`: 1 798 tests, 1 795 passing, 3 skipped (the same live-Groq/whisper environment gates), lint and typecheck clean.

**Not verified.** A real Windows run of the rewritten release workflow (the YAML parses, the pin SHAs resolve to live commits, and the checksum generator was exercised against PowerShell semantics only by review), the Electron GUI flows end to end (rotation buttons, warning modal — exercised through their IPC handlers' contracts and the status payload), a real phone remote reconnect after rotation. **Not done:** token rotation does not yet reach the `apps/web` mode's env-pinned tokens (OPERATOR_TOKEN/VIEWER_TOKEN are process constants there — a rotation endpoint for web mode is a separate pass), the installer is not yet signed (S-07's P2 item), and the dashboard does not yet offer a bulk "revoke everything" button beyond rotating each token (the `both` kind already exists in the IPC surface for it).

## 149. P1 Quality Pass: Coverage Gate, CodeQL, Electron Fuses, Anti-Framing, Frontend Lint, First Module Split (owner request, 2026-11-16)

The audit's P1 lot, executed after the lockfile repair that restored `npm ci` (npm 10 vs npm 11 dedup of the minimatch/brace-expansion chain under the `minimatch ^11.0.1` overrides — the lock is regenerated with npm 10, the CI's version, and validated by both). No boundary moves (section 5); no runtime dependency added — `c8` and `@electron/fuses` are devDependencies only.

**149.1 The suite's quality guarantee is now enforced, not just true (P1-1).** Coverage was measured at 97.44% statements / 89.98% branches / 97.27% functions — far above the 40% floor the plan budgeted, so `test:coverage` runs the suite under c8 with hard thresholds at 95/85/95/95: a regression below the floor fails CI instead of silently rotting the guarantee. CI gained a Coverage gate step and a CodeQL workflow (`javascript-typescript`, `security-extended` queries, push/PR to main + weekly sweep), every action pinned to a full commit SHA per the S-02 policy (codeql-action v3.39.3, verified via `git ls-remote refs/tags/v3.39.3^{}`).

**149.2 The packaged Electron binary is no longer a general-purpose Node runtime (P1-4, S-07).** `scripts/apply-fuses.cjs` — an electron-builder `afterPack` hook, running for both `package` and `dist` — flips RunAsNode=false, EnableCookieEncryption=true, EnableNodeOptionsEnvironmentVariable=false, EnableNodeCliInspectArguments=false on the packaged binary. OnlyLoadAppFromAsar and EnableEmbeddedAsarIntegrityValidation are deliberately DEFERRED to the P2-1 signing pass (no packaged-run smoke test exists yet; the integrity fuse wants a signed installer) — the deferral is recorded in the hook and pinned by a source-guard test so un-deferring is a deliberate diff. The fuses cannot be exercised in CI (no packaged build there); a real Windows run belongs to the signing pass.

**149.3 The phone remote is the one page strangers reach, and it now refuses to be framed (P1-4, S-08).** `StaticServer.frameDeny` adds `X-Frame-Options: DENY` + `Content-Security-Policy: frame-ancestors 'none'` to HTML responses (200 and 304 alike, never on scripts/fonts/media). The desktop's remote instance (0.0.0.0 when allowPhoneRemote is on) and web mode's `/remote` mount both enable it. The overlay and the display pages stay framable ON PURPOSE: the dashboard's Live view embeds the overlay from a file:// null origin that frame-ancestors cannot express, and OBS loads them top-level — the guard targets the CONTROL surfaces exactly.

**149.4 The no-build-step frontend surfaces are linted like the backend (P1-2).** ESLint now covers all 14 vanilla-JS files (~11k lines: dashboard renderer, overlay, remote, stage, live) as classic scripts with exactly the 28 non-language globals the sources use (found by probe, not guessed). Same policies as the TS gate: no-undef, no empty catch without a documented reason, no dead names without `_`, no expression statements. The new gate surfaced four real scories, all fixed: a dead `const ref` in showPendingVerse, an unused drag arg, an unused caught error, and an expression-statement guard rewritten as an explicit `if` (behaviour identical). The dev-preview stale copy stays excluded (documented duplicate, section 146).

**149.5 First module split: the pure reference formatting (P1-2).** `reference-format.js` (the parse-reference.js globalThis convention) now owns capitalize, FRENCH_BOOK_NAMES, FRENCH_TRANSLATIONS, rangeSuffix, formatReference, formatBilingualReference — unit-tested DIRECTLY for the first time (capitalization, the "Jean 3:16-18" range suffix, the bilingual "Jean 3:16 · John 3:16" join, table integrity). dashboard.js keeps only the display-mode-aware wrapper formatDisplayedReference, which reads the mode toggle and can never be pure: the boundary follows behaviour, not line count. reference-parity.test.ts follows the dashboard's tables into the module. dashboard.js: 5 020 → 4 974 lines.

**What breaks.** Nothing for the operator. The coverage gate can fail a PR that drops coverage below 95/85/95/95 (that is its purpose). A packaged Windows build now carries the four fuses — an operator who intentionally launched the app with ELECTRON_RUN_AS_NODE or --inspect was never a supported workflow. A decoy page can no longer iframe the phone remote. Lint now fails on the frontend JS for the same reasons it already failed on TS.

**Tests.** 13 added across the pass: the three frameDeny server tests (headers on HTML, absence on scripts/styles, absence without the option); the two fuse source-guards (hook registered + every fuse value, deferred fuses documented); four reference-format behaviour tests; the parity guard update; the coverage gate itself runs in CI. `npm test`: 1 814 tests, 1 811 passing, 3 skipped (the same live-Groq/whisper environment gates), lint and typecheck clean, coverage gate green.

**Not verified.** A real packaged Windows run (the fuses flip is build-time only and flipFuses throws on a malformed binary, but no packaged smoke test exists — P2-1's job), CodeQL's first analysis on GitHub (the workflow is pinned and YAML-parsed; its findings, if any, will land on the Security tab). **Not done (next passes):** P1-3 — the app-core.ts split (3 380 lines → modules under 1 500); the rest of the dashboard.js split toward the plan's sub-800 target — the next clean extractions are the sermon-prep import block (~200 lines, needs its own context object) and the drag-and-drop import (~125 lines); the sermon-prep block bleeds into the AI-features state and must be extracted with an explicit context object, not by reach-around.

## 150. Operator Console Pro Pack — Guardrails, Preview Staging, Hall Screen, PDF & DOCX (Phase 2, owner request)

No new npm dependencies, no new WS action, and no relaxation of any existing invariant (overlay stays read-only, every verse still flows through `KnownValidVerseIndex` and `VerseSource`, secrets stay out of renderers).

### 150.1 Auto-display guardrails & close-window confirmation
- **`AutoDisplayGuard`** (`apps/server/core/auto-display-guard.ts`): 15 s manual-override pause routing auto-detections to `verse:pending`, 90 s duplicate cooldown, immediate reset on `verse:clear`, bounded recent map (`MAX_RECENT_REFERENCES = 64`).
- **Close-window confirmation** (`apps/desktop/main/close-guard.ts` + `apps/desktop/main/index.ts`): confirms before closing the dashboard while the microphone is live.

### 150.2 Preview/Live staging, localized Bible Navigator, excerpt highlight, pending quick actions
- Additive optional `highlight?: string` (`<= 200` chars, no control chars) on `verse:override` and `verse:show`, rendered in `overlay.js` purely via CSS class `.vc-hl` on `.vc-w` text nodes (never `innerHTML`).
- Localized 66-book Bible Navigator (`Book` / `Ch.` / `V.`), Preview staging toolbar (`< Prev` / `Next >` / `Highlight` / `Project`), and Pending card quick actions (`Edit` / `+ Rundown`).

### 150.3 Dedicated Hall Screen & black-background overlay mode
- `?bg=black` / `?fond=noir` adds `html.bg-black`; `apps/desktop/main/hall-screen.ts` opens a dedicated fullscreen read-only `BrowserWindow` on an external display.

### 150.4 Summary Edit/Preview toggle, PDF export & `.docx` sermon-prep import
- `apps/server/ai/summary-document.ts`: strict HTML-escaped print document + `printToPDF` on hidden sandboxed window, and pure-Node (`zlib.inflateRawSync`) OOXML `.docx` text extractor with strict zip-bomb bounds (5 MiB compressed / 2 MiB uncompressed).

## 151. Production Hardening & Competitor-Inspired Upgrades (Phase 2, owner-approved)

Owner explicitly approved both the in-scope production hardening items (151.1–151.4, 151.9) and the bounded scope extensions (151.5–151.8), with zero new runtime npm dependencies (pure TypeScript + Node built-ins) and all absolute guarantees (`AGENTS.md` §64) intact.

- **151.1 Reading Mode Auto-Follow** (`apps/server/detector/reading-mode.ts`): bounded 3-min active-chapter lock on **final** transcripts only (`>= 40%` content-word overlap, +2 lookahead, defaults to `verse:pending`, opt-in auto-show).
- **151.2 ASR Stall Watchdog & 8-Word Fuzzy Seam Deduplication** (`apps/server/asr/stall-watchdog.ts`, `apps/server/asr/groq-provider.ts`): detects `mic-stalled` / `asr-stalled` once per burst and clears on recovery; upgrades Groq overlap dedup to 8 seam words with bounded single-char edit distance.
- **151.3 Church Domain Glossary, Pre-Service Health Check & Sanitized Log Export** (`apps/server/asr/church-glossary.ts`, `apps/server/core/health-check.ts`, `packages/shared/log-export.ts`): bounded 60-term glossary fed to Deepgram/Groq, 1-click self-test, and time-range `scrubSecrets` JSONL export capped at 2 MiB.
- **151.4 Congregation `/live` Cue Ledger & Pure-TS QR SVG Generator** (`apps/server/core/cue-ledger.ts`, `packages/shared/qr-svg.ts`, `apps/live/public/live.js`): stability-gated collapsible `/live` captions and ISO 18004 pure-TS QR SVG codes.
- **151.5 Instant BM25 Keyword Search & Offline Local Vector Proposer** (`apps/server/verse/bible-search-index.ts`, `apps/server/detector/offline-vector-proposer.ts`): async time-sliced BM25 search + opt-in (default OFF) offline cosine-similarity vector proposer (finals only, **always suggestion-only** `verse:pending`).
- **151.6 Multi-Format Local Bible Importer** (`apps/server/verse/bible-importer.ts`, `apps/server/verse/custom-bible-source.ts`): Zefania XML, OSIS XML, OpenSong XML, and FreeShow/ChurchOverlay JSON (15 MiB cap, blocks `<!DOCTYPE`/`<!ENTITY` XXE, validated via `KnownValidVerseIndex`, stored atomically in `userData/bibles/`).
- **151.7 Loopback OSC & HTTP External Control** (`apps/server/control/external-control.ts`): opt-in (default OFF), strictly `127.0.0.1`, UDP OSC 1.0 + token-authenticated HTTP (`timingSafeEqual`), closed command whitelist delegating to `AppCore`.
- **151.8 On-Demand Release Update Checker** (`apps/desktop/main/update-checker.ts`): operator-triggered GitHub Releases SemVer check with URL prefix allowlist (`https://github.com/xtruck/ChurchOverlay-/releases/`).
- **151.9 Automated Overlay & Live Output Regression Suite** (`apps/server/overlay/output-regression.test.ts`): deterministic VM-backed DOM execution tests for `overlay.js`, `verse-motion.js`, and `live.js`.

## 152. Verse Ranges Read Verse by Verse (Phase 2 maintenance, owner request, 2026-12-13)

The owner asked that an announced range ("Psaume 23, versets 1 à 6") show the whole span as its reference, open on the first verse with its number, and then move to verses 2, 3, 4… on its own as the preacher reads them, without anyone saying "verset 2".

- **152.1 Spoken range shapes**: a range that repeats the keyword before the end verse ("du verset 1 au verset 6", "verset 1 jusqu'au verset 6", "les versets 1 à 6", "verse 1 to verse 6") was missed, so the single pattern showed the start verse alone. `RANGE_TAIL` (`apps/server/detector/range-tail.ts`) now accepts the repeated keyword after a directional conjunction only (à, au, jusqu'à, to, through…), never after "et/and", so "verset 16 et verset 18" still names two verses. The range patterns accept "les/du/des versets", and the spoken-reference normalizer keeps a preposition that follows a verse number (it is the range conjunction, not a lead-in).
- **152.2 One verse at a time**: `resolveVerseRange` returns the range's START verse alone, its text opening with its bracketed number ("[1] …"), plus the additive contract field `readingRange: { start, end }`. Every surface (overlay, stage, live, remote, dashboard) renders the reference line from `readingRange` as "Book C:start-end". `reference` stays the single verse, so navigation ("next verse"), session recording and the recent list keep single-verse semantics. This supersedes section 145's joined text on screen; surfaces still render a `verseEnd` payload.
- **152.3 Range follow**: AppCore keeps the active range while a verse inside it is on screen. Any verse shown or offered inside it (reading follow, "next verse", the operator) is numbered and keeps the span label; a verse outside it, a clear, or a new range ends it. While verses remain in the range, Reading Mode follow runs even when the global Reading Mode toggle is off, because the preacher announced the span: in auto confirmation mode the next verse is shown, in review mode it is offered as pending. `ReadingModeTracker.matchNext` takes `maxVerse`, so reading past the end never moves the screen out of the range.
- **152.4 Verses read in pieces**: `ReadingModeTracker` pools the finals heard since the last lock/advance (25 s window, at most 3 finals), so a long verse split over several ASR finals still reaches the overlap threshold. The thresholds themselves (40 % of the verse's content words, at least 3) are unchanged.

## 153. Settings Grouped by Theme (Phase 2 maintenance, owner request, 2026-12-13)

The owner asked for a Settings screen he can understand at a glance. The thirteen cards used to sit in one flat grid in the order they were built.

- **153.1 Six themed groups** (`apps/desktop/renderer/index.html`): Listening and transcription (transcription strategy, offline backup, reading follow and glossary), Bibles and translations (French translation, imported Bibles, English online source), On-screen display, AI assistants, Connections (OBS overlay, OBS scenes, phone remote, Stream Deck/Companion), and Before the service and upkeep (pre-service check, logs, updates). Each group is a `<section>` with a title and a one-line hint, holding its own `.settings-grid`. Every card and control keeps its id, so `dashboard.js` is unchanged apart from 153.2.
- **153.2 Jump bar** (`apps/desktop/renderer/dashboard.js`, `dashboard.css`): a sticky row of buttons scrolls to a group with `scrollIntoView` (instant under `prefers-reduced-motion`). Buttons rather than `#hash` links, so no in-page navigation reaches the window.
- **153.3 Plainer labels** (`apps/desktop/renderer/i18n.js`): card titles and toggles that used internal terms ("Mode Lecture, Recherche Hors Ligne & Glossaire", "Point d'accès API Bible", "OSC UDP & API HTTP", "pré-culte") now say what they do, in both languages. No setting key, default or behaviour changed.
- **153.4 Regression test** (`apps/desktop/renderer/settings-layout.test.ts`): every card sits in exactly one group, in the agreed order, and each jump button targets an existing group with the same title.

## 160. Media Sound to the Mixing Desk, Desk Feed In (owner request, 2026-12-13)

**Problem.** One Windows PC takes the desk feed for the live stream and for transcription, and must also send the sound of videos and songs back to the desk. Before this section the sound was played by every overlay copy (the OBS browser source and, when open, the hall screen window), so it could be heard twice and reach OBS twice. The capture always used the Windows default input with the browser's echo cancelling, noise suppression and auto gain, which pump and cut a desk line feed, and only channel 1 of a USB interface was ever read. Nothing stopped a playing song from being transcribed as the preacher.

**Signal path this section supports.** PC output (headphone jack or USB interface) goes to one desk channel. The desk sends the PC an AUX mix without that channel (mix-minus), so the app never hears its own media and nothing can loop. A 2-input interface can carry the voice AUX on input 1 and the full mix for OBS on input 2.

**160.1 Server.** `media/media-audio-routing.ts` holds `MediaAudioRouting { byApp, holdAsrDuringMedia }` (default both false: exactly the previous behaviour), its validator and `MediaAsrHold`, which reports only the start and end edges. New operator-only command `media:audio-routing` (two booleans, nothing else), persisted in `ConfigStore.mediaAudioRouting` through `onMediaAudioRoutingChanged`, reported in `mic:health.mediaAudio { byApp, holdAsrDuringMedia, asrHeld }`. Every outgoing `media:show` (live and late-join) carries `audioByApp: true` when `byApp` is on; switching it while a clip is on air rebroadcasts the clip so every screen changes at once. While `holdAsrDuringMedia` is on and `isMediaAudible()` (section 132) is true, `processAudioFrame` sends nothing to the engine, flushes the open utterance once at the start edge, tells the stall watchdog the frame was not forwarded (a held clip never reads as a deaf engine) and logs `asr.media-hold.start` / `.end`.

**160.2 Overlay.** When `audioByApp` is true every overlay copy keeps its media elements muted; the existing preview mute (section 129) still applies on top.

**160.3 Dashboard.** `renderer/media-audio-out.js` (pure, unit-tested in a vm like `mic-capture-guard.js`) builds capture constraints (line mode turns the three browser processors off and asks for stereo; a chosen input is pinned with `deviceId: exact`), re-finds a device by label after a USB replug, picks the channel, plans the dashboard's own player from `media:show` with the section 60.5 position formula, parses the locally saved choices, and judges the feedback self-test. The worklet takes `processorOptions.channel` (left default, right, mix). A hidden `<audio>` element in the dashboard plays the cue from the media server on the chosen output (`setSinkId`); it plays only when the server marked the cue `audioByApp`. Device choices stay in `localStorage` on this PC (a device id means nothing elsewhere); the two server switches go through `media:audio-routing`. "Test for feedback" plays a 1 kHz tone at about -12 dBFS on the media output for one second and measures the input: a rise of 12 dB or more is a loop, 6 dB a weak loop, below -60 dBFS always clean.

**Not verified.** Real desks and USB interfaces, Windows device renumbering, `setSinkId` on every driver, and the self-test thresholds were reasoned, not measured in a church. Input changes apply at the next start of listening (the operator is told). Video sound played by the dashboard can drift by up to the 0.4 s correction window from the picture in OBS.

## 161. Parakeet: a Third Local Transcription Engine (owner request, 2026-12-13)

The owner asked for a local engine other than Deepgram and Groq that does not weigh on the app. Section 139 showed that whisper.cpp `base` on a typical laptop cannot be both light and faster than speech (20-30 CPU-seconds per decode, real-time factor 1.2-3.1 on short sentences, weak accuracy). This section adds **NVIDIA Parakeet TDT 0.6B v3** (multilingual, French included, punctuation and capitals) through **sherpa-onnx** (k2-fsa, Apache-2.0, actively maintained) as a third choice beside whisper.cpp and faster-whisper. Nothing changes for an operator who does not pick it; cloud-first stays the default.

### 161.1 Why Parakeet
- It is a transducer, not an encoder-decoder: it does not pad every chunk to a 30 s window and does not hallucinate on silence the way Whisper does.
- Measured in the build container (4 cores, Linux, sherpa-onnx-node 2.0.4, int8 model, 2 threads), on sherpa-onnx's own French test clip resampled to 16 kHz: a 5 s clip decodes in **0.47 s (real-time factor 0.09, about 0.9 CPU-seconds)**, a 30 s clip in 2.7 s (RTF 0.09, 5.4 CPU-seconds). The transcript was exact, with punctuation. Through the sidecar's HTTP contract end to end: 0.62 s.
- Costs: the model loads in about 2 s and the process holds **about 0.9-1.2 GB of memory** while it runs. The download is about 680 MB once.
- **Not verified:** the container's CPU is not the owner's laptop, so the figures must be repeated on the i5-8365U of section 139 before the dashboard recommends Parakeet as offline-first. faster-whisper could not be measured here (the model host was unreachable from the build container), so the three-way comparison is still open. Accuracy on a real preacher with church noise, and on African French accents, is not measured yet.

### 161.2 How it runs
- `apps/server/asr/parakeet-sidecar.ts` is a small HTTP server that speaks **the same contract as whisper-server** (`GET /health`, multipart `POST /inference` returning `{text}`), bound to `127.0.0.1` only, 16 kHz mono 16-bit WAV only, body capped. `LocalWhisperProvider` and `WhisperServerProcess` are reused unchanged: same batching, overload report, restart and failover (sections 139-141).
- It runs in an **Electron utility process** (`apps/desktop/main/utility-process-spawn.ts`, injected as `spawnImpl`). The RunAsNode fuse stays off (section 149); the utility process is a sandbox-free Node child that can load the native addon, with no Python and no extra executable.
- `apps/desktop/main/parakeet-installer.ts` downloads on demand, Windows x64 only: the two sherpa-onnx npm tarballs (about 9 MB, unpacked with a built-in tar reader that keeps only `package/` regular files and refuses paths leaving the target) and the four model files from a **pinned Hugging Face revision**. Every file is checked against the SHA-256 in `parakeet-manifest.ts`; a mismatch deletes the file and fails the install. Model downloads resume. The runtime is built in a staging folder and swapped in, so a cut install never leaves a half runtime.
- Settings: `localAsrEngine` accepts `"parakeet"`; the dashboard's offline-backup card gets a third button. Parakeet has one model, so the Standard / More accurate choice is hidden for it.

## 162. Windows 11 Title Bar and Mica (owner request, 2026-12-13)

The owner finds the default Electron window dated ("on voit un fichier, affichage") and wants a Windows look. The menu bar was already removed (section 140); what was left was the white system title bar above the dark console.

- `apps/desktop/main/windows-chrome.ts` (pure, tested): on Windows the operator window uses `titleBarStyle: "hidden"` with `titleBarOverlay`, so Windows still draws its own minimise / maximise / close buttons (Snap Layouts on maximise keep working) and the console's existing top bar (brand, ON AIR tally, language toggles, Ctrl+K search) becomes the title bar. On Windows 11 22H2+ (build 22621+) it also asks for `backgroundMaterial: "mica"` and a dark `nativeTheme`; older Windows keeps an opaque `#0b0e13` window. macOS and Linux are unchanged.
- Main adds `?chrome=win` or `?chrome=win-mica` to the dashboard URL; `apps/desktop/renderer/window-chrome.js` (loaded in `<head>`, CSP-safe, no inline script) turns that into classes on `<html>` before the first paint. Any other value does nothing.
- CSS (end of `dashboard.css`): the top bar is a drag region, every control in it is `no-drag`, its right padding follows `env(titlebar-area-*)` (138 px fallback) so nothing sits under the caption buttons. With Mica, only the frame (top bar and rail) is translucent, over 62% of `--bg`; the working area stays solid with a rounded top-left corner, so verse text and contrast ratios are unchanged. The first-run setup screen keeps a 52 px drag strip.
- Screenshots: `docs/design/windows-titlebar-avant.png` / `-apres.png`, rendered from the real page in Electron on Linux. Linux cannot draw Mica or the Windows caption buttons, so in the "après" picture both are simulated.
- **Not verified on Windows:** the exact look of Mica behind the frame, the transparent overlay colour (`rgba(0,0,0,0)`) on every Windows 11 build, and dragging with a touch screen. Fonts are unchanged (the bundled Vespers 2 fonts, not Segoe UI Variable), on purpose: the design system owns typography.

## 163. Backgrounds Chosen by the Verse (Phase 2, owner request, 2026-12-13)

The owner asked that the animated background follow what the verse is about (a verse about fire shows fire, a verse about repentance shows a matching scene), with a random mode as well.

- **163.1 Two automatic modes** (`packages/contracts/overlay-style.ts`): `OVERLAY_AUTO_BACKGROUNDS = ["auto-theme", "auto-random"]` join the closed background enum. They are choices of the operator like any film; the server validates them with the same `oneOf`.
- **163.2 Local, deterministic choice** (`apps/overlay/public/verse-theme.js`): 18 themes (fire, burning bush, spirit, dove, repentance, cross, communion, vine, harvest, shepherd, light, lamp, water, peace, creation, strength, hope, praise), each tied to one of the 15 filmed loops. A theme scores 3 when the reference is its classic chapter (Psalm 23, Psalm 51, Acts 2, Exodus 3, John 15…) and 1 per word of the verse (primary and secondary translation, French and English, accents folded) that starts with one of its stems; stems under 4 letters match whole words only, so "sin" never fires in "signe". No clear theme gives one of five calm neutral films. "auto-random" hashes the reference (FNV-1a) into the 15 films. Same verse, same film, so OBS, the hall screen and the preview agree. No model, no network.
- **163.3 Overlay** (`apps/overlay/public/overlay.js`): `resolveAuto` turns an automatic id into the film of the last `verse:show` (rays of light before the first verse); `syncBackgrounds` reloads only when the resolved film changes, and reduced motion still shows the film's still frame.
- **163.4 Clips still missing** for an exact match: rain or water washing (repentance now uses dawn mist), a storm at sea, praying hands, an open Bible, a crowd in worship. They can be added as new `film-*` loops (Pexels licence) and mapped in `THEMES`.

## 164. Reliability in a Live Service: Ghost Verses, Tongues, Noise (owner request, 2026-12-13)

The owner reported three problems from real services: a noisy hall during prayer, speaking in tongues, and "ghost" verses. The worst one: he says "Psaume 18, le verset 1" then "le verset 10"; the screen shows 18:10, then about 15 s later goes back to 18:1 on its own.

### 164.1 Stale reference guard
- **Root cause (reproduced by test).** A bare "verset N" resolves against the current position and was shown directly as navigation, bypassing the auto-display guard (section 90). A late final or a batch overlap that repeated the earlier "le verset 1" therefore put 18:1 back on screen after the preacher had moved on.
- `apps/server/core/stale-reference-guard.ts` remembers when each reference was first heard and what is on screen. A reference that was heard at or before the moment the current verse was shown, and that differs from it, is **older than the screen**: within a 40 s window (`staleReferenceWindowMs`, default 40 000) it is never shown, only offered as a pending suggestion (one click), and logged as `verse.stale-reference-held`. Outside the window, or after the screen is cleared, it behaves as before.
- It applies to detected references delivered to the screen and to bare-verse navigation ("verset N", "chapitre C verset N"). Relative commands ("verset suivant", "précédent") and new references are untouched.
- **Trade-off.** A preacher who goes back by voice to an earlier absolute verse within 40 s gets a suggestion instead of the verse on screen; the operator approves it with one click. A wrong verse on screen during prayer costs more than one click.
- Tests: `stale-reference-guard.test.ts` (unit) and three cases in `app-core.settle.test.ts` (the owner's case with Psalm 18, a self-correction in one breath, next verse and new reference still showing). With the window forced to 0 the owner's case fails, so the test reproduces the bug.

### 164.2 Speaking in tongues and noise (already covered, kept)
- Detection runs only on final transcripts, never on partials (`passesTranscriptGate`).
- `screenTranscript` (`asr/transcript-screen.ts`) with the noise modes normal / noisy / tongues (`noise-mode.ts`) drops implausible words, syllable loops and repetitions before detection; off-language text is dropped (section 129); the auto-display guard keeps a 90 s duplicate cooldown and a 15 s pause after a manual change.
- **Not verified:** none of this was measured on a recording of the owner's church. A noise-reduction stage in front of the transcription is considered in section 165 under the 8 GB, no-GPU budget.

## 165. The Local Engine Ships in the Installer; an 8 GB, No-GPU PC (owner request, 2026-12-13)

The owner asked that the local features work straight after installing the app, with the cloud kept for speed, and that the app run on a CPU-only PC with 8 GB of RAM.

### 165.1 What ships
- The release workflow runs `scripts/bundle-parakeet.ts` before electron-builder. It reuses `ParakeetInstaller` (same pinned URLs, same SHA-256 checks, same `engine.json` marker) to fill `build/parakeet`, and electron-builder copies it to `resources/parakeet` (`extraResources`). Development builds and builds without that folder behave exactly as before.
- At start, `getParakeetInstaller()` uses the bundled copy when its status is `ready` (read-only, under Program Files) and otherwise the copy downloaded into the user's data (section 161). Nothing is downloaded at service start.
- **Measured here:** the bundle is 695 MB on disk (runtime 24 MB, int8 model 671 MB) and 446 MB once compressed with LZMA (xz -9), which is what NSIS's maximum compression uses. The installer therefore grows by roughly 450 MB, and the installed app by roughly 700 MB. The model host (huggingface.co) is unreachable from the build container, so the files used for this measurement came from the earlier benchmark; their four SHA-256 match the manifest.

### 165.2 Defaults (`local-engine-defaults.ts`)
- An unset `localAsrEnabled` is **on** when the bundled engine is ready and the PC has at least 6 GiB of physical memory (`BUNDLED_ENGINE_MIN_RAM_BYTES`). A PC sold as 8 GB reports 7.7-7.9 GB and stays above; a 4 GB PC keeps the engine off until the operator turns it on.
- An unset `localAsrEngine` is `parakeet` when the bundled engine is ready, else `whisper.cpp` as before. An explicit operator choice always wins.
- The strategy stays cloud-first: Deepgram or Groq carry the speech while the internet works, Parakeet takes over on a failure and the chain returns to the cloud by itself (section 115). The engine is warmed at service start so the switch has no load delay.

### 165.3 Memory budget on 8 GB without a GPU
- Parakeet holds about 0.9-1.2 GB while it runs (section 161.1, measured) and uses half the logical cores at most (section 139).
- The Electron main and GPU processes measured about 0.25 GB at start in the build container (no dashboard window open, Linux); the server core measured 61 MB resident in dry-run. With the dashboard and overlay windows the app is expected around 0.6-0.9 GB without the local engine and 1.6-2.1 GB with it. **Not measured on Windows or on the owner's PC.**
- Windows 11 itself uses about 3-3.5 GB and OBS 0.4-1 GB, which leaves about 1.5-2.5 GB free on an 8 GB PC with everything open. That fits; a 4 GB PC does not, hence the threshold above.

### 165.4 Noise and the repositories considered (measured where possible)
- **Noise, measured here.** Parakeet on a 30 s French clip mixed with pink noise plus a held three-note chord: the transcript stays right at 10, 5 and 0 dB signal-to-noise. Running the sherpa-onnx GTCRN denoiser first (0.5 MB model, about 0.06 CPU-seconds per audio second) brought no gain and at 0 dB changed one word ("pays" became "vie"). It is therefore **not** put in front of the transcription. The noise was synthetic, not a recording of a church; the decision should be revisited with a real recording.
- Kept in the app: sherpa-onnx (Parakeet, now shipped), whisper.cpp (light fallback, smaller download), electron-builder (packaging and now the bundled engine). OBS control (section 137) and the offline vector proposer (section 142.5) already cover what obs-websocket-js and transformers.js + sqlite-vec would add.
- Left out for the 8 GB, no-GPU target: Ollama (a local language model needs several GB on its own; AI notes stay on the cloud option), WhisperLiveKit and Argos Translate (Python stacks, heavy beside Parakeet), MediaPipe person cut-out (continuous camera processing competes with OBS for the CPU), transformers.js embeddings (200-400 MB more memory for what section 142.5 already does).
- Not now, by owner decision or pending a check: DeepFilterNet (licence not identified), Chatterbox (French not confirmed), Grandi NDI (owner will test NDI later), Silero VAD and GTCRN (cheap and available in the shipped runtime, but no measured need yet), Rive, Mediabunny, Tone.js (no feature waiting on them), electron-vite (a build-tool migration with no user-visible gain).

## 166. Start With No Key: the Offline Engine Alone (owner request, 2026-12-14)

The installer ships Parakeet (section 165), yet the first-run screen still refused to continue without a Groq or Deepgram key, and main refused to start services without one. A church that bought the app for "no key, no subscription" could not get past the first screen.

- **Plan.** `planAsr` returns `local-only` when no cloud key is saved; `asrChain` turns it into `["local"]` when the offline engine is ready, or `[]` when it is not. `startServicesNow` throws a clear message on an empty chain (the dashboard shows it as a notice), so a keyless install never runs without an engine.
- **Which engine.** A keyless configuration always uses the offline engine, whatever the saved on/off toggle says. With no engine saved, the first installed one wins: the bundled Parakeet, then a downloaded Parakeet, whisper.cpp, faster-whisper. An explicit choice is kept.
- **First run.** `get-startup-status` reports `offlineEngineReady`. When it is true the setup screen says that no key is needed, marks the cloud keys as optional and its button reads "Start ChurchOverlay"; `complete-setup` accepts empty keys only in that case.
- **Next launches.** A saved keyless configuration starts services when its engine is ready (`canStartTranscription`), the same way a configuration with a key always did.
- **Status line.** With no key, the provider line reads "Transcribing on this computer (no internet needed)", or says that no engine is available.
- Cloud keys added later in Settings put the cloud chain back in front, with the offline engine as its backup (section 139 unchanged).

## 167. Spoken Book Names: a Measured Corpus (owner request, 2026-12-14)

The owner asked for better verse detection, above all the book names a preacher says aloud. Nothing measured that before, so the first step is a corpus with a score, and every fix is judged on it.

### 167.1 The corpus
- `apps/server/detector/book-detection-corpus.ts`, scored by `scripts/book-detection-eval.ts` (`npx tsc && node dist/scripts/book-detection-eval.js --failures`) and held by `book-detection-corpus.test.ts`.
- Generated cases for all 66 books (Louis Segond names): formal French (three forms), no accents, numbers in words, numbered books with every ordinal, English titles. Hand-written spoken cases ("oral"): singular and plural slips, "lettre aux…", other French names, speech-engine splits, single-chapter books. A control set ("controle") written after the fixes and never tuned against. Eighteen ordinary sentences that must detect nothing.
- A case counts only when the first catalog reference found is the expected book, chapter and verse.

### 167.2 Before and after (same 586 cases, 18 negative sentences)
| Group | Before | After |
|---|---|---|
| All cases | 563/586 (96.1 %) | 586/586 (100 %) |
| Spoken ("oral") | 40/62 (64.5 %) | 62/62 |
| Control (not tuned) | 19/20 | 20/20 |
| False positives | 0/18 | 0/18 |

The spoken group was written to find the misses, so its 100 % says the listed slips are fixed, not that every slip is. The control set is the fairer number; new misses go into the spoken group and fresh control cases get written.

### 167.3 What changed
- Aliases for singular slips on plural titles (Romain, Hébreu, Galate, Juge, Acte), plural slips on singular titles (Genèses, Exodes, Lévitiques, Deutéronomes) and other names (Qohélet, Aggé, Ozée, Jérémi). The four that are everyday words (romain, juge, acte, hébreu) are excluded from the compact "book N M" form, so "le juge 3 et le témoin 4" stays silent.
- Ordinals before a singular numbered book ("première Corinthien", "deuxième Chronique", "première Thessalonicien") now become the volume number, as the plural forms already did.
- Single-chapter books quoted by verse alone ("Philémon verset 6", "Jude verset 24", "Abdias verset 15", "troisième Jean verset 2") get chapter 1, only when the verse keyword follows the name directly.
- Names the speech engine cut in two are joined back: "Philippe yen", "Éphé siens", "Thessalo niciens".

## 168. Interface Polish From the Live-View Audit (owner request, 2026-12-14)

The owner asked to review the interface. Screenshots of every view (French interface, 1600×960) showed five things an operator meets mid-service:
- The sidebar "Commandes" button broke inside the word ("Commande / s"). Its label no longer wraps.
- Settings › Transcription: the three strategy buttons ran out of their card in French. Labels shortened ("En continu", "Par segments", "Hors ligne"); any segmented control now wraps instead of overflowing.
- The offline keyword search placeholder was cut off ("…mots-clés hc"). Now "Mots-clés (ex. berger)".
- The status-bar clock read "07:53:15 PM" under a French interface. It now follows the interface language: 24-hour in French. Log times use the same helper.
- The microphone card stacked nine technical figures (latency, network). Voice, room and gain stay in view; latency and network figures sit under "Détails techniques".

## 169. The Service Sheet, Offline (owner request, 2026-12-14)

The owner asked for something new, not only fixes, for an app that must work on an 8 GB PC with no GPU and no key. The service summary (section 93) needed a Groq key and returned an error without one. With no key, "Générer le résumé du service" now builds a service sheet on the computer itself, from the verses actually shown (SessionRecorder), and sends nothing anywhere.
- Passages in the order they were first shown, with the 24-hour time; consecutive verses join ("Jean 3:16-17"); a passage shown again says how many times.
- A short excerpt of each passage, cut on a word.
- "Mots qui reviennent": words found in at least two different passages, French and English common words left out. A single long reading cannot fill the list.
- "Lecture pour la semaine": one chapter a day from the chapters the sermon used, never padded past what was read.
- "Copier le texte" puts the sheet on the clipboard as plain text, ready to paste in WhatsApp or an email; the existing PDF export works on it too.
- It reads no speech transcript: the owner set the transcript log aside (2026-12-13), so the sheet only uses what was put on screen.
- Code: `apps/server/ai/offline-service-sheet.ts` (pure, tested); its French book table is guarded equal to `reference-format.js` by its test. With a Groq key the AI summary is unchanged.

## 170. Interface Refresh: Settings, History, Monogram (owner request, 2026-12-14)

The owner asked for a frontend update with the UI UX Pro Max skill and chose logo concept C. The skill's design system for a live operator console (app shell, dense spacing, subtle 200 ms hover, reduced motion respected, visible focus, contrast 4.5:1) matched the existing tokens, so no new font, colour or library came in: the app stays offline and light on an 8 GB PC with no GPU (no blur, no animation beyond the existing hover fades).
- Settings: the content fills the width. The section 153 jump bar became a sticky side navigation (220 px) that marks the group being read (`aria-current`); below 1100 px it folds back to the horizontal bar. A group with a single card lets it span two columns on wide screens. Markup and test contracts of section 153 are unchanged.
- History: four figures (verses shown, services, books used, most-read book); the most-shown verses with French names (never the raw id "john 3:16"), a short excerpt, a bar against the top verse and a "Préparer" button; recent services as expandable days listing each verse with its time. "Préparer" fills the Live search box and opens the preview: nothing goes on air until the operator presses Show.
- Splitting `dashboard.js`, first step: `history-view.js` (pure aggregation and labels) and `settings-nav.js` (side navigation and scrollspy: one passive scroll listener, one measurement per frame) are globalThis modules loaded before `dashboard.js`, tested by `history-view.test.ts`.
- Logo: the monogram, the C of Church as an open gold ring around a white cross, the live light in the opening. `logo.svg` / `logo-small.svg` changed; every raster (PNG, ICO, ICNS, touch icon) and the three favicons were regenerated with the `make-icons.py` packing rules; the two inline marks in `index.html` use the small mark.
