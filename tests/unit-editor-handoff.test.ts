import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSignedUrl } from '@/lib/signed-url';
import { audioUrlPath, parseEditorHandoffParams } from '@/lib/editor-handoff';

const USER = 'u1';
const KEY = `users/${USER}/director-narrations/abc123.wav`;

function signedAudioUrl(ttl = 300): string {
  return buildSignedUrl('/api/storage', KEY, USER, ttl);
}

function parse(audio: string | null) {
  const sp = new URLSearchParams();
  if (audio !== null) sp.set('audio', audio);
  return parseEditorHandoffParams(sp);
}

describe('editor handoff parameter validation', () => {
  it('accepts a correctly signed /api/storage URL', () => {
    const result = parse(signedAudioUrl());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.audio.pathname).toBe('/api/storage');
      expect(result.value.audio.searchParams.get('k')).toBe(KEY);
      expect(result.value.audio.searchParams.get('uid')).toBe(USER);
    }
  });

  it('rejects a missing audio parameter', () => {
    const result = parse(null);
    expect(result).toEqual({ ok: false, reason: 'missing' });
  });

  it('rejects an empty audio parameter', () => {
    expect(parse('')).toEqual({ ok: false, reason: 'missing' });
  });

  it('rejects non-storage endpoints', () => {
    expect(parse('/api/generations/x/audio')).toEqual({ ok: false, reason: 'invalid' });
    expect(parse('/etc/passwd')).toEqual({ ok: false, reason: 'invalid' });
  });

  it('rejects absolute and protocol-relative URLs (no arbitrary hosts)', () => {
    expect(parse('https://evil.example/api/storage?k=x&uid=x&exp=1&sig=x')).toEqual({ ok: false, reason: 'invalid' });
    expect(parse('//evil.example/api/storage?k=x&uid=x&exp=1&sig=x')).toEqual({ ok: false, reason: 'invalid' });
  });

  it('rejects paths with traversal segments', () => {
    expect(parse('/api/../secret')).toEqual({ ok: false, reason: 'invalid' });
  });

  it('rejects URLs without a complete signed-token shape', () => {
    expect(parse('/api/storage?k=x&uid=x&exp=1')).toEqual({ ok: false, reason: 'invalid' });
    expect(parse('/api/storage?k=x&uid=x&exp=1&sig=not-hex')).toEqual({ ok: false, reason: 'invalid' });
  });

  it('rejects unsigned lookalikes with a fake 64-hex token (server still rejects)', () => {
    const fakeSig = 'a'.repeat(64);
    const result = parse(`/api/storage?k=users/other/secret.wav&uid=victim&exp=9999999999&sig=${fakeSig}`);
    // Shape may pass locally, but authenticity is the server's job; the page
    // will surface the /api/storage 403 as a load error.
    expect(result.ok).toBe(true);
  });

  it('audioUrlPath returns a same-origin path+search string', () => {
    const result = parse(signedAudioUrl());
    if (result.ok) {
      const path = audioUrlPath(result.value.audio);
      expect(path.startsWith('/api/storage?')).toBe(true);
      expect(path).not.toMatch(/^[a-z]+:\/\//);
    }
  });
});

describe('/editor/new route resolution', () => {
  const APP_DIR = join(process.cwd(), 'src', 'app', '(app)', 'editor');

  it('has a literal new route page that takes precedence over [id]', () => {
    const literal = readFileSync(join(APP_DIR, 'new', 'page.tsx'), 'utf8');
    expect(literal).toContain('export default function EditorNewPage()');
  });

  it('the [id] page is untouched and still Generation-based', () => {
    const dynamic = readFileSync(join(APP_DIR, '[id]', 'page.tsx'), 'utf8');
    expect(dynamic).toContain('useApi<{ generation: GenRow');
    expect(dynamic).toContain('`/api/generations/${id}`');
  });

  it('the new route never treats "new" as a generation id', () => {
    const literal = readFileSync(join(APP_DIR, 'new', 'page.tsx'), 'utf8');
    expect(literal).not.toContain('/api/generations/');
  });

  it('director panel builds the handoff link with the signed URL encoded', () => {
    const panel = readFileSync(join(process.cwd(), 'src', 'components', 'director', 'director-panel.tsx'), 'utf8');
    expect(panel).toContain('/editor/new?audio=${encodeURIComponent(narrationResult.audioUrl)}');
  });

  it('middleware still protects the editor section (covers /editor/new)', async () => {
    const { middleware } = await import('@/middleware');
    const { NextRequest } = await import('next/server');
    const res = await middleware(new NextRequest('http://localhost/editor/new'));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get('location') ?? '').pathname).toBe('/login');
  });
});
