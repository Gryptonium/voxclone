import { handle, json, ok, requireAdmin, parseBody } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { prisma } from '@/lib/db';
import { audit } from '@/lib/audit';
import { z } from 'zod';

export const runtime = 'nodejs';

const roleSchema = z.object({ role: z.enum(['user', 'admin']) });

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireAdmin(req);
    const body = await parseBody(roleSchema, req);

    if ((await ctx.params).id === dbUser.id) {
      throw new ApiError(400, 'CANNOT_MODIFY_SELF', 'You cannot change your own role.');
    }

    const target = await prisma.user.findUnique({ where: { id: (await ctx.params).id } });
    if (!target) throw new ApiError(404, 'NOT_FOUND', 'User not found.');
    if (target.deletedAt) {
      throw new ApiError(409, 'ACCOUNT_REVOKED', 'This account is revoked and cannot be promoted or demoted.');
    }

    const updated = await prisma.user.update({
      where: { id: target.id },
      data: { role: body.role },
    });

    await audit({
      userId: dbUser.id,
      action: 'admin.user_role_changed',
      resourceType: 'user',
      resourceId: target.id,
      req,
      metadata: { from: target.role, to: updated.role },
    });

    return ok({ user: { id: updated.id, email: updated.email, name: updated.name, role: updated.role } });
  });
}
