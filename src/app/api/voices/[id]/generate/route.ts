import { handle, json, parseBody, requireAuthedRequest } from '@/lib/api';
import { generateSchema } from '@/lib/validation';
import { getClientIp } from '@/lib/request';
import { getSynthesisCalibration } from '@/lib/synthesis-calibration';
import { createGeneration } from '@/lib/services/generation';

export const runtime = 'nodejs';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    const body = await parseBody(generateSchema, req);
    const ip = getClientIp(req);
    const generation = await createGeneration(
      dbUser.id,
      { ...body, voiceProfileId: (await ctx.params).id },
      ip,
      req
    );
    // 202 Accepted: synthesis runs in the background (slow on local CPU
    // models). Poll GET /api/generations/{id} until status != processing.
    const estimate = await getSynthesisCalibration();
    return json({ generation, estimate }, 202);
  });
}
