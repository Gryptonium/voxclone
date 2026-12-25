import { handle, noContent, parseBody, requireAuthedRequest } from '@/lib/api';
import { changePasswordSchema } from '@/lib/validation';
import { changePassword } from '@/lib/services/account';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    const body = await parseBody(changePasswordSchema, req);
    await changePassword(dbUser.id, body.currentPassword, body.newPassword, req);
    return noContent();
  });
}
