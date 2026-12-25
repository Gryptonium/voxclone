import { handle, json } from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { detectOllamaHealth } from '@/lib/director/ollama-analyzer';

export const runtime = 'nodejs';

/**
 * GET /api/director/ollama-status — Check Ollama availability and list models.
 * Requires session authentication (no CSRF for GET).
 */
export async function GET() {
  return handle(async () => {
    await requireUser();
    const status = await detectOllamaHealth();
    return json(status);
  });
}
