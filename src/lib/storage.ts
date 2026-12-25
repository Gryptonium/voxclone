import 'server-only';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from './env';
import { ApiError, log } from './errors';
import { AUDIO_MIME } from './constants';
import { r2Binding } from './runtime';

// ----------------------------------------------------------------- storage keys
// Keys are namespaced per user so ownership can be verified structurally:
//   users/{userId}/voices/{voiceId}/samples/{uuid}.{ext}
//   users/{userId}/voices/{voiceId}/samples/{uuid}.wav          (normalized)
//   users/{userId}/voices/{voiceId}/samples/pending/{uuid}.{ext}  (hosted: raw upload awaiting validation)
//   users/{userId}/generations/{uuid}.{ext}
//   users/{userId}/director-courses/{courseId}/{lectureId}/slides/slide-NN.wav
const SAFE_KEY =
  /^users\/[a-zA-Z0-9-]+\/(voices\/[a-zA-Z0-9-]+\/samples\/(pending\/)?[a-zA-Z0-9-]+\.(wav|mp3|m4a|webm)|generations\/[a-zA-Z0-9-]+\.(wav|mp3|m4a|webm)|director-segments\/[a-zA-Z0-9]+\.wav|director-narrations\/[a-zA-Z0-9-]+\.wav|director-mastered\/[a-zA-Z0-9-]+\.(wav|mp3)|director-courses\/[a-zA-Z0-9-]+\/[a-zA-Z0-9-]+\/slides\/slide-[0-9]{2}\.wav)$/;

export function assertSafeKey(key: string): void {
  if (!SAFE_KEY.test(key)) {
    throw new ApiError(500, 'INVALID_STORAGE_KEY', 'Invalid storage key.');
  }
}

export function mimeForKey(key: string): string {
  const ext = key.split('.').pop() ?? '';
  return AUDIO_MIME[ext] ?? 'application/octet-stream';
}

export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  return base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
}

// ----------------------------------------------------------------- interface
/** Inclusive byte range; `end` omitted means "to the end of the object". */
export interface ByteRange {
  start: number;
  end?: number;
}

export interface StorageObject {
  /** The whole object, or only the requested range when `range` is set. */
  body: Buffer;
  contentType: string;
  /** Size of the whole object in bytes. */
  size: number;
  /**
   * The range actually returned (end clamped to the object). Absent when no
   * range was asked for, or when the requested start is past the end — the
   * caller answers 416 then, and `body` is empty.
   */
  range?: { start: number; end: number };
}

/** Clamp a requested range to an object of `size` bytes; null when unsatisfiable. */
export function clampRange(range: ByteRange, size: number): { start: number; end: number } | null {
  const end = Math.min(range.end ?? size - 1, size - 1);
  if (!Number.isFinite(range.start) || range.start < 0 || range.start > end) return null;
  return { start: range.start, end };
}

export interface PresignOptions {
  expiresInSeconds: number;
  download?: boolean;
  filename?: string;
}

export interface StorageProvider {
  put(key: string, body: Buffer, contentType: string, metadata?: Record<string, string>): Promise<void>;
  get(key: string, range?: ByteRange): Promise<StorageObject | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** Presigned URL for external consumption, or null when the app must proxy. */
  presign(key: string, opts: PresignOptions): Promise<string | null>;
}

/** What a generation job needs from storage (the node's goes through the site). */
export type JobStorage = Pick<StorageProvider, 'get' | 'put' | 'delete'>;

// ----------------------------------------------------------------- local disk
class LocalStorage implements StorageProvider {
  constructor(private root: string) {}

  private full(key: string): string {
    assertSafeKey(key);
    return join(this.root, ...key.split('/'));
  }

  async put(key: string, body: Buffer, _contentType: string, _metadata?: Record<string, string>): Promise<void> {
    const full = this.full(key);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, body);
  }

  async get(key: string, range?: ByteRange): Promise<StorageObject | null> {
    let whole: Buffer;
    try {
      whole = await readFile(this.full(key));
    } catch {
      return null;
    }
    const contentType = mimeForKey(key);
    if (!range) return { body: whole, contentType, size: whole.length };
    const clamped = clampRange(range, whole.length);
    if (!clamped) return { body: Buffer.alloc(0), contentType, size: whole.length };
    return { body: whole.subarray(clamped.start, clamped.end + 1), contentType, size: whole.length, range: clamped };
  }

  async delete(key: string): Promise<void> {
    await rm(this.full(key), { force: true });
  }

  async exists(key: string): Promise<boolean> {
    try {
      await access(this.full(key));
      return true;
    } catch {
      return false;
    }
  }

  // Local files are proxied through the app with HMAC-signed URLs.
  async presign(): Promise<string | null> {
    return null;
  }
}

// ----------------------------------------------------------------- S3-compatible
class S3Storage implements StorageProvider {
  private client: S3Client;
  private bucket: string;

  constructor() {
    if (!env.S3_BUCKET) {
      throw new ApiError(500, 'STORAGE_MISCONFIGURED', 'STORAGE_DRIVER=s3 requires S3_BUCKET to be set.');
    }
    this.bucket = env.S3_BUCKET;
    this.client = new S3Client({
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT || undefined,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
      credentials:
        env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
          ? { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY }
          : undefined,
    });
  }

  async put(key: string, body: Buffer, contentType: string, metadata?: Record<string, string>): Promise<void> {
    assertSafeKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        Metadata: metadata,
      })
    );
  }

  async get(key: string, range?: ByteRange): Promise<StorageObject | null> {
    try {
      if (range) {
        const head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
        const size = head.ContentLength ?? 0;
        const contentType = head.ContentType ?? 'application/octet-stream';
        const clamped = clampRange(range, size);
        if (!clamped) return { body: Buffer.alloc(0), contentType, size };
        const res = await this.client.send(
          new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: `bytes=${clamped.start}-${clamped.end}` })
        );
        const body = Buffer.from(await res.Body!.transformToByteArray());
        return { body, contentType, size, range: clamped };
      }
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      const body = Buffer.from(await res.Body!.transformToByteArray());
      return { body, contentType: res.ContentType ?? 'application/octet-stream', size: body.length };
    } catch (err) {
      if ((err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch {
      return false;
    }
  }

  async presign(key: string, opts: PresignOptions): Promise<string> {
    assertSafeKey(key);
    const filename = opts.filename ? sanitizeFilename(opts.filename) : undefined;
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentType: mimeForKey(key),
        ResponseContentDisposition: opts.download
          ? `attachment; filename="${filename ?? key.split('/').pop()}"`
          : 'inline',
      }),
      { expiresIn: opts.expiresInSeconds }
    );
  }
}

// ----------------------------------------------------------------- R2 binding
// The hosted (Workers) runtime reads and writes the FILES bucket through its
// binding: no credentials, no S3 endpoint. Structural types, so nothing from
// @cloudflare/workers-types is needed at runtime.

export interface R2ObjectLike {
  size: number;
  httpMetadata?: { contentType?: string };
}

export interface R2ObjectBodyLike extends R2ObjectLike {
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2BucketLike {
  put(
    key: string,
    value: Uint8Array,
    options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }
  ): Promise<unknown>;
  get(key: string, options?: { range?: { offset: number; length: number } }): Promise<R2ObjectBodyLike | null>;
  head(key: string): Promise<R2ObjectLike | null>;
  delete(key: string): Promise<void>;
}

export class R2BindingStorage implements StorageProvider {
  constructor(private readonly bucket: R2BucketLike) {}

  async put(key: string, body: Buffer, contentType: string, metadata?: Record<string, string>): Promise<void> {
    assertSafeKey(key);
    await this.bucket.put(key, body, { httpMetadata: { contentType }, customMetadata: metadata });
  }

  async get(key: string, range?: ByteRange): Promise<StorageObject | null> {
    assertSafeKey(key);
    if (!range) {
      const object = await this.bucket.get(key);
      if (!object) return null;
      const body = Buffer.from(await object.arrayBuffer());
      return { body, contentType: object.httpMetadata?.contentType ?? mimeForKey(key), size: object.size };
    }
    // The size is needed first: a start past the end must become a 416, not
    // an R2 error.
    const head = await this.bucket.head(key);
    if (!head) return null;
    const contentType = head.httpMetadata?.contentType ?? mimeForKey(key);
    const clamped = clampRange(range, head.size);
    if (!clamped) return { body: Buffer.alloc(0), contentType, size: head.size };
    const object = await this.bucket.get(key, {
      range: { offset: clamped.start, length: clamped.end - clamped.start + 1 },
    });
    if (!object) return null;
    const body = Buffer.from(await object.arrayBuffer());
    return { body, contentType, size: head.size, range: clamped };
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key);
    await this.bucket.delete(key);
  }

  async exists(key: string): Promise<boolean> {
    assertSafeKey(key);
    return (await this.bucket.head(key)) !== null;
  }

  // Proxied through the app's HMAC-signed URLs, like local disk.
  async presign(): Promise<string | null> {
    return null;
  }
}

// ----------------------------------------------------------------- factory
let storage: StorageProvider | null = null;

export function getStorage(): StorageProvider {
  // Hosted: the FILES binding wins over STORAGE_DRIVER. Checked per call
  // because bindings exist only inside a request.
  const bucket = r2Binding();
  if (bucket) return new R2BindingStorage(bucket);
  if (storage) return storage;
  if (env.STORAGE_DRIVER === 's3') {
    storage = new S3Storage();
  } else {
    storage = new LocalStorage(resolve(env.STORAGE_LOCAL_DIR));
    log('info', `storage: local disk at ${resolve(env.STORAGE_LOCAL_DIR)}`);
  }
  return storage;
}
