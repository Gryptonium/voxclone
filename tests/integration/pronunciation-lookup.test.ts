import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callRoute, cookieStore, csrfHeader, registerUser, resetDb } from './helpers';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { buildSynthesisDictionary, cachePronunciation, collectLookupCandidates, externalLookupWithUrl } from '@/lib/pronunciation-lookup';
import { lookupFromDictionary } from '@/lib/dictionary-lookup';
import { POST as upsertRoute } from '@/app/api/pronunciations/route';

beforeEach(async () => {
  cookieStore.clear();
  await resetDb();
  // The built-in dictionary adapter is disabled by default in the suite so
  // unrelated tests stay hermetic; tests that exercise it flip it on.
  env.VOCLONE_PRONUNCIATION_LOOKUP_ENABLED = false;
});

afterEach(() => {
  vi.unstubAllGlobals();
  env.VOCLONE_PRONUNCIATION_LOOKUP_ENABLED = false;
});

describe('collectLookupCandidates', () => {
  it('flags acronyms, brands, and long unknown words, skipping common short words', () => {
    const candidates = collectLookupCandidates('The NASA team met with VoxClone about kaffeeklatsch.', new Set());
    expect(candidates).toContain('nasa');
    expect(candidates).toContain('voxclone');
    expect(candidates).toContain('kaffeeklatsch');
    expect(candidates).not.toContain('the');
    expect(candidates).not.toContain('team');
  });
});

describe('buildSynthesisDictionary — priority chain', () => {
  it('user overrides beat the cache and every other tier', async () => {
    const { email } = await registerUser();
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    await callRoute(upsertRoute, '/api/pronunciations', {
      method: 'POST',
      headers: csrfHeader(),
      body: { word: 'xyzword', replacement: 'user-spelling' },
    });
    await cachePronunciation('xyzword', 'en-US', { ipa: '/ˈkæf.i.klɑːtʃ/', ttsText: 'cached-spelling', source: 'external' });

    const dict = await buildSynthesisDictionary({ userId: user.id, text: 'The xyzword matters.', language: 'en-US', providerId: 'mock' });
    expect(dict.xyzword).toBe('user-spelling');
  });

  it('serves cached lookups without a network round trip and persists new ones on demand', async () => {
    await cachePronunciation('kaffeeklatsch', 'en-US', { ipa: '/ˈkæf.i.klɑːtʃ/', ttsText: 'caw-fay-klatch', source: 'external' });
    const dict = await buildSynthesisDictionary({ text: 'They love kaffeeklatsch.', language: 'en-US', providerId: 'mock' });
    expect(dict.kaffeeklatsch).toBe('caw-fay-klatch');
    // The cache row carries the IPA and source for record-keeping.
    const row = await prisma.pronunciationCache.findUnique({ where: { word_language: { word: 'kaffeeklatsch', language: 'en-US' } } });
    expect(row?.ipa).toBe('/ˈkæf.i.klɑːtʃ/');
    expect(row?.source).toBe('external');
    expect(row?.isUserOverride).toBe(false);
  });

  it('context-aware heteronyms beat a context-free cache entry', async () => {
    await cachePronunciation('read', 'en-US', { ttsText: 'reed', source: 'external' });
    const dict = await buildSynthesisDictionary({ text: 'She has read the book.', language: 'en-US', providerId: 'mock' });
    expect(dict.read).toBe('red'); // past-tense context wins over the cached reading
  });

  it('leaves ambiguous heteronyms and unknown words untouched', async () => {
    const dict = await buildSynthesisDictionary({ text: 'I read and write.', language: 'en-US', providerId: 'mock' });
    expect('read' in dict).toBe(false);
  });

  it('keeps built-in dictionary entries', async () => {
    const dict = await buildSynthesisDictionary({ text: 'NVIDIA shipped ethernet cards.', language: 'en-US', providerId: 'mock' });
    expect(dict.nvidia).toBe('en-vee-dee-uh');
    expect(dict.ethernet).toBe('ee-ther-net');
  });
});

describe('externalLookupWithUrl', () => {
  it('parses a successful response (ipa + text)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ipa: '/ˈkæf.i.klɑːtʃ/', text: 'caw-fay-klatch' }), { status: 200 })));
    const hit = await externalLookupWithUrl('https://example.test/lookup', 'kaffeeklatsch', 'en-US', 500);
    expect(hit).toEqual({ ipa: '/ˈkæf.i.klɑːtʃ/', text: 'caw-fay-klatch' });
  });

  it('returns null on errors, timeouts, non-2xx, and malformed bodies — never throws', async () => {
    // Unreachable host → connection error → null.
    expect(await externalLookupWithUrl('http://127.0.0.1:1/lookup', 'word', 'en-US', 500)).toBeNull();
    // Non-2xx.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    expect(await externalLookupWithUrl('https://example.test/lookup', 'word', 'en-US', 500)).toBeNull();
    // Missing required "text" field.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ipa: '/x/' }), { status: 200 })));
    expect(await externalLookupWithUrl('https://example.test/lookup', 'word', 'en-US', 500)).toBeNull();
  });
});

describe('built-in dictionary adapter (Free Dictionary API)', () => {
  it('fetches IPA and converts it to a pronunciation-friendly respelling', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify([{ word: 'machine', phonetic: '/məˈʃiːn/', phonetics: [{ text: 'məˈʃiːn', audio: '' }], meanings: [] }]),
          { status: 200 }
        )
      )
    );
    const hit = await lookupFromDictionary('machine', 'en-US', 1000);
    expect(hit?.ipa).toBe('/məˈʃiːn/');
    expect(hit?.text).toBe('muhsheen');
  });

  it('returns null for 404s, missing IPA, network failures, and non-English — never throws', async () => {
    // Not in the dictionary (brands/names) → 404 with a title body.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ title: 'No Definitions Found' }), { status: 404 })));
    expect(await lookupFromDictionary('nvidia', 'en-US', 1000)).toBeNull();
    // Non-supported languages (e.g. Italian) return null without a request.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ title: 'Not Found' }), { status: 404 })));
    expect(await lookupFromDictionary('bonjour', 'it-IT', 1000)).toBeNull();
    // Network down → null, never a throw.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));
    expect(await lookupFromDictionary('machine', 'en-US', 1000)).toBeNull();
    // Entry with no phonetic data at all → null.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([{ word: 'x' }]), { status: 200 })));
    expect(await lookupFromDictionary('x', 'en-US', 1000)).toBeNull();
  });

  it('persists adapter hits through the full chain (dict entry + cache row)', async () => {
    env.VOCLONE_PRONUNCIATION_LOOKUP_ENABLED = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify([{ word: 'kaffeeklatsch', phonetic: '/ˈkæf.i.klɑːtʃ/' }]), { status: 200 })
      )
    );
    const dict = await buildSynthesisDictionary({ text: 'They love kaffeeklatsch.', language: 'en-US', providerId: 'mock' });
    expect(dict.kaffeeklatsch).toBe('kafeeklahch');
    const row = await prisma.pronunciationCache.findUnique({
      where: { word_language: { word: 'kaffeeklatsch', language: 'en-US' } },
    });
    expect(row?.ipa).toBe('/ˈkæf.i.klɑːtʃ/');
    expect(row?.ttsText).toBe('kafeeklahch');
    expect(row?.source).toBe('external');
  });

  it('serves the cached respelling on the next generation without another request', async () => {
    env.VOCLONE_PRONUNCIATION_LOOKUP_ENABLED = true;
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify([{ word: 'kaffeeklatsch', phonetic: '/ˈkæf.i.klɑːtʃ/' }]), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);
    await buildSynthesisDictionary({ text: 'They love kaffeeklatsch.', language: 'en-US', providerId: 'mock' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Second generation: cache serves it, no network.
    await buildSynthesisDictionary({ text: 'Kaffeeklatsch again.', language: 'en-US', providerId: 'mock' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('built-in dictionary adapter — Wiktionary (fr/de/es)', () => {
  it('fetches French IPA from Wiktionary and returns null when respelling fails', async () => {
    // bonjour: /bɔ̃.ʒuʁ/ — ɔ̃ (combining tilde) and ʁ are outside the
    // English respelling table, so the adapter correctly returns null.
    const fetchedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetchedUrls.push(url);
        return new Response(
          JSON.stringify({
            fr: {
              definitions: [],
              pronunciations: [{ ipa: '/bɔ̃.ʒuʁ/' }],
            },
          }),
          { status: 200 }
        );
      })
    );
    const hit = await lookupFromDictionary('bonjour', 'fr-FR', 1000);
    expect(hit).toBeNull();
    expect(fetchedUrls[0]).toContain('fr.wiktionary.org/api/rest_v1/page/definition/bonjour');
  });

  it('fetches German IPA from Wiktionary and converts it to respelling', async () => {
    // /ʃtʊl/ (Stuhl) — all phonemes (ʃ, t, ʊ, l) are in the table.
    const fetchedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetchedUrls.push(url);
        return new Response(
          JSON.stringify({
            de: {
              pronunciations: [{ ipa: '/ʃtʊl/' }],
            },
          }),
          { status: 200 }
        );
      })
    );
    const hit = await lookupFromDictionary('Stuhl', 'de-DE', 1000);
    expect(hit?.ipa).toBe('/ʃtʊl/');
    expect(hit?.text).toBe('shtuhl');
    expect(fetchedUrls[0]).toContain('de.wiktionary.org/api/rest_v1/page/definition/stuhl');
  });

  it('fetches Spanish IPA from Wiktionary and converts it to respelling', async () => {
    // /sɛs/ — all phonemes (s, ɛ) are in the table.
    const fetchedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetchedUrls.push(url);
        return new Response(
          JSON.stringify({
            es: {
              pronunciations: [{ ipa: '/sɛs/' }],
            },
          }),
          { status: 200 }
        );
      })
    );
    const hit = await lookupFromDictionary('ses', 'es-ES', 1000);
    expect(hit?.ipa).toBe('/sɛs/');
    expect(hit?.text).toBe('sehs');
    expect(fetchedUrls[0]).toContain('es.wiktionary.org/api/rest_v1/page/definition/ses');
  });

  it('returns null for Wiktionary 404s and network errors — never throws', async () => {
    // Word not found on Wiktionary.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ title: 'Not found' }), { status: 404 })));
    expect(await lookupFromDictionary('zzzzz', 'fr-FR', 1000)).toBeNull();
    // Network down.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));
    expect(await lookupFromDictionary('bonjour', 'fr-FR', 1000)).toBeNull();
  });

  it('uses IPA from definitions when top-level pronunciations are absent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            es: {
              definitions: [
                {
                  pronunciations: [{ ipa: '/sɛs/' }],
                },
              ],
            },
          }),
          { status: 200 }
        )
      )
    );
    const hit = await lookupFromDictionary('ses', 'es-ES', 1000);
    expect(hit?.ipa).toBe('/sɛs/');
    expect(hit?.text).toBe('sehs');
  });

  it('returns null for unsupported languages without making a request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await lookupFromDictionary('ciao', 'it-IT', 1000)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
