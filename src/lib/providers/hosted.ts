import 'server-only';
import { ApiError, log } from '../errors';
import { convertToMp3, normalizeToWav, prependDisclosure } from '../audio';
import { AUDIO_MIME, AUDIO_EXT } from '../constants';
import type {
  CreateVoiceInput,
  GenerateSpeechInput,
  GeneratedSpeech,
  OutputFormat,
  ProviderHealth,
  ProviderVoiceStatus,
  VoiceProvider,
} from './types';

/**
 * ElevenLabsVoiceProvider — production adapter for the ElevenLabs voice
 * cloning API (https://elevenlabs.io). Configure:
 *
 *   VOICE_PROVIDER=elevenlabs
 *   ELEVENLABS_API_KEY=sk_…
 *   ELEVENLABS_MODEL_ID=eleven_multilingual_v2
 *
 * Flow (all server-side; the key never reaches the browser):
 *   1. Profile created with zero samples → no API call, status "pending"
 *      (providerProfileId is a local `pending-{userId}` placeholder).
 *   2. Each sample upload calls createVoiceProfile again with the current
 *      sample set. Samples are fetched from the app's storage via
 *      `readAudio()` and uploaded to POST /v1/voices/add (multipart). The
 *      previous remote voice (existingProviderProfileId) is deleted first so
 *      re-uploads rebuild the clone instead of orphaning old voices.
 *   3. getVoiceProfileStatus → GET /v1/voices/{id} (404 → "failed").
 *   4. generateSpeech → POST /v1/text-to-speech/{voiceId} (MP3 by default;
 *      WAV is transcoded with FFmpeg when requested). The audible
 *      AI-disclosure chime is prepended when requested and FFmpeg is present.
 *   5. deleteVoiceProfile → DELETE /v1/voices/{id}.
 */
export class ElevenLabsVoiceProvider implements VoiceProvider {
  readonly id = 'elevenlabs';
  readonly displayName = 'ElevenLabs (hosted voice cloning)';

  private readonly base = 'https://api.elevenlabs.io/v1';

  constructor(
    private readonly apiKey: string,
    private readonly modelId: string
  ) {}

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}`, {
        ...init,
        signal: AbortSignal.timeout(60_000),
        headers: {
          'xi-api-key': this.apiKey,
          ...(init.headers ?? {}),
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message.slice(0, 200) : 'network error';
      throw new ApiError(502, 'PROVIDER_ERROR', 'Could not reach the voice provider.', { detail: message });
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      throw new ApiError(502, 'PROVIDER_ERROR', `Voice provider error (${res.status}).`, {
        status: res.status,
        detail,
      });
    }
    return res;
  }

  async createVoiceProfile(input: CreateVoiceInput): Promise<{ providerProfileId: string; status: ProviderVoiceStatus }> {
    if (input.samples.length === 0) {
      // Nothing to clone yet — no remote call. The profile stays "pending"
      // until the first sample upload triggers a real clone.
      return { providerProfileId: `pending-${input.externalUserId}`, status: { status: 'pending' } };
    }

    // Rebuild semantics: remove the previous remote voice so sample changes
    // replace the clone instead of accumulating orphaned voices.
    if (input.existingProviderProfileId && !input.existingProviderProfileId.startsWith('pending-')) {
      try {
        await this.deleteVoiceProfile(input.existingProviderProfileId);
      } catch (err) {
        // Best-effort cleanup; the new clone is created regardless. Log so
        // silently orphaned remote voices stay traceable.
        log('warn', 'elevenlabs: could not delete previous voice', {
          message: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
        });
      }
    }

    const form = new FormData();
    form.set('name', `${input.speakerName} (VoxClone ${input.externalUserId.slice(0, 8)})`);

    let uploaded = 0;
    for (const sample of input.samples) {
      const audio = await sample.readAudio?.().catch(() => undefined);
      if (!audio || audio.length === 0) continue;
      const mime = AUDIO_MIME[sample.format] ?? 'audio/wav';
      const ext = AUDIO_EXT[sample.format] ?? '.wav';
      form.append('files', new Blob([audio as BlobPart], { type: mime }), `sample-${sample.id.slice(0, 8)}${ext}`);
      uploaded += 1;
    }
    if (uploaded === 0) {
      throw new ApiError(502, 'PROVIDER_ERROR', 'No readable sample audio was available to clone.');
    }
    form.set('description', `Created via VoxClone Studio — consented voice cloning. ${uploaded} sample(s).`);

    const res = await this.request('/voices/add', { method: 'POST', body: form });
    const json = (await res.json()) as { voice_id?: string };
    if (!json.voice_id) {
      throw new ApiError(502, 'PROVIDER_ERROR', 'Voice provider did not return a voice id.');
    }
    return {
      providerProfileId: json.voice_id,
      status: { status: 'ready', detail: `Cloned from ${uploaded} sample(s) on ElevenLabs.` },
    };
  }

  async getVoiceProfileStatus(providerProfileId: string): Promise<ProviderVoiceStatus> {
    if (providerProfileId.startsWith('pending-')) {
      return { status: 'pending', detail: 'Waiting for voice samples.' };
    }
    try {
      const res = await this.request(`/voices/${providerProfileId}`);
      const json = (await res.json()) as { name?: string };
      return json.name
        ? { status: 'ready', detail: 'Voice available on ElevenLabs.' }
        : { status: 'failed', detail: 'Voice not found on the provider.' };
    } catch (err) {
      if (isProvider404(err)) {
        return { status: 'failed', detail: 'Voice no longer exists on the provider.' };
      }
      throw err;
    }
  }

  async generateSpeech(input: GenerateSpeechInput): Promise<GeneratedSpeech> {
    const res = await this.request(`/text-to-speech/${input.providerProfileId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({
        text: input.text,
        model_id: this.modelId,
        voice_settings: {
          stability: input.stability,
          similarity_boost: 0.75,
          style: 0.0,
          use_speaker_boost: true,
        },
      }),
    });
    let audio = Buffer.from(await res.arrayBuffer());
    let format: OutputFormat = 'mp3';

    // WAV output requires transcoding (the v1 TTS endpoint returns MP3).
    if (input.outputFormat === 'wav') {
      const { buffer, normalized } = await normalizeToWav(audio);
      if (normalized) {
        audio = buffer;
        format = 'wav';
      }
    }

    // Audible AI disclosure (requires FFmpeg; otherwise metadata disclosure only).
    let audibleDisclosureApplied = false;
    if (input.includeAudibleDisclosure) {
      const withChime = await prependDisclosure(audio, format);
      if (withChime) {
        audio = withChime.buffer;
        format = withChime.format;
        audibleDisclosureApplied = true;
      }
    }

    // Duration estimate when the provider does not return one:
    // MP3 ≈ 128 kbps, WAV (44.1 kHz mono 16-bit) = 88 200 bytes/s.
    const durationSeconds =
      format === 'wav' ? audio.length / (44100 * 2) : (audio.length * 8) / 128_000;

    return {
      audio,
      durationSeconds,
      format,
      metadata: { comment: 'AI-generated speech via VoxClone Studio' },
      providerName: this.id,
      audibleDisclosureApplied,
    };
  }

  async deleteVoiceProfile(providerProfileId: string): Promise<void> {
    if (providerProfileId.startsWith('pending-')) return;
    try {
      await this.request(`/voices/${providerProfileId}`, { method: 'DELETE' });
    } catch (err) {
      // Deleting an already-gone voice is not an error.
      if (!isProvider404(err)) throw err;
    }
  }
}

function isProvider404(err: unknown): boolean {
  return err instanceof ApiError && (err.details as { status?: number } | undefined)?.status === 404;
}

/**
 * SelfHostedVoiceProvider — adapter for a self-hosted open-source voice model
 * (e.g. Coqui XTTS-v2) exposed through the small HTTP wrapper shipped in
 * `selfhosted/server.py`. Configure:
 *
 *   VOICE_PROVIDER=selfhosted
 *   SELFHOSTED_BASE_URL=http://127.0.0.1:8000
 *   SELFHOSTED_API_KEY=            # optional; sent as Bearer when set
 *
 * Wrapper contract (see docs/PROVIDERS.md):
 *
 *   POST   {base}/clone          multipart: files[] + name  -> { voice_id }
 *   GET    {base}/voices/{id}                                -> { status }
 *   POST   {base}/tts/{id}       json: text, language, speed, stability -> WAV bytes
 *   DELETE {base}/voices/{id}                                -> 204
 *
 * The wrapper returns 44.1 kHz mono 16-bit PCM WAV, so the adapter can compute
 * exact durations (88 200 bytes/s) and transcode to MP3 with the app's FFmpeg
 * helpers when the studio requests MP3. Sample bytes are fetched via
 * `input.samples[i].readAudio()`; the previously stored remote id arrives as
 * `input.existingProviderProfileId` for rebuild/cleanup semantics.
 */
export class SelfHostedVoiceProvider implements VoiceProvider {
  readonly id = 'selfhosted';
  readonly displayName = 'Self-hosted open-source model (local)';

  constructor(
    base: string,
    private readonly apiKey = ''
  ) {
    // Tolerate a trailing slash in SELFHOSTED_BASE_URL (e.g. "…/8000/").
    this.base = base.replace(/\/+$/, '');
  }

  private readonly base: string;

  private async request(path: string, init: RequestInit = {}, timeoutMs = 120_000): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}`, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
          ...(init.headers ?? {}),
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message.slice(0, 200) : 'network error';
      throw new ApiError(502, 'PROVIDER_ERROR', 'Could not reach the local voice server.', { detail: message });
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      throw new ApiError(502, 'PROVIDER_ERROR', `Local voice server error (${res.status}).`, {
        status: res.status,
        detail,
      });
    }
    return res;
  }

  async createVoiceProfile(input: CreateVoiceInput): Promise<{ providerProfileId: string; status: ProviderVoiceStatus }> {
    if (input.samples.length === 0) {
      // Nothing to clone yet — no remote call. The profile stays "pending"
      // until the first sample upload triggers a real clone.
      return { providerProfileId: `pending-${input.externalUserId}`, status: { status: 'pending' } };
    }

    // Rebuild semantics: remove the previous remote voice so sample changes
    // replace the clone instead of accumulating orphaned voices.
    if (input.existingProviderProfileId && !input.existingProviderProfileId.startsWith('pending-')) {
      try {
        await this.deleteVoiceProfile(input.existingProviderProfileId);
      } catch (err) {
        log('warn', 'selfhosted: could not delete previous voice', {
          message: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
        });
      }
    }

    const form = new FormData();
    form.set('name', `${input.speakerName} (VoxClone ${input.externalUserId.slice(0, 8)})`);

    let uploaded = 0;
    for (const sample of input.samples) {
      const audio = await sample.readAudio?.().catch(() => undefined);
      if (!audio || audio.length === 0) continue;
      const mime = AUDIO_MIME[sample.format] ?? 'audio/wav';
      const ext = AUDIO_EXT[sample.format] ?? '.wav';
      form.append('files', new Blob([audio as BlobPart], { type: mime }), `sample-${sample.id.slice(0, 8)}${ext}`);
      uploaded += 1;
    }
    if (uploaded === 0) {
      throw new ApiError(502, 'PROVIDER_ERROR', 'No readable sample audio was available to clone.');
    }

    // The first clone can trigger the model download + load, so allow up to
    // several minutes (same as generation).
    const res = await this.request('/clone', { method: 'POST', body: form }, 300_000);
    const json = (await res.json()) as { voice_id?: string };
    if (!json.voice_id) {
      throw new ApiError(502, 'PROVIDER_ERROR', 'Local voice server did not return a voice id.');
    }
    return {
      providerProfileId: json.voice_id,
      status: { status: 'ready', detail: `Cloned from ${uploaded} sample(s) on the local model.` },
    };
  }

  async getVoiceProfileStatus(providerProfileId: string): Promise<ProviderVoiceStatus> {
    if (providerProfileId.startsWith('pending-')) {
      return { status: 'pending', detail: 'Waiting for voice samples.' };
    }
    try {
      const res = await this.request(`/voices/${providerProfileId}`, {}, 15_000);
      const json = (await res.json()) as { status?: string; detail?: string };
      return json.status === 'ready'
        ? { status: 'ready', detail: json.detail ?? 'Voice available on the local model.' }
        : { status: 'failed', detail: json.detail ?? 'Voice not ready on the local model.' };
    } catch (err) {
      if (isProvider404(err)) {
        return { status: 'failed', detail: 'Voice no longer exists on the local model.' };
      }
      throw err;
    }
  }

  async generateSpeech(input: GenerateSpeechInput): Promise<GeneratedSpeech> {
    const res = await this.request(`/tts/${input.providerProfileId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'audio/wav' },
      body: JSON.stringify({
        text: input.text,
        language: input.language,
        speed: input.speed,
        stability: input.stability,
      }),
    }, 300_000); // first synthesis loads the model — allow several minutes
    let audio = Buffer.from(await res.arrayBuffer());
    if (audio.length === 0) {
      throw new ApiError(502, 'PROVIDER_ERROR', 'The local voice server returned empty audio.');
    }

    // The wrapper always returns 44.1 kHz mono 16-bit WAV, so the duration is
    // exact (88 200 bytes/s) and stays accurate even after conversion below.
    let durationSeconds = audio.length / (44100 * 2);
    let format: OutputFormat = 'wav';

    // MP3 output is transcoded here (the wrapper only produces WAV) with the
    // AI-disclosure ID3 metadata embedded during the transcode.
    if (input.outputFormat === 'mp3') {
      audio = await convertToMp3(audio, {
        comment: 'AI-generated speech via VoxClone Studio',
        ISFT: 'VoxClone Studio 1.0 (selfhosted provider)',
      });
      format = 'mp3';
    }

    // Audible AI disclosure (requires FFmpeg; otherwise metadata disclosure only).
    let audibleDisclosureApplied = false;
    if (input.includeAudibleDisclosure) {
      const withChime = await prependDisclosure(audio, format);
      if (withChime) {
        audio = withChime.buffer;
        format = withChime.format;
        audibleDisclosureApplied = true;
        durationSeconds = format === 'wav' ? audio.length / (44100 * 2) : (audio.length * 8) / 192_000;
      }
    }

    return {
      audio,
      durationSeconds,
      format,
      metadata: { comment: 'AI-generated speech via VoxClone Studio' },
      providerName: this.id,
      audibleDisclosureApplied,
    };
  }

  async deleteVoiceProfile(providerProfileId: string): Promise<void> {
    if (providerProfileId.startsWith('pending-')) return;
    try {
      await this.request(`/voices/${providerProfileId}`, { method: 'DELETE' }, 15_000);
    } catch (err) {
      // Deleting an already-gone voice is not an error.
      if (!isProvider404(err)) throw err;
    }
  }

  /** Live liveness probe — GET {base}/health with a short timeout. Never throws. */
  async health(): Promise<ProviderHealth> {
    try {
      await this.request('/health', {}, 8_000);
      return { ok: true, detail: 'Local voice server is reachable.' };
    } catch {
      return { ok: false, detail: 'Could not reach the local voice server.' };
    }
  }
}
