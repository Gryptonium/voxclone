import { requireUser } from '@/lib/auth';
import { handle, json } from '@/lib/api';
import { getSynthesisCalibration } from '@/lib/synthesis-calibration';
import { listGenerations } from '@/lib/services/generation';
import { generationQueueInfo } from '@/lib/hosted-status';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  return handle(async () => {
    const { dbUser } = await requireUser();
    const url = new URL(req.url);
    const cursor = url.searchParams.get('cursor') ?? undefined;
    const limit = Number(url.searchParams.get('limit') ?? 20);
    const result = await listGenerations(dbUser.id, cursor, Number.isFinite(limit) ? limit : 20);
    // Measured local throughput so the client can show an accurate
    // estimated-time-remaining for any in-flight local generation.
    const estimate = await getSynthesisCalibration();
    // Hosted: queue state of in-flight generations, keyed by id.
    const queue = await generationQueueInfo(result.items.filter((g) => g.status === 'processing').map((g) => g.id));
    return json({ ...result, estimate, queue });
  });
}
