import { describe, it, expect, vi, beforeEach } from 'vitest';

// M19b safety invariant: the hosted site never serves the mock provider's
// fake audio, including when VOICE_PROVIDER is simply left unset.

const cf = vi.hoisted(() => ({ hosted: false }));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => {
    if (!cf.hosted) throw new Error('no OpenNext context');
    return { env: { DB: {} } };
  },
}));

import { getProvider, getProviderForEngine } from '@/lib/providers';

beforeEach(() => {
  cf.hosted = false;
});

describe('mock provider on the hosted site', () => {
  it('is available on Node', () => {
    expect(getProvider().id).toBe('mock');
    expect(getProviderForEngine('mock').id).toBe('mock');
  });

  it('is refused when hosted, even after Node code cached the instance', () => {
    getProvider();
    cf.hosted = true;
    for (const resolve of [() => getProvider(), () => getProviderForEngine('mock'), () => getProviderForEngine()]) {
      expect(resolve).toThrowError(/mock voice provider cannot run on the hosted site/);
    }
  });

  it('leaves real engines alone when hosted', () => {
    cf.hosted = true;
    expect(getProviderForEngine('pocket').id).toBe('pocket');
  });
});
