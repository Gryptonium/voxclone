/**
 * Pocket-only provider architecture tests (v1.2.0 consolidation).
 *
 * Proves the §17 acceptance points at the unit layer:
 *  - Pocket TTS is the active/registered provider (points 1, 2)
 *  - no Chatterbox provider is registered (point 8)
 *  - no OBI provider is registered (point 9)
 *  - no generation schema can select Chatterbox or OBI (points 10, 11)
 *  - preview and final both resolve to Pocket (points 3, 4, 5)
 *
 * All tests mock network/server behavior — no live inference required.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Capabilities + delivery mapping (pure, no mocks needed)
// ---------------------------------------------------------------------------

describe('provider capabilities', () => {
  it('exposes fast/CPU-oriented capabilities for pocket', async () => {
    const { capabilitiesForEngine } = await import('../src/lib/providers/capabilities');
    const caps = capabilitiesForEngine('pocket');
    expect(caps.voiceCloning).toBe(true);
    expect(caps.voiceEmbeddings).toBe(true);
    expect(caps.cpuOptimized).toBe(true);
    expect(caps.speedControl).toBe(false);
    expect(caps.exaggeration).toBe(false);
    expect(caps.cfgWeight).toBe(false);
  });

  it('has no capability entry for the removed chatterbox engine', async () => {
    const { PROVIDER_CAPABILITIES, capabilitiesForEngine } = await import('../src/lib/providers/capabilities');
    expect(PROVIDER_CAPABILITIES.chatterbox).toBeUndefined();
    expect(PROVIDER_CAPABILITIES.obi).toBeUndefined();
    // Removed engines get the same conservative default as any unknown id.
    for (const engine of ['chatterbox', 'obi']) {
      const caps = capabilitiesForEngine(engine);
      expect(caps.exaggeration).toBe(false);
      expect(caps.speedControl).toBe(false);
      expect(caps.seed).toBe(false);
    }
  });

  it('falls back conservatively for unknown engines', async () => {
    const { capabilitiesForEngine } = await import('../src/lib/providers/capabilities');
    const caps = capabilitiesForEngine('doesnotexist');
    expect(caps.voiceCloning).toBe(true);
    expect(caps.exaggeration).toBe(false);
    expect(caps.speedControl).toBe(false);
  });

  it('hides unsupported controls for pocket', async () => {
    const { formControlsForEngine } = await import('../src/lib/providers/capabilities');
    const pocket = formControlsForEngine('pocket');
    // Pocket natively supports none of these — the form must hide them all.
    expect(pocket.speed).toBe(false);
    expect(pocket.stability).toBe(false);
    expect(pocket.quality).toBe(false);
    expect(pocket.styleReferences).toBe(false);
    expect(pocket.pauseProfile).toBe(false);
    expect(pocket.cfgStrength).toBe(false);
    expect(pocket.seed).toBe(false);
    expect(pocket.fixDuration).toBe(false);
    expect(pocket.targetRms).toBe(false);
    expect(pocket.crossFade).toBe(false);
    expect(pocket.removeSilence).toBe(false);
    // FFmpeg post-processing still works.
    expect(pocket.pitch).toBe(true);
  });

  it('has no form-control entry for the removed engines', async () => {
    const { formControlsForEngine } = await import('../src/lib/providers/capabilities');
    // Removed engines behave like unknown engines: the full-form fallback
    // (hiding controls must never happen on missing data).
    for (const engine of ['chatterbox', 'obi']) {
      const controls = formControlsForEngine(engine);
      for (const value of Object.values(controls)) {
        expect(value).toBe(true);
      }
    }
  });

  it('falls back to the full form for unknown engines and missing data', async () => {
    const { formControlsForEngine } = await import('../src/lib/providers/capabilities');
    for (const engine of [null, undefined, 'doesnotexist']) {
      const controls = formControlsForEngine(engine);
      for (const value of Object.values(controls)) {
        expect(value).toBe(true);
      }
    }
  });

  it('resolves every mode to Pocket TTS — the sole engine (preview forced, final too)', async () => {
    const { resolveEngineForMode } = await import('../src/lib/providers/capabilities');
    // Preview ALWAYS uses Pocket.
    expect(resolveEngineForMode('preview', 'pocket')).toBe('pocket');
    expect(resolveEngineForMode('preview', null)).toBe('pocket');
    expect(resolveEngineForMode('preview', undefined)).toBe('pocket');
    // Final also always resolves to Pocket; legacy removed-engine selections
    // collapse to Pocket (there is no engine left to route to instead).
    expect(resolveEngineForMode('final', 'pocket')).toBe('pocket');
    expect(resolveEngineForMode('final', 'chatterbox')).toBe('pocket');
    expect(resolveEngineForMode('final', 'obi')).toBe('pocket');
    expect(resolveEngineForMode('final', null)).toBe('pocket');
    expect(resolveEngineForMode('final', undefined)).toBe('pocket');
    // The mock provider survives as documented dev infrastructure only —
    // never a product engine, never advertised.
    expect(resolveEngineForMode('final', 'mock')).toBe('mock');
    expect(resolveEngineForMode('preview', 'mock')).toBe('pocket'); // previews still force Pocket
  });
});

describe('Director delivery → provider mapping', () => {
  it('drops unsupported controls for pocket without failing', async () => {
    const { mapDeliveryToProvider } = await import('../src/lib/providers/capabilities');
    const mapped = mapDeliveryToProvider(
      { speed: 0.9, exaggeration: 0.4, cfgWeight: 0.6, seed: 42 },
      'pocket',
    );
    // speed is dropped (Pocket has no native control), exaggeration/cfg/seed dropped
    expect(mapped.exaggeration).toBeUndefined();
    expect(mapped.cfgWeight).toBeUndefined();
    expect(mapped.seed).toBeUndefined();
    expect(mapped.ignored).toEqual(['speed', 'exaggeration', 'cfgWeight', 'seed']);
  });

  it('reports default speed as honored even without speedControl', async () => {
    const { mapDeliveryToProvider } = await import('../src/lib/providers/capabilities');
    const mapped = mapDeliveryToProvider({ speed: 1 }, 'pocket');
    expect(mapped.ignored).toEqual([]); // no-op speed is not an "ignored" warning
  });

  it('does not include negative/random seeds in ignored list', async () => {
    const { mapDeliveryToProvider } = await import('../src/lib/providers/capabilities');
    const mapped = mapDeliveryToProvider({ seed: -1 }, 'pocket');
    expect(mapped.ignored).toEqual([]);
  });

  it('maps pitch shift for pocket (FFmpeg post-processing)', async () => {
    const { mapDeliveryToProvider } = await import('../src/lib/providers/capabilities');
    expect(mapDeliveryToProvider({ pitchSemitones: 2 }, 'pocket').pitchSemitones).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Registry: engine resolution — Pocket only, removed engines unresolvable
// ---------------------------------------------------------------------------

describe('provider registry (Pocket-only)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  function mockEnv() {
    vi.doMock('../src/lib/env', () => ({
      env: {
        VOICE_PROVIDER: 'mock',
        POCKET_BASE_URL: 'http://127.0.0.1:8010',
        POCKET_API_KEY: '',
        ELEVENLABS_API_KEY: '',
        SELFHOSTED_BASE_URL: 'http://127.0.0.1:8000',
        SELFHOSTED_API_KEY: '',
      },
    }));
  }

  it('resolves the pocket provider by engine id', async () => {
    mockEnv();
    const { getProviderForEngine } = await import('../src/lib/providers');
    const provider = getProviderForEngine('pocket');
    expect(provider.id).toBe('pocket');
    expect(provider.displayName).toContain('Pocket');
  });

  it('lists ONLY Pocket TTS — no chatterbox, no obi (points 8, 9)', async () => {
    mockEnv();
    const { listAvailableEngines } = await import('../src/lib/providers');
    const engines = listAvailableEngines();
    const ids = engines.map((e) => e.id);
    expect(ids).toEqual(['pocket']);
    expect(ids).not.toContain('chatterbox');
    expect(ids).not.toContain('obi');
    const pocket = engines.find((e) => e.id === 'pocket');
    expect(pocket?.available).toBe(true);
  });

  it('cannot instantiate a Chatterbox provider — removed from the registry (point 8)', async () => {
    mockEnv();
    const { getProviderForEngine } = await import('../src/lib/providers');
    expect(() => getProviderForEngine('chatterbox')).toThrow(/Unknown TTS engine: chatterbox/);
  });

  it('cannot instantiate an OBI provider — removed from the registry (point 9)', async () => {
    mockEnv();
    const { getProviderForEngine } = await import('../src/lib/providers');
    expect(() => getProviderForEngine('obi')).toThrow(/Unknown TTS engine: obi/);
  });

  it('throws a clear error for unknown engines', async () => {
    mockEnv();
    const { getProviderForEngine } = await import('../src/lib/providers');
    expect(() => getProviderForEngine('not-an-engine')).toThrow(/Unknown TTS engine/);
  });

  it('the removed provider modules no longer exist on disk', async () => {
    const { existsSync } = await import('node:fs');
    const path = await import('node:path');
    expect(existsSync(path.join(process.cwd(), 'src/lib/providers/chatterbox.ts'))).toBe(false);
    expect(existsSync(path.join(process.cwd(), 'src/lib/providers/obi.ts'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Pocket provider adapter (HTTP mocked)
// ---------------------------------------------------------------------------

describe('PocketTTSVoiceProvider', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  type PocketModule = typeof import('../src/lib/providers/pocket');
  type AnyProvider = Omit<InstanceType<PocketModule['PocketTTSVoiceProvider']>, 'request'> & {
    request: ReturnType<typeof vi.fn>;
  };

  async function makeProvider(): Promise<AnyProvider> {
    const { PocketTTSVoiceProvider } = await import('../src/lib/providers/pocket');
    return new PocketTTSVoiceProvider('http://127.0.0.1:8010') as unknown as AnyProvider;
  }

  function mockFetchOnce(body: BodyInit | null, status = 200, headers: Record<string, string> = {}) {
    return vi.fn().mockResolvedValue(new Response(body, { status, headers }));
  }

  it('creates a voice from a single reference sample and returns a pocket id', async () => {
    const provider = await makeProvider();
    vi.spyOn(provider, "request").mockImplementation(
      mockFetchOnce(JSON.stringify({ voice_id: 'pocket-abc123' })) as never,
    );

    const result = await provider.createVoiceProfile({
      externalUserId: 'u1',
      name: 'Gryptonium',
      speakerName: 'Gryptonium',
      samples: [
        { id: 's1', durationSeconds: 12.5, format: 'wav', readAudio: async () => Buffer.from('wav-bytes') },
      ],
    });
    expect(result.providerProfileId).toBe('pocket-abc123');
    expect(result.status.status).toBe('ready');
  });

  it('returns pending without samples (no server call)', async () => {
    const provider = await makeProvider();
    const result = await provider.createVoiceProfile({
      externalUserId: 'u1',
      name: 'X',
      speakerName: 'X',
      samples: [],
    });
    expect(result.status.status).toBe('pending');
    expect(result.providerProfileId).toMatch(/^pending-/);
  });

  it('throws a descriptive error when the server returns a voice error', async () => {
    const provider = await makeProvider();
    vi.spyOn(provider, "request").mockRejectedValue(
      new (await import('../src/lib/errors')).ApiError(502, 'PROVIDER_ERROR', 'Local Pocket TTS server error (500).'),
    );
    await expect(
      provider.createVoiceProfile({
        externalUserId: 'u1',
        name: 'X',
        speakerName: 'X',
        samples: [{ id: 's1', durationSeconds: 1, format: 'wav', readAudio: async () => Buffer.from('x') }],
      }),
    ).rejects.toThrow(/Pocket TTS server error/);
  });

  it('reports failed status for vanished voices', async () => {
    const provider = await makeProvider();
    vi.spyOn(provider, "request").mockImplementation(
      mockFetchOnce(JSON.stringify({ detail: 'Voice not found' }), 404) as never,
    );
    const status = await provider.getVoiceProfileStatus('pocket-gone');
    expect(status.status).toBe('failed');
  });

  it('reports pending for pending- prefixed ids without calling the server', async () => {
    const provider = await makeProvider();
    const status = await provider.getVoiceProfileStatus('pending-123');
    expect(status.status).toBe('pending');
  });

  it('health never throws — reports ok:false on network failure', async () => {
    const provider = await makeProvider();
    vi.spyOn(provider, "request").mockRejectedValue(new Error('ECONNREFUSED'));
    const health = await provider.health();
    expect(health.ok).toBe(false);
    expect(health.detail).toContain('Could not reach');
  });

  it('health reports model_loaded state', async () => {
    const provider = await makeProvider();
    vi.spyOn(provider, "request").mockImplementation(
      mockFetchOnce(JSON.stringify({ ok: true, model_loaded: true, sample_rate: 24000 })) as never,
    );
    const health = await provider.health();
    expect(health.ok).toBe(true);
    expect(health.detail).toContain('24');
  });

  it('treats delete of a missing voice as idempotent success', async () => {
    const provider = await makeProvider();
    vi.spyOn(provider, "request").mockImplementation(
      mockFetchOnce(null, 404) as never,
    );
    await expect(provider.deleteVoiceProfile('pocket-gone')).resolves.toBeUndefined();
  });

  it('skips delete for pending- prefixed ids', async () => {
    const provider = await makeProvider();
    const spy = vi.spyOn(provider, "request");
    await provider.deleteVoiceProfile('pending-1');
    expect(spy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Segment fingerprinting: engine separation in the cache
// ---------------------------------------------------------------------------

describe('segmentFingerprint engine separation', () => {
  it('produces different fingerprints for different engine keys (cache collision guard)', async () => {
    const { segmentFingerprint } = await import('../src/lib/director/generation');
    const segment = {
      id: 1,
      text: 'Artificial intelligence is changing cybersecurity.',
      purpose: 'general',
      tone: 'neutral',
      speed: 1,
      energy: 'medium',
      emphasis: [],
      pauseAfterMs: 0,
    };
    const fpPocket = segmentFingerprint(segment as never, 'voice-1', 'pocket');
    // Legacy chatterbox rows keep addressable fingerprints (historical cache
    // compatibility) — they are data keys, not an executable engine route.
    const fpChatterbox = segmentFingerprint(segment as never, 'voice-1', 'chatterbox');
    const fpChatterboxAgain = segmentFingerprint(segment as never, 'voice-1', 'chatterbox');
    expect(fpPocket).not.toBe(fpChatterbox);
    expect(fpChatterbox).toBe(fpChatterboxAgain); // deterministic within an engine key
  });

  it('defaults to pocket (the sole engine)', async () => {
    const { segmentFingerprint } = await import('../src/lib/director/generation');
    const segment = {
      id: 1, text: 'x', purpose: 'general', tone: 'neutral', speed: 1,
      energy: 'medium', emphasis: [], pauseAfterMs: 0,
    };
    expect(segmentFingerprint(segment as never, 'v')).toBe(segmentFingerprint(segment as never, 'v', 'pocket'));
  });
});

// ---------------------------------------------------------------------------
// Per-engine providerData on voice profiles
// ---------------------------------------------------------------------------

describe('providerData helpers', () => {
  it('parses valid JSON into engine entries', async () => {
    const { parseProviderData } = await import('../src/lib/providers/profile-data');
    const data = parseProviderData(JSON.stringify({
      pocket: { providerProfileId: 'pocket-1', providerName: 'pocket' },
    }));
    expect(data.pocket?.providerProfileId).toBe('pocket-1');
  });

  it('treats corrupt JSON as empty (never throws)', async () => {
    const { parseProviderData } = await import('../src/lib/providers/profile-data');
    expect(parseProviderData('{broken')).toEqual({});
    expect(parseProviderData(null)).toEqual({});
    expect(parseProviderData(undefined)).toEqual({});
  });

  it('resolves from providerData first, then falls back to the legacy id', async () => {
    const { resolveProviderProfileId } = await import('../src/lib/providers/profile-data');
    // providerData wins
    expect(resolveProviderProfileId('pocket', 'chatterbox', 'cb-legacy', {
      pocket: { providerProfileId: 'pocket-new', providerName: 'pocket' },
    })).toBe('pocket-new');
    // Historical rows created on a removed engine keep their stored id
    // readable (data preservation); nothing can execute through it because
    // no provider for that id exists anymore.
    expect(resolveProviderProfileId('chatterbox', 'chatterbox', 'cb-legacy', {})).toBe('cb-legacy');
    // nothing known for the engine
    expect(resolveProviderProfileId('pocket', 'chatterbox', 'cb-legacy', {})).toBeNull();
  });

  it('serializes round-trip', async () => {
    const { parseProviderData, serializeProviderData } = await import('../src/lib/providers/profile-data');
    const original = { pocket: { providerProfileId: 'p1', providerName: 'pocket', updatedAt: 't' } };
    expect(parseProviderData(serializeProviderData(original))).toEqual(original);
  });
});

// ---------------------------------------------------------------------------
// Engine validation at the API boundary
// ---------------------------------------------------------------------------

describe('generate schema rejects removed engines (points 10, 11)', () => {
  it('pocket is the only valid engine value', async () => {
    const { generateSchema } = await import('../src/lib/validation');
    const base = { voiceProfileId: '00000000-0000-0000-0000-000000000000', text: 'hello world' };
    expect(generateSchema.safeParse({ ...base, engine: 'pocket' }).success).toBe(true);
    expect(generateSchema.safeParse({ ...base }).success).toBe(true); // optional → defaults server-side to Pocket
    expect(generateSchema.safeParse({ ...base, engine: 'chatterbox' }).success).toBe(false);
    expect(generateSchema.safeParse({ ...base, engine: 'obi' }).success).toBe(false);
    expect(generateSchema.safeParse({ ...base, engine: 'gpt-voice' }).success).toBe(false);
  });
});
