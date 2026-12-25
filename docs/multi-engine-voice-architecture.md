# VoxClone Multi-Engine Voice Architecture

VoxClone supports multiple local TTS engines behind one provider abstraction.
The user picks an engine per generation; everything downstream (Director,
cache, assembly, jobs) is engine-agnostic.

```
VoiceProvider (src/lib/providers/types.ts)
    ├── MockVoiceProvider        (tests/dev)
    ├── ElevenLabsVoiceProvider  (hosted)
    ├── SelfHostedVoiceProvider  (template)
    ├── ChatterboxVoiceProvider  (studio/expressive — default)
    └── PocketTTSVoiceProvider   (fast/CPU)
```

## Engines

| | Pocket TTS | Chatterbox |
|---|---|---|
| id | `pocket` | `chatterbox` |
| category | fast | studio |
| runtime | system Python 3.14 + `pocket-tts` 3.0.2 (Kyutai) | dedicated venv `C:/AI/chatterbox` (Python 3.11) |
| server | `selfhosted/pocket/server.py` on :8010 | `C:/AI/chatterbox/server.py` on :8001 |
| output | 24 kHz mono 16-bit PCM WAV | 24 kHz mono 16-bit PCM WAV |
| cloning | zero-shot, single reference → cached `.safetensors` embedding | zero-shot from reference WAV |
| native controls | pitch (FFmpeg post) only | speed, exaggeration, cfg_weight, seed, pitch (post) |
| measured CPU speed | RTF ≈ 1.4× (5.6 s audio in 8 s) | RTF ≈ 8× (39 s audio in 5m16s) |

Both servers expose the same Chatterbox-compatible API surface
(`/health`, `/voices`, `/v1/audio/speech`), so provider adapters stay thin.

## Provider capabilities (`src/lib/providers/capabilities.ts`)

`PROVIDER_CAPABILITIES` declares per-engine feature support.
`mapDeliveryToProvider()` is the single place where Director delivery
semantics become engine settings: unsupported controls are dropped and
reported in `ignored[]` (informational — never a failure). Adding an engine
means: one provider class, one capabilities entry, one registry case.

## Voice profiles across engines

`VoiceProfile.providerData` (JSON column) holds per-engine registration:

```json
{ "pocket": { "providerProfileId": "pocket-00bd40…", "providerName": "pocket" } }
```

- The legacy top-level `providerProfileId`/`providerName` columns are never
  overwritten — they keep pointing at the engine that created the profile.
- `ensureVoiceForEngine()` (voice.ts) lazily registers a voice with any
  engine on first use, verifying the engine still holds the voice and
  re-registering from the best sample when it does not (self-heal).
- Engine-side voice data is cleaned up on profile deletion (best-effort).

## Cache strategy

Director segment fingerprints (`segmentFingerprint`) include the engine id —
a Pocket result can never collide with a Chatterbox result for the same
text/voice/segment. Cache keys change when engine changes; existing cached
Chatterbox segments remain valid (chatterbox is the fingerprint default).

## Generation flow

Studio (`/api/voices/[id]/generate`) and Director
(`/api/director/generate-segment`, `/api/director/generate-narration`,
course project runs via `/api/director/course/projects`) all accept
`engine: 'pocket' | 'chatterbox'` (default `chatterbox` — zero behavior
change for existing clients). Narration jobs lock the engine at job creation; the plan's
engine is never mutated mid-job.

## Health & failure isolation

- `GET /api/provider/engines` probes every selectable engine in parallel and
  reports each independently; one engine down never masks the other.
- The Studio engine selector shows a live status dot per engine and a notice
  when the selected engine is offline, while the other remains selectable.
- Generation against a down engine fails with a descriptive, engine-named
  error. VoxClone never silently switches engines — the user chooses.

## Audio normalization

Pocket's raw output is float32; the Pocket server converts to 16-bit PCM
24 kHz mono before responding, matching Chatterbox exactly, so assembly,
pitch-shift, disclosure, and mastering need no engine-specific branches.

## Packaging implications (report only — no installer changes made)

- Pocket runtime: system Python 3.14 + torch (CPU ~0.5 GB) + pocket-tts
  package; model 209 MB (`kyutai/pocket-tts`, cached in HF hub cache).
- Chatterbox runtime: dedicated venv ~2.2 GB + turbo model ~3.8 GB.
- Dependency conflict: Pocket requires Python ≥3.12-era numpy 2 / torch ≥2.5;
  Chatterbox venv is Python 3.11. Keep separate environments (current state).
- Full Offline installer: +~1 GB (runtime + model) with a shared-venv
  strategy to be evaluated in the packaging milestone.
