import { handle, noContent, requireAuthedRequest } from '@/lib/api';
import { deletePronunciationOverride } from '@/lib/services/pronunciation';

export const runtime = 'nodejs';

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    await deletePronunciationOverride(dbUser.id, (await ctx.params).id);
    return noContent();
  });
}
