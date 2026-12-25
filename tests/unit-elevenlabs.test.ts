import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ElevenLabsVoiceProvider } from '@/lib/providers/hosted';
import type { CreateVoiceInput } from '@/lib/providers/types';

const SAMPLE_WAV = Buffer.from('RIFF-mock-sample-audio');

function makeInput(overrides: Partial<CreateVoiceInput> = {}): CreateVoiceInput {
  return {
    externalUserId: 'user-123',
    name: 'My Voice',
    speakerName: 'Jane Doe',
    samples: [
      { id: 'sample-1', durationSeconds: 5, format: 'wav', sha256: 'aaa', readAudio: async () => SAMPLE_WAV },
      { id: 'sample-2', durationSeconds: 4, format: 'mp3', sha256: 'bbb', readAudio: async () => SAMPLE_WAV },
    ],
    ...overrides,
  };
}

interface RecordedCall {
  url: string;
  method: string;
  headers: Headers;
  body: BodyInit | null;
}

describe('ElevenLabsVoiceProvider (mocked fetch)', () => {
  const provider = new ElevenLabsVoiceProvider('sk-test', 'eleven_multilingual_v2');
  let calls: RecordedCall[] = [];

  beforeEach(() => {
    calls = [];
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
        const url = String(input);
        calls.push({
          url,
          method: init.method ?? 'GET',
          headers: new Headers(init.headers),
          body: (init.body as BodyInit | null) ?? null,
        });
        if (url.includes('/voices/add')) {
          return new Response(JSON.stringify({ voice_id: 'voice-123' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/text-to-speech/')) {
          return new Response(Buffer.from('ID3-mock-mp3-bytes'), {
            status: 200,
            headers: { 'Content-Type': 'audio/mpeg' },
          });
        }
        if (url.includes('/voices/voice-123')) {
          return new Response(JSON.stringify({ name: 'Jane Doe (VoxClone user-123)' }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      }
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns a pending placeholder without any API call when there are no samples', async () => {
    const result = await provider.createVoiceProfile(makeInput({ samples: [] }));
    expect(result.providerProfileId).toBe('pending-user-123');
    expect(result.status.status).toBe('pending');
    expect(calls).toHaveLength(0);
  });

  it('uploads real samples to /v1/voices/add as multipart and returns the voice id', async () => {
    const result = await provider.createVoiceProfile(makeInput());
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe('https://api.elevenlabs.io/v1/voices/add');
    expect(call.headers.get('xi-api-key')).toBe('sk-test');
    expect(call.body).toBeInstanceOf(FormData);
    const form = call.body as FormData;
    const files = form.getAll('files');
    expect(files.length).toBe(2);
    expect(String(form.get('name'))).toContain('Jane Doe');
    expect(result.providerProfileId).toBe('voice-123');
    expect(result.status.status).toBe('ready');
  });

  it('deletes the previous remote voice before re-cloning', async () => {
    await provider.createVoiceProfile(makeInput({ existingProviderProfileId: 'voice-old' }));
    expect(calls.map((c) => c.method)).toEqual(['DELETE', 'POST']);
    expect(calls[0].url).toBe('https://api.elevenlabs.io/v1/voices/voice-old');
  });

  it('skips samples whose audio cannot be read', async () => {
    const result = await provider.createVoiceProfile(
      makeInput({
        samples: [
          { id: 's1', durationSeconds: 5, format: 'wav', readAudio: async () => Buffer.alloc(0) },
          { id: 's2', durationSeconds: 3, format: 'wav', readAudio: async () => SAMPLE_WAV },
        ],
      })
    );
    const form = calls[0].body as FormData;
    expect(form.getAll('files').length).toBe(1);
    expect(result.status.detail).toContain('1 sample');
  });

  it('generates speech with the expected request body and returns MP3 audio', async () => {
    const gen = await provider.generateSpeech({
      providerProfileId: 'voice-123',
      text: 'Hello from VoxClone Studio.',
      language: 'en-US',
      speed: 1,
      stability: 0.6,
      outputFormat: 'mp3',
      includeAudibleDisclosure: false,
    });
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe('https://api.elevenlabs.io/v1/text-to-speech/voice-123');
    const body = JSON.parse(String(call.body)) as {
      text: string;
      model_id: string;
      voice_settings: { stability: number; use_speaker_boost: boolean };
    };
    expect(body.text).toBe('Hello from VoxClone Studio.');
    expect(body.model_id).toBe('eleven_multilingual_v2');
    expect(body.voice_settings.stability).toBe(0.6);
    expect(body.voice_settings.use_speaker_boost).toBe(true);
    expect(gen.format).toBe('mp3');
    expect(gen.audio.length).toBeGreaterThan(0);
    expect(gen.durationSeconds).toBeGreaterThan(0);
    expect(gen.providerName).toBe('elevenlabs');
  });

  it('maps provider failures to structured 502 errors', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ detail: 'invalid api key' }), { status: 401 }));
    await expect(
      provider.generateSpeech({
        providerProfileId: 'v',
        text: 'This request will be rejected.',
        language: 'en-US',
        speed: 1,
        stability: 0.5,
        outputFormat: 'mp3',
        includeAudibleDisclosure: false,
      })
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR', status: 502 });
  });

  it('reports a remote voice that no longer exists as failed', async () => {
    vi.stubGlobal('fetch', async () => new Response('voice not found', { status: 404 }));
    const status = await provider.getVoiceProfileStatus('voice-gone');
    expect(status.status).toBe('failed');
  });
});
