import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { callRoute, cookieStore, registerUser, resetDb } from './integration/helpers';
import { prisma } from '@/lib/db';
import { buildSignedUrl } from '@/lib/signed-url';
import { GET as storageRoute } from '@/app/api/storage/route';
import { R2BindingStorage, getStorage, type R2BucketLike } from '@/lib/storage';

// M19b Task 5 — the hosted runtime's storage driver over the R2 binding.
// Only FILES is bound here (no DB), so Prisma stays on the Node test DB while
// storage goes through R2 — exactly the split the route test needs.

const cf = vi.hoisted(() => ({ files: undefined as unknown }));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => {
    if (!cf.files) throw new Error('no OpenNext context');
    return { env: { FILES: cf.files } };
  },
}));

interface Stored {
  data: Uint8Array;
  contentType?: string;
  customMetadata?: Record<string, string>;
}

/** In-memory R2 bucket with R2's semantics: size is always the whole object. */
function memoryR2() {
  const objects = new Map<string, Stored>();
  const meta = (o: Stored) => ({ size: o.data.length, httpMetadata: { contentType: o.contentType } });
  const bucket: R2BucketLike = {
    async put(key, value, options) {
      objects.set(key, {
        data: new Uint8Array(value),
        contentType: options?.httpMetadata?.contentType,
        customMetadata: options?.customMetadata,
      });
      return {};
    },
    async get(key, options) {
      const o = objects.get(key);
      if (!o) return null;
      const r = options?.range;
      const data = r ? o.data.slice(r.offset, r.offset + r.length) : o.data;
      return { ...meta(o), arrayBuffer: async () => data.slice().buffer };
    },
    async head(key) {
      const o = objects.get(key);
      return o ? meta(o) : null;
    },
    async delete(key) {
      objects.delete(key);
    },
  };
  return { bucket, objects };
}

const KEY = 'users/u-1/generations/g-1.wav';
const BYTES = Buffer.from('0123456789');

describe('R2BindingStorage', () => {
  it('round-trips put/get with content type and metadata', async () => {
    const { bucket, objects } = memoryR2();
    const storage = new R2BindingStorage(bucket);
    await storage.put(KEY, BYTES, 'audio/wav', { source: 'test' });

    expect(objects.get(KEY)?.customMetadata).toEqual({ source: 'test' });
    const object = await storage.get(KEY);
    expect(object?.body.toString()).toBe('0123456789');
    expect(object?.contentType).toBe('audio/wav');
    expect(object?.size).toBe(10);
    expect(object?.range).toBeUndefined();
  });

  it('reads only the requested range and reports the whole size', async () => {
    const { bucket } = memoryR2();
    const storage = new R2BindingStorage(bucket);
    await storage.put(KEY, BYTES, 'audio/wav');

    const mid = await storage.get(KEY, { start: 2, end: 5 });
    expect(mid?.body.toString()).toBe('2345');
    expect(mid?.range).toEqual({ start: 2, end: 5 });
    expect(mid?.size).toBe(10);

    // Open-ended and over-long ranges clamp to the object.
    expect((await storage.get(KEY, { start: 7 }))?.body.toString()).toBe('789');
    expect((await storage.get(KEY, { start: 8, end: 99 }))?.range).toEqual({ start: 8, end: 9 });

    // Start past the end: no range, empty body (the route answers 416).
    const past = await storage.get(KEY, { start: 10 });
    expect(past?.range).toBeUndefined();
    expect(past?.body.length).toBe(0);
    expect(past?.size).toBe(10);
  });

  it('returns null for missing objects, and deletes', async () => {
    const { bucket } = memoryR2();
    const storage = new R2BindingStorage(bucket);
    expect(await storage.get(KEY)).toBeNull();
    expect(await storage.get(KEY, { start: 0 })).toBeNull();

    await storage.put(KEY, BYTES, 'audio/wav');
    expect(await storage.exists(KEY)).toBe(true);
    await storage.delete(KEY);
    expect(await storage.exists(KEY)).toBe(false);
  });

  it('rejects keys outside the safe key shape on every operation', async () => {
    const { bucket } = memoryR2();
    const storage = new R2BindingStorage(bucket);
    const bad = '../users/u-1/generations/g-1.wav';
    await expect(storage.put(bad, BYTES, 'audio/wav')).rejects.toMatchObject({ code: 'INVALID_STORAGE_KEY' });
    await expect(storage.get(bad)).rejects.toMatchObject({ code: 'INVALID_STORAGE_KEY' });
    await expect(storage.delete(bad)).rejects.toMatchObject({ code: 'INVALID_STORAGE_KEY' });
    await expect(storage.exists(bad)).rejects.toMatchObject({ code: 'INVALID_STORAGE_KEY' });
  });

  it('has no presigned URLs: delivery is proxied through the app', async () => {
    expect(await new R2BindingStorage(memoryR2().bucket).presign()).toBeNull();
  });
});

describe('getStorage', () => {
  afterEach(() => {
    cf.files = undefined;
  });

  it('uses the FILES binding when present, the configured driver otherwise', () => {
    expect(getStorage()).not.toBeInstanceOf(R2BindingStorage);
    cf.files = memoryR2().bucket;
    expect(getStorage()).toBeInstanceOf(R2BindingStorage);
  });
});

describe('/api/storage served from R2', () => {
  let r2: ReturnType<typeof memoryR2>;
  let path: string;

  beforeEach(async () => {
    cookieStore.clear();
    await resetDb();
    await registerUser({ email: 'r2@test.dev' });
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'r2@test.dev' } });

    r2 = memoryR2();
    cf.files = r2.bucket;
    const key = `users/${user.id}/generations/g-1.wav`;
    await r2.bucket.put(key, BYTES, { httpMetadata: { contentType: 'audio/wav' } });
    const u = new URL(buildSignedUrl('/api/storage', key, user.id), 'http://localhost');
    path = `${u.pathname}${u.search}`;
  });

  afterEach(() => {
    cf.files = undefined;
  });

  it('streams the whole object', async () => {
    const res = await callRoute(storageRoute, path);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe('10');
    expect(res.headers.get('content-type')).toBe('audio/wav');
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('0123456789');
  });

  it('answers a Range request with 206 and the right Content-Range', async () => {
    const res = await callRoute(storageRoute, path, { headers: { range: 'bytes=3-6' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 3-6/10');
    expect(res.headers.get('content-length')).toBe('4');
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('3456');
  });

  it('answers an unsatisfiable range with 416', async () => {
    const res = await callRoute(storageRoute, path, { headers: { range: 'bytes=10-' } });
    expect(res.status).toBe(416);
    expect(res.headers.get('content-range')).toBe('bytes */10');
  });
});
