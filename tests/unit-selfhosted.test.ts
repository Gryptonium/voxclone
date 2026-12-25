import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SelfHostedVoiceProvider } from '@/lib/providers/hosted';
import type { CreateVoiceInput } from '@/lib/providers/types';
import { synthesizeSpeech } from '@/lib/audio';

const BASE = 'http://127.0.0.1:8000';
// A real (small) WAV so MP3 conversion and duration math behave truthfully.
const SAMPLE_WAV = synthesizeSpeech({ text: 'Sample audio for the local voice server.', includeDisclosure: false }).buffer;
const TTS_WAV = synthesizeSpeech({ text: 'Hello from the local model.', includeDisclosure: false }).buffer;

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

function stubFetch(calls: RecordedCall[], headers: Record<string, string> = {}): void {
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
      const url = String(input);
      calls.push({
        url,
        method: init.method ?? 'GET',
        headers: new Headers({ ...headers, ...(init.headers as Record<string, string>) }),
        body: (init.body as BodyInit | null) ?? null,
      });
      if (url.endsWith('/clone')) {
        return new Response(JSON.stringify({ voice_id: 'voice-xyz' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/tts/')) {
        return new Response(new Uint8Array(TTS_WAV), {
          status: 200,
          headers: { 'Content-Type': 'audio/wav' },
        });
      }
      if (url.endsWith('/voices/voice-xyz')) {
        return new Response(JSON.stringify({ status: 'ready', detail: 'Voice available on the local model.' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    }
  );
}

describe('SelfHostedVoiceProvider (mocked fetch)', () => {
  const provider = new SelfHostedVoiceProvider(BASE, 'local-secret');
  let calls: RecordedCall[] = [];

  beforeEach(() => {
    calls = [];
    stubFetch(calls);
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

  it('uploads real samples to /clone as multipart with the bearer token and returns the voice id', async () => {
    const result = await provider.createVoiceProfile(makeInput());
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe(`${BASE}/clone`);
    expect(call.headers.get('authorization')).toBe('Bearer local-secret');
    expect(call.body).toBeInstanceOf(FormData);
    const form = call.body as FormData;
    const files = form.getAll('files');
    expect(files.length).toBe(2);
    expect(String(form.get('name'))).toContain('Jane Doe');
    expect(result.providerProfileId).toBe('voice-xyz');
    expect(result.status.status).toBe('ready');
  });

  it('deletes the previous remote voice before re-cloning', async () => {
    await provider.createVoiceProfile(makeInput({ existingProviderProfileId: 'voice-old' }));
    expect(calls.map((c) => c.method)).toEqual(['DELETE', 'POST']);
    expect(calls[0].url).toBe(`${BASE}/voices/voice-old`);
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

  it('generates WAV speech with the expected request body and exact duration', async () => {
    const gen = await provider.generateSpeech({
      providerProfileId: 'voice-xyz',
      text: 'Hello from the local model.',
      language: 'en-US',
      speed: 1.1,
      stability: 0.6,
      outputFormat: 'wav',
      includeAudibleDisclosure: false,
    });
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.method).toBe('POST');
    expect(call.url).toBe(`${BASE}/tts/voice-xyz`);
    const body = JSON.parse(String(call.body)) as { text: string; language: string; speed: number; stability: number };
    expect(body.text).toBe('Hello from the local model.');
    expect(body.language).toBe('en-US');
    expect(body.speed).toBe(1.1);
    expect(body.stability).toBe(0.6);
    expect(gen.format).toBe('wav');
    expect(gen.audio.length).toBe(TTS_WAV.length);
    expect(gen.durationSeconds).toBeCloseTo(TTS_WAV.length / (44100 * 2), 4);
    expect(gen.providerName).toBe('selfhosted');
    expect(gen.audibleDisclosureApplied).toBe(false);
  });

  it('transcodes WAV output to MP3 when requested', async () => {
    const gen = await provider.generateSpeech({
      providerProfileId: 'voice-xyz',
      text: 'Convert me to mp3.',
      language: 'en',
      speed: 1,
      stability: 0.5,
      outputFormat: 'mp3',
      includeAudibleDisclosure: false,
    });
    expect(gen.format).toBe('mp3');
    expect(gen.audio.subarray(0, 3).toString('latin1')).toBe('ID3');
    expect(gen.durationSeconds).toBeGreaterThan(0);
  });

  it('maps provider failures to structured 502 errors', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ detail: 'model not loaded' }), { status: 502 }));
    await expect(
      provider.generateSpeech({
        providerProfileId: 'v',
        text: 'This request will be rejected.',
        language: 'en',
        speed: 1,
        stability: 0.5,
        outputFormat: 'wav',
        includeAudibleDisclosure: false,
      })
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR', status: 502 });
  });

  it('reports a voice that no longer exists as failed and tolerates it on delete', async () => {
    vi.stubGlobal('fetch', async () => new Response('voice not found', { status: 404 }));
    const status = await provider.getVoiceProfileStatus('voice-gone');
    expect(status.status).toBe('failed');
    await expect(provider.deleteVoiceProfile('voice-gone')).resolves.toBeUndefined();
  });

  it('returns pending for placeholder ids without calling the server', async () => {
    const status = await provider.getVoiceProfileStatus('pending-user-123');
    expect(status.status).toBe('pending');
    expect(calls).toHaveLength(0);
  });

  it('probes /health and reports reachability without throwing', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    expect((await provider.health()).ok).toBe(true);

    // A dead server (network error) is reported as down, never thrown.
    vi.stubGlobal('fetch', async () => {
      throw new Error('ECONNREFUSED');
    });
    const down = await provider.health();
    expect(down.ok).toBe(false);
    expect(down.detail).toBeTruthy();
  });
});
