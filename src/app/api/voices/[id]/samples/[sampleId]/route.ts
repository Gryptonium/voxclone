import { handle, noContent, requireAuthedRequest } from '@/lib/api';
import { deleteVoiceSample } from '@/lib/services/voice';

export const runtime = 'nodejs';

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string; sampleId: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    await deleteVoiceSample(dbUser.id, (await ctx.params).id, (await ctx.params).sampleId, req);
    return noContent();
  });
}
