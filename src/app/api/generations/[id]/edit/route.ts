import { randomUUID } from 'node:crypto';
import { requireAuthedRequest } from '@/lib/api';
import { handle, json } from '@/lib/api';
import { getOwnedGeneration } from '@/lib/services/generation';
import { convertToMp3, parseWavInfo } from '@/lib/audio';
import { getStorage } from '@/lib/storage';
import { addStorageUsage, assertStorageQuota } from '@/lib/usage';
import { audit } from '@/lib/audit';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/errors';
import { requireNodeRuntime } from '@/lib/runtime';

export const runtime = 'nodejs';

/** Edited uploads are WAV-only; reject anything larger than this up front. */
const MAX_EDIT_BYTES = 64 * 1024 * 1024;

/** AI-disclosure ID3 metadata embedded during MP3 transcodes. */
function editMp3Metadata(): Record<string, string> {
  return {
    comment: 'AI-generated speech via VoxClone Studio',
    ISFT: 'VoxClone Studio 1.0 (edited audio)',
  };
}

/**
 * Save (or download) an edited version of a completed generation.
 *
 * The client posts the edited audio as a raw WAV body (16-bit PCM, validated
 * server-side). Query params:
 *   format=wav|mp3  — target format (default wav; mp3 is transcoded with
 *                     FFmpeg and gets AI-disclosure ID3 metadata).
 *   download=1      — return the converted bytes instead of saving: no
 *                     library row, no storage use, no quota check.
 *
 * The save path inserts a new `SpeechGeneration` row with
 * `parentGenerationId` pointing at the original so history can mark it
 * "Edited"; the provider is not re-invoked, so it does not count against the
 * monthly generation limit (storage usage is still tracked and quota
 * enforced).
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    requireNodeRuntime('Audio editing');
    const { dbUser } = await requireAuthedRequest(req);
    const parent = await getOwnedGeneration(dbUser.id, (await ctx.params).id);
    if (parent.status !== 'complete') {
      throw new ApiError(409, 'NOT_COMPLETE', 'Only completed generations can be edited.');
    }

    const url = new URL(req.url);
    const format = url.searchParams.get('format') === 'mp3' ? 'mp3' : 'wav';
    const download = url.searchParams.get('download') === '1';

    const contentType = req.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('audio/wav')) {
      throw new ApiError(415, 'UNSUPPORTED_FORMAT', 'Edited audio must be uploaded as a WAV file.');
    }

    const buffer = Buffer.from(await req.arrayBuffer());
    if (buffer.length < 44) {
      throw new ApiError(400, 'INVALID_AUDIO', 'The edited audio is too small to be a valid WAV file.');
    }
    if (buffer.length > MAX_EDIT_BYTES) {
      throw new ApiError(413, 'TOO_LARGE', 'The edited audio exceeds the size limit.');
    }

    let info;
    try {
      info = parseWavInfo(buffer);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new ApiError(400, 'INVALID_AUDIO', 'Could not read the edited WAV file.');
    }

    // Optional MP3 transcode (shared by the save and download paths).
    let stored = buffer;
    if (format === 'mp3') {
      stored = await convertToMp3(buffer, editMp3Metadata());
    }

    if (download) {
      const mime = format === 'mp3' ? 'audio/mpeg' : 'audio/wav';
      const filename = `voxclone-edited-${parent.id.slice(0, 8)}.${format}`;
      return new Response(new Uint8Array(stored), {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Content-Length': String(stored.length),
          'X-AI-Generated': 'true',
        },
      });
    }

    await assertStorageQuota(dbUser.id, stored.length);

    const ext = format === 'mp3' ? '.mp3' : '.wav';
    const storageKey = `users/${dbUser.id}/generations/${randomUUID()}${ext}`;
    await getStorage().put(storageKey, stored, format === 'mp3' ? 'audio/mpeg' : 'audio/wav', {
      'x-ai-generated': 'true',
    });
    await addStorageUsage(dbUser.id, stored.length);

    const generation = await prisma.speechGeneration.create({
      data: {
        userId: dbUser.id,
        voiceProfileId: parent.voiceProfileId,
        voiceProfileName: parent.voiceProfileName,
        text: parent.text,
        textLength: parent.textLength,
        language: parent.language,
        speed: parent.speed,
        stability: parent.stability,
        quality: parent.quality,
        outputFormat: format,
        storageKey,
        sizeBytes: stored.length,
        durationSeconds: Math.round(info.durationSeconds * 100) / 100,
        providerName: parent.providerName,
        disclosureIncluded: parent.disclosureIncluded,
        status: 'complete',
        parentGenerationId: parent.id,
      },
    });

    await audit({
      userId: dbUser.id,
      action: 'generation.edit',
      resourceType: 'generation',
      resourceId: generation.id,
      metadata: { parentGenerationId: parent.id, format, seconds: info.durationSeconds, bytes: stored.length },
    });

    return json({ generation });
  });
}
