import { handle, noContent, requireAuthedRequest } from '@/lib/api';
import { deleteAllVoiceData } from '@/lib/services/account';

export const runtime = 'nodejs';

export async function DELETE(req: Request) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    await deleteAllVoiceData(dbUser.id, req);
    return noContent();
  });
}
