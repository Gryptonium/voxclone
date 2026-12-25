import { requireUser } from '@/lib/auth';
import { handle, json } from '@/lib/api';
import { getUsageRecord } from '@/lib/usage';

export const runtime = 'nodejs';

export async function GET() {
  return handle(async () => {
    const { dbUser } = await requireUser();
    const usage = await getUsageRecord(dbUser.id);
    return json({ usage });
  });
}
