import { assertCsrf, clearSession, getSessionUser } from '@/lib/auth';
import { handle, noContent } from '@/lib/api';
import { audit } from '@/lib/audit';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  return handle(async () => {
    await assertCsrf(req);
    const session = await getSessionUser();
    if (session) {
      await audit({ userId: session.id, action: 'auth.logout', resourceType: 'user', resourceId: session.id, req });
    }
    await clearSession();
    return noContent();
  });
}
