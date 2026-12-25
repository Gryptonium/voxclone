# Voice Provider Adapters

All voice-cloning backends implement a single interface, `VoiceProvider`, defined in `src/lib/providers/types.ts`:

```ts
interface VoiceProvider {
  readonly id: string;
  readonly displayName: string;
  createVoiceProfile(input: CreateVoiceInput): Promise<{ providerProfileId: string; status: ProviderVoiceStatus }>;
  getVoiceProfileStatus(providerProfileId: string): Promise<ProviderVoiceStatus>;
  generateSpeech(input: GenerateSpeechInput): Promise<GeneratedSpeech>;
  deleteVoiceProfile(providerProfileId: string): Promise<void>;
}
```

Contract notes:

- **Providers return raw audio bytes** (`GeneratedSpeech.audio`). The application owns storage, keys, and signed delivery, so adapters stay storage-agnostic.
- **Sample audio access:** `CreateVoiceInput.samples` are `ProviderSampleRef`s that include `id`, `durationSeconds`, `format`, `sha256`, and a `readAudio()` function. `readAudio()` fetches the stored bytes through the app's `StorageProvider` (preferring the normalized WAV). Providers call it to attach files to their clone API — they never touch storage directly.
- **Rebuild semantics:** the app calls `createVoiceProfile` at profile creation (zero samples → return a `pending` status without remote calls) and again after **every** sample upload, passing the previously stored provider id as `existingProviderProfileId`. Providers should replace their remote voice (delete the old one first) so re-uploads never orphan old clones.
- `providerProfileId` is an opaque string persisted on `VoiceProfile`.
- `generateSpeech` should throw `ApiError(502, 'PROVIDER_ERROR', …)` on failure; the app records the failed attempt in history with a reference id.
- `GeneratedSpeech.audibleDisclosureApplied` reports whether the audible AI-disclosure was actually baked into the audio; the app stores that value in `SpeechGeneration.disclosureIncluded` so history is honest.

Select the active provider with `VOICE_PROVIDER` (`mock | elevenlabs | selfhosted`). The registry lives in `src/lib/providers/index.ts`.

---

## 1. Mock provider (default) — `VOICE_PROVIDER=mock`

Fully functional local provider in `src/lib/providers/mock.ts`. It:

- Treats `providerProfileId` as stateless: the mock has no real remote voice, so generation and status checks accept ids issued by earlier server processes. Voices therefore **survive server restarts** (including profiles seeded directly into the database).
- Synthesizes real, audible, **clearly synthetic** placeholder speech via a tiny built-in formant synthesizer (glottal buzz + vowel formants + intonation) whose duration scales with the input text, in WAV or MP3. It reads as a robotic speaker — never a real human voice.
- Optionally prepends an audible AI-disclosure tone sequence.
- Embeds AI metadata (`ISFT`, `ICMT`, ID3 comment) into generated files.
- Contains a test hook: a **standalone word** `FAIL` (e.g. "this will FAIL") forces a provider error so failure handling can be exercised end-to-end — ordinary words like "failed" or "failure" never trip it.

The mock is **not** a voice-cloning model — it exists so the entire pipeline (upload → consent → generate → preview → download → delete) works without any external service or API key.

## 2. ElevenLabs adapter (hosted) — `VOICE_PROVIDER=elevenlabs`

Completed production adapter in `src/lib/providers/hosted.ts` (`ElevenLabsVoiceProvider`), wired to the public v1 API.

### Configuration

```
VOICE_PROVIDER=elevenlabs
ELEVENLABS_API_KEY=sk_…          # required — server-side only, never in the browser
ELEVENLABS_MODEL_ID=eleven_multilingual_v2
```

### End-to-end flow

1. **Profile creation.** The app calls `createVoiceProfile` with zero samples. The adapter returns `pending-{userId}` as a placeholder id and makes **no API call**; the profile shows status `pending`.
2. **Sample upload → clone.** After each sample upload the app calls `createVoiceProfile` again with the full sample set. The adapter:
   - deletes the previous remote voice (`existingProviderProfileId`) via `DELETE /v1/voices/{id}` (best-effort; orphans never accumulate),
   - fetches each sample's bytes with `readAudio()` (normalized 44.1 kHz WAV preferred),
   - posts `multipart/form-data` to `POST /v1/voices/add` with `name`, `description`, and one `files` part per sample,
   - stores the returned `voice_id` on the profile and reports `ready`.
3. **Status.** `getVoiceProfileStatus` → `GET /v1/voices/{voice_id}`; `pending-*` ids return `pending`, a 404 maps to `failed`.
4. **Generation.** `POST /v1/text-to-speech/{voice_id}` with `{ text, model_id, voice_settings: { stability, similarity_boost, style, use_speaker_boost } }` and `Accept: audio/mpeg`. The provider returns MP3 by default; if the studio requested WAV it is transcoded with FFmpeg (falls back to MP3 when FFmpeg is unavailable). If the audible AI-disclosure option is on, the disclosure chime is prepended (also requires FFmpeg; otherwise disclosure remains metadata-only). Duration is estimated from the bytes (MP3 ≈ 128 kbps; WAV = 44 100 × 2 bytes/s).
5. **Deletion.** `DELETE /v1/voices/{voice_id}`; 404s are treated as success (already gone). Deleting the **last** sample of a profile also deletes the remote clone.

### Cost & batching note

Rebuilding the clone on every sample upload means **N × (DELETE + POST)** calls when samples are added one at a time — each POST re-uploads every prior sample. The studio wizard uploads samples sequentially, so an 8-sample profile costs 16 calls. For hosted deployments, batch the uploads (or accept that only the final upload matters) to avoid burning ElevenLabs quota; the integration is functionally correct either way.

### Example raw calls

```bash
# Create a voice from two samples
curl -X POST https://api.elevenlabs.io/v1/voices/add \
  -H "xi-api-key: $ELEVENLABS_API_KEY" \
  -F "name=Jane Doe (VoxClone abc12345)" \
  -F "files=@sample1.wav" \
  -F "files=@sample2.wav"
# → { "voice_id": "abc..." }

# Generate speech
curl -X POST https://api.elevenlabs.io/v1/text-to-speech/abc \
  -H "xi-api-key: $ELEVENLABS_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: audio/mpeg" \
  -d '{"text":"Hello from VoxClone Studio.","model_id":"eleven_multilingual_v2","voice_settings":{"stability":0.5,"similarity_boost":0.75,"style":0,"use_speaker_boost":true}}' \
  --output speech.mp3
```

### Operational notes

- **API key handling:** read from the environment server-side only (`ELEVENLABS_API_KEY`), sent as the `xi-api-key` header. Never expose it to the browser.
- **Voice naming:** `"{speakerName} (VoxClone {userId-prefix})"` so clones are traceable to the account that consented.
- **Rate limits:** ElevenLabs enforces per-account rate limits (e.g. ~1 voice-add per second, plus character quotas). The app adds its own hourly/daily/monthly generation limits, but real deployments should also monitor ElevenLabs quota headers and queue long jobs.
- **Error mapping:** non-2xx responses become `502 PROVIDER_ERROR` with the provider's message truncated to 200 chars; the app stores the failed attempt in history.
- **Audible disclosure** requires FFmpeg on the server (the adapter falls back to metadata-only disclosure without it).

## 3. (Removed) Local F5-TTS server

The legacy `VOICE_PROVIDER=f5tts` adapter and its local F5-TTS server were
**removed** from VoxClone. The engine is not registered, selectable, or
documented as supported; historical generation/profile records carrying the
`f5tts` provider name remain readable for archival truthfulness.

## 3b. (Removed) Chatterbox and OBI

The Chatterbox adapter (`VOICE_PROVIDER=chatterbox`, local zero-shot model
server) and the OBI built-in formant synthesizer (`VOICE_PROVIDER=obi`) were
**removed** from VoxClone in the v1.2.0 Pocket-only consolidation. Neither is
registered, selectable, documented as supported, or packaged. Historical
generation/profile records carrying `chatterbox`/`obi` provider names remain
readable for archival truthfulness, and per-engine voice registrations stored
in `providerData` are left untouched. The sole voice engine today:
**Pocket TTS**.

## 4. Self-hosted open-source model — `VOICE_PROVIDER=selfhosted`

Completed adapter (`SelfHostedVoiceProvider` in `src/lib/providers/hosted.ts`) + a ready-to-run local server (`selfhosted/server.py`) that wraps **Coqui XTTS-v2**. This is the **zero-cost** path: everything runs on your own machine, no account, no API key, no subscription.

### How it works

- The app talks to `selfhosted/server.py` (FastAPI + XTTS-v2) over plain HTTP.
- **Cloning:** samples are uploaded to `POST /clone`; the server merges them, computes an XTTS speaker embedding once, and stores it under `selfhosted/voices/<voice_id>/`. The embedding is reused for every synthesis, so generation is fast and survives restarts.
- **Synthesis:** `POST /tts/{voice_id}` returns 44.1 kHz mono 16-bit PCM WAV (the app derives exact durations from the bytes and transcodes to MP3 via FFmpeg when requested).
- **Speed** is applied server-side with FFmpeg `atempo` (XTTS has no native speed knob); **language** codes like `en-US` are mapped onto XTTS's supported set (e.g. `en`), defaulting to `en`.
- Safety flows are unchanged: the app still enforces consent, ownership checks, impersonation blocks, and AI metadata/disclosure. Generated files embed AI-disclosure metadata, and the optional audible chime is prepended with the app's FFmpeg helpers.

### Configuration

```
VOICE_PROVIDER=selfhosted
SELFHOSTED_BASE_URL=http://127.0.0.1:8000
SELFHOSTED_API_KEY=             # optional shared bearer token
```

### Setup (Windows / Linux / macOS)

1. Install **Python 3.10–3.12** and **FFmpeg** (in PATH).
2. Install the server dependencies (first run downloads the ~1.8 GB model):

   ```bash
   cd selfhosted
   pip install -r requirements.txt
   ```

3. Start the voice server (keep it running in its own terminal):

   ```bash
   python selfhosted/server.py
   # → http://127.0.0.1:8000
   ```

4. In the app's `.env.local`, set `VOICE_PROVIDER=selfhosted` (and optionally `SELFHOSTED_API_KEY`), then restart the Next.js dev server.

> CPU-only machines work but synthesize slowly (roughly real-time or slower on long text). A GPU with ~4 GB VRAM makes it near-instant. XTTS-v2 is released under the **Coqui Public Model License** — free for personal/non-commercial use; review it before commercial deployments.

### End-to-end flow

1. **Profile creation** with zero samples → the adapter returns a `pending-{userId}` placeholder and makes **no API call**; the profile shows `pending`.
2. **Sample upload → clone.** After each upload the adapter deletes the previous voice (best-effort), posts the full sample set to `POST /clone`, and stores the returned `xtts-…` id. Each re-upload replaces the local clone instead of orphaning it.
3. **Status.** `getVoiceProfileStatus` → `GET /voices/{id}` (`{ "status": "ready" }`); `pending-*` ids return `pending`, a 404 maps to `failed`.
4. **Generation.** `POST /tts/{id}` with `{ text, language, speed, stability }` returns WAV bytes. MP3 output is transcoded with FFmpeg (ID3 AI-disclosure metadata embedded), and the optional audible disclosure chime is prepended — both reuse the app's existing audio helpers.
5. **Deletion.** `DELETE /voices/{id}` removes the local clone and its embedding; 404s are treated as success.

### Wrapper API (implement your own model by matching this contract)

```
POST   {base}/clone          multipart: files[] + name        -> { "voice_id": "…" }
GET    {base}/voices/{id}                                     -> { "status": "ready" }
POST   {base}/tts/{id}       json: text, language, speed, stability -> 44.1 kHz WAV bytes
DELETE {base}/voices/{id}                                      -> 204
GET    {base}/health                                          -> { "ok": true }
```

Return audio bytes directly and let the app handle storage, metadata, and signed delivery. Sample bytes are available through `input.samples[i].readAudio()` and the previous remote id via `input.existingProviderProfileId`. Swap in any local TTS service (Piper, Coqui XTTS, …) by implementing the same four endpoints.

---

## Adding a new provider

1. Create `src/lib/providers/<name>.ts` implementing `VoiceProvider`.
2. Use `sample.readAudio()` to obtain sample bytes and `input.existingProviderProfileId` for rebuild/cleanup semantics.
3. Add the provider name to the `VOICE_PROVIDER` enum in `src/lib/env.ts` and construct it in `src/lib/providers/index.ts`.
4. Keep keys in environment variables only; sanitize provider error messages before surfacing them.
5. Test with the existing suites — the integration tests exercise the interface through the API, and `tests/unit-elevenlabs.test.ts` shows how to test an HTTP adapter with a mocked `fetch`.
