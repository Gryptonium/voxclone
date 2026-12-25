import { rotateCsrfToken } from '@/lib/auth';
import { handle, json } from '@/lib/api';

export const runtime = 'nodejs';

export async function GET() {
  return handle(async () => {
    const token = await rotateCsrfToken();
    return json({ token });
  });
}
