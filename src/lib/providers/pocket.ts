import 'server-only';
import { Agent, fetch as undiciFetch, FormData as UndiciFormData } from 'undici';
import { ApiError, log } from '../errors';
import { convertToMp3, inspectAudio, parseWavInfo, prependDisclosure, shiftPitch } from '../audio';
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
 * PocketTTSVoiceProvider — adapter for the local Pocket TTS server
 * (Kyutai pocket-tts, served by selfhosted/pocket/server.py).
 *
 * Pocket is VoxClone's FAST / CPU engine: RTF ~0.4-0.6x on an i7 CPU,
 * 24 kHz mono output, zero-shot cloning from a single reference WAV and
 * reusable .safetensors voice embeddings (cached server-side per voice id).
 *
 * API surface (OpenAI-compatible subset):
 *   POST   {base}/voices            multipart: files[] + name -> { voice_id }
 *   GET    {base}/voices/{id}                                -> { status }
 *   DELETE {base}/voices/{id}                                -> 204
 *   POST   {base}/v1/audio/speech  form: input, voice, response_format,
 *                                          speed -> WAV bytes (24 kHz s16)
 *   GET    {base}/health                                    -> { ok, model_loaded }
 *
 * Capability notes (detected from the installed pocket-tts 3.0.2):
 *   - voiceCloning: yes, from a single reference file
 *   - voiceEmbeddings: yes (.safetensors cached per voice — the fast path)
 *   - streaming: the package supports it; the VoxClone job model does not
 *     need it yet, so the adapter uses full generation
 *   - speed/exaggeration/cfgWeight/style/seed: NOT supported natively —
 *     `speed` is accepted for API symmetry but ignored; unsupported Director
 *     controls are safely dropped by the capability mapper
 *   - pitch (post-processing FFmpeg) works exactly as for the local engines
 */
export class PocketTTSVoiceProvider implements VoiceProvider {
  readonly id = 'pocket';
  readonly displayName = 'Pocket TTS (fast local CPU model)';

  constructor(
    base: string,
    private readonly apiKey = ''
  ) {
    this.base = base.replace(/\/+$/, '');
  }

  private readonly base: string;

  private readonly dispatcher = new Agent({
    headersTimeout: 300_000, // 5 min — covers first model load (~10-20 s) + generation
    bodyTimeout: 300_000,
    connectTimeout: 10_000,
  });

  private async request(path: string, init: RequestInit = {}, timeoutMs = 300_000): Promise<Response> {
    let res: Response;
    try {
      const headers: Record<string, string> = {};
      if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
      if (init.headers) new Headers(init.headers).forEach((value, key) => (headers[key] = value));
      const raw = await undiciFetch(`${this.base}${path}`, {
        ...(init as unknown as Parameters<typeof undiciFetch>[1]),
        signal: AbortSignal.timeout(timeoutMs),
        dispatcher: this.dispatcher,
        headers,
      });
      res = raw as unknown as Response;
    } catch (err) {
      const message = err instanceof Error ? err.message.slice(0, 200) : 'network error';
      const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message.slice(0, 200) : '';
      throw new ApiError(502, 'PROVIDER_ERROR', 'Could not reach the local Pocket TTS server.', {
        detail: message,
        cause,
      });
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      throw new ApiError(502, 'PROVIDER_ERROR', `Local Pocket TTS server error (${res.status}).`, {
        status: res.status,
        detail,
      });
    }
    return res;
  }

  async createVoiceProfile(input: CreateVoiceInput): Promise<{ providerProfileId: string; status: ProviderVoiceStatus }> {
    if (input.samples.length === 0) {
      return { providerProfileId: `pending-${Date.now()}`, status: { status: 'pending', detail: 'Waiting for voice samples.' } };
    }
    const form = new UndiciFormData();
    form.append('name', input.name || input.speakerName || 'voxclone-voice');

    // Pocket clones from ONE reference; prefer the longest ready sample.
    const ordered = [...input.samples]
      .filter((s) => s.readAudio)
      .sort((a, b) => b.durationSeconds - a.durationSeconds);
    let uploaded = 0;
    for (const sample of ordered) {
      const audio = await sample.readAudio!();
      if (!audio?.length) continue;
      const mime = AUDIO_MIME[sample.format] ?? 'audio/wav';
      const ext = AUDIO_EXT[sample.format] ?? '.wav';
      form.append('files', new Blob([audio as BlobPart], { type: mime }), `sample-${sample.id.slice(0, 8)}${ext}`);
      uploaded += 1;
      break; // single reference is the supported cloning path
    }
    if (uploaded === 0) {
      throw new ApiError(502, 'PROVIDER_ERROR', 'No readable sample audio was available to clone.');
    }

    const res = await this.request('/voices', { method: 'POST', body: form as unknown as BodyInit }, 300_000);
    const json = (await res.json()) as { voice_id?: string; detail?: string };
    if (!json.voice_id) {
      throw new ApiError(502, 'PROVIDER_ERROR', 'Local Pocket TTS server did not return a voice id.');
    }
    return {
      providerProfileId: json.voice_id,
      status: { status: 'ready', detail: json.detail ?? 'Voice embedding cached on the local Pocket TTS model.' },
    };
  }

  async getVoiceProfileStatus(providerProfileId: string): Promise<ProviderVoiceStatus> {
    if (providerProfileId.startsWith('pending-')) {
      return { status: 'pending', detail: 'Waiting for voice samples.' };
    }
    try {
      const res = await this.request(`/voices/${encodeURIComponent(providerProfileId)}`, {}, 15_000);
      const json = (await res.json()) as { status?: string; detail?: string };
      return json.status === 'ready'
        ? { status: 'ready', detail: json.detail ?? 'Voice available on the local Pocket TTS model.' }
        : { status: 'failed', detail: json.detail ?? 'Voice not ready on the local Pocket TTS model.' };
    } catch (err) {
      if (isProvider404(err)) {
        return { status: 'failed', detail: 'Voice no longer exists on the local Pocket TTS model.' };
      }
      throw err;
    }
  }

  async generateSpeech(input: GenerateSpeechInput): Promise<GeneratedSpeech> {
    const body = new UndiciFormData();
    body.append('model', 'pocket');
    body.append('input', input.text);
    body.append('voice', input.providerProfileId);
    body.append('response_format', 'wav');
    body.append('speed', String(input.speed ?? 1));

    const res = await this.request(
      '/v1/audio/speech',
      { method: 'POST', body: body as unknown as BodyInit },
      300_000
    );
    let audio = Buffer.from(await res.arrayBuffer());
    if (audio.length === 0) {
      throw new ApiError(502, 'PROVIDER_ERROR', 'The local Pocket TTS server returned empty audio.');
    }

    // Post-processing pitch shift (duration preserved). Pocket has no native
    // pitch control, so like the pause profile this is FFmpeg post-work.
    if (input.pitchSemitones && Math.abs(input.pitchSemitones) >= 0.5) {
      const shifted = await shiftPitch(audio, input.pitchSemitones);
      if (shifted) audio = shifted;
      else log('warn', 'pocket: pitch shift skipped (FFmpeg unavailable or conversion failed)');
    }

    let format: OutputFormat = 'wav';

    if (input.outputFormat === 'mp3') {
      audio = await convertToMp3(audio, {
        comment: 'AI-generated speech via VoxClone Studio',
        ISFT: 'VoxClone Studio 1.0 (pocket provider)',
      });
      format = 'mp3';
    }

    let audibleDisclosureApplied = false;
    if (input.includeAudibleDisclosure) {
      const withChime = await prependDisclosure(audio, format);
      if (withChime) {
        audio = withChime.buffer;
        format = withChime.format;
        audibleDisclosureApplied = true;
      }
    }

    // Pocket outputs 24 kHz mono 16-bit PCM (48,000 bytes/sec). parseWavInfo
    // is authoritative; the byte-rate fallback matches that exact layout.
    const durationSeconds =
      format === 'wav'
        ? (() => {
            try {
              return parseWavInfo(audio).durationSeconds;
            } catch {
              return audio.length / 48_000;
            }
          })()
        : await (async () => {
            try {
              return (await inspectAudio(audio, 'generation.mp3', 'audio/mpeg')).durationSeconds;
            } catch {
              return (audio.length * 8) / 192_000;
            }
          })();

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
      await this.request(`/voices/${encodeURIComponent(providerProfileId)}`, { method: 'DELETE' }, 15_000);
    } catch (err) {
      if (!isProvider404(err)) throw err;
    }
  }

  /** Live liveness probe — GET {base}/health with a short timeout. Never throws. */
  async health(): Promise<ProviderHealth> {
    try {
      const res = await this.request('/health', {}, 8_000);
      const data = (await res.json()) as { ok?: boolean; model_loaded?: boolean; sample_rate?: number };
      return {
        ok: data.ok ?? false,
        detail: data.model_loaded
          ? `Pocket TTS model loaded (${data.sample_rate ?? 24000} Hz).`
          : 'Pocket TTS server reachable; model loads on first use.',
      };
    } catch {
      return { ok: false, detail: 'Could not reach the local Pocket TTS server.' };
    }
  }
}

function isProvider404(err: unknown): boolean {
  return err instanceof ApiError && (err.details as { status?: number } | undefined)?.status === 404;
}
