import { requireUser } from '@/lib/auth';
import { handle, json, noContent, requireAuthedRequest } from '@/lib/api';
import { getSynthesisCalibration } from '@/lib/synthesis-calibration';
import { getOwnedGeneration, deleteGeneration, sweepStaleGenerations } from '@/lib/services/generation';
import { generationQueueInfo } from '@/lib/hosted-status';

export const runtime = 'nodejs';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireUser();
    // A restart mid-synthesis leaves `processing` rows orphaned; sweep them
    // on every poll so clients converge on `failed` instead of polling forever.
    await sweepStaleGenerations();
    const generation = await getOwnedGeneration(dbUser.id, (await ctx.params).id);
    const estimate = await getSynthesisCalibration();
    // Hosted: whether the job is still waiting for a generation node.
    const queue =
      generation.status === 'processing' ? ((await generationQueueInfo([generation.id]))[generation.id] ?? null) : null;
    return json({ generation, estimate, queue });
  });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    await deleteGeneration(dbUser.id, (await ctx.params).id, req);
    return noContent();
  });
}
