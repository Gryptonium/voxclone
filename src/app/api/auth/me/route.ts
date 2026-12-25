import { requireUser } from '@/lib/auth';
import { handle, json } from '@/lib/api';

export const runtime = 'nodejs';

export async function GET() {
  return handle(async () => {
    const { dbUser } = await requireUser();
    return json({
      user: { id: dbUser.id, email: dbUser.email, name: dbUser.name, role: dbUser.role, createdAt: dbUser.createdAt },
    });
  });
}
