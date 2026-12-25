import { describe, it, expect, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { config, middleware } from '@/middleware';

// M19b: VOCLONE_SITE_PASSWORD keeps a published site private.

function request(path: string, authorization?: string) {
  return new NextRequest(`http://localhost${path}`, { headers: authorization ? { authorization } : {} });
}

const basic = (user: string, password: string) => `Basic ${btoa(`${user}:${password}`)}`;

afterEach(() => {
  delete process.env.VOCLONE_SITE_PASSWORD;
});

describe('site password', () => {
  it('changes nothing when unset', async () => {
    expect((await middleware(request('/'))).status).toBe(200);
    expect((await middleware(request('/api/config'))).status).toBe(200);
  });

  it('prompts on public pages and APIs when set', async () => {
    process.env.VOCLONE_SITE_PASSWORD = 'open-sesame';
    for (const path of ['/', '/pricing', '/login', '/api/config', '/api/auth/login']) {
      const res = await middleware(request(path));
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toMatch(/^Basic /);
    }
  });

  it('refuses a wrong password, of any length', async () => {
    process.env.VOCLONE_SITE_PASSWORD = 'open-sesame';
    for (const wrong of ['', 'open', 'open-sesamE', 'open-sesame-and-more']) {
      expect((await middleware(request('/', basic('me', wrong)))).status).toBe(401);
    }
    expect((await middleware(request('/', 'Basic !!not-base64!!'))).status).toBe(401);
  });

  it('accepts the password with any username, including a colon in it', async () => {
    process.env.VOCLONE_SITE_PASSWORD = 'open:sesame';
    expect((await middleware(request('/', basic('anyone', 'open:sesame')))).status).toBe(200);
  });

  it('leaves the generation node routes to their bearer token', async () => {
    process.env.VOCLONE_SITE_PASSWORD = 'open-sesame';
    const res = await middleware(request('/api/internal/jobs/claim', 'Bearer node-token'));
    expect(res.status).toBe(200);
  });

  it('covers pages but not static build assets', () => {
    const matcher = new RegExp(`^${config.matcher[0].replace('/(', '/(')}$`);
    expect(matcher.test('/pricing')).toBe(true);
    expect(matcher.test('/_next/static/chunks/app.js')).toBe(false);
  });
});
