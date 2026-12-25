import { clearSession } from '@/lib/auth';
import { handle, json, noContent, parseBody, requireAuthedRequest } from '@/lib/api';
import { updateAccountSchema } from '@/lib/validation';
import { updateAccount, deleteAccount } from '@/lib/services/account';

export const runtime = 'nodejs';

export async function PATCH(req: Request) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    const body = await parseBody(updateAccountSchema, req);
    const user = await updateAccount(dbUser.id, body, req);
    return json({ user: { id: user?.id, email: user?.email, name: user?.name, createdAt: user?.createdAt } });
  });
}

export async function DELETE(req: Request) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    await deleteAccount(dbUser.id, req);
    await clearSession();
    return noContent();
  });
}
