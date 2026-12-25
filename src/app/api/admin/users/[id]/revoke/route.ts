import { handle, noContent, requireAdmin } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { prisma } from '@/lib/db';
import { audit } from '@/lib/audit';
import { deleteAllVoiceData } from '@/lib/services/account';

export const runtime = 'nodejs';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireAdmin(req);

    if ((await ctx.params).id === dbUser.id) {
      throw new ApiError(400, 'CANNOT_MODIFY_SELF', 'You cannot revoke your own account.');
    }

    const target = await prisma.user.findUnique({ where: { id: (await ctx.params).id } });
    if (!target) throw new ApiError(404, 'NOT_FOUND', 'User not found.');
    if (target.deletedAt) throw new ApiError(409, 'ALREADY_REVOKED', 'This account is already revoked.');

    // Purge provider voices, stored audio, and usage rows; then block sign-in.
    await deleteAllVoiceData(target.id, req);
    await prisma.user.update({ where: { id: target.id }, data: { deletedAt: new Date() } });

    await audit({
      userId: dbUser.id,
      action: 'admin.user_revoked',
      resourceType: 'user',
      resourceId: target.id,
      req,
      metadata: { email: target.email },
    });

    return noContent();
  });
}
