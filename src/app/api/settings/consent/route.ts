import { requireUser } from '@/lib/auth';
import { handle, json } from '@/lib/api';
import { listConsentRecords } from '@/lib/services/account';

export const runtime = 'nodejs';

// GET routes never require a CSRF token — only the session.
export async function GET() {
  return handle(async () => {
    const { dbUser } = await requireUser();
    const records = await listConsentRecords(dbUser.id);
    return json({ records });
  });
}
