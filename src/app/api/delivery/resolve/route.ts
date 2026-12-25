import { z } from 'zod';
import { handle, json, parseBody, requireAuthedRequest } from '@/lib/api';
import { resolveDeliveryInstructions, resolveDeliveryInstructionsForEngine, type ResolvedDelivery } from '@/lib/delivery';
import { log } from '@/lib/errors';

export const runtime = 'nodejs';

const bodySchema = z.object({
  instructions: z.string().max(2000),
  // Pocket TTS is the sole voice engine; legacy 'chatterbox' is accepted as a
  // deprecated alias (historical callers) and resolves identically — it can
  // never select a removed engine because none is registered.
  engine: z.enum(['pocket', 'chatterbox']).optional(),
});

/**
 * Delivery-instruction resolver (Mode 1 — keyword). Deterministic, offline
 * mapping of natural-language delivery instructions onto the voice engine's
 * real controls. (A Mode 2 LLM resolver was explored historically; the keyword
 * resolver is the supported path today.)
 */
export async function POST(req: Request) {
  return handle(async () => {
    await requireAuthedRequest(req);
    const { instructions, engine } = await parseBody(bodySchema, req);

    if (!instructions.trim()) {
      return json({ resolved: emptyResolved(), source: 'none', note: 'No delivery instructions provided.' });
    }

    // Engine keyword resolver (identical mapping for both accepted values —
    // the legacy alias exists only for historical client compatibility).
    const resolved = engine === 'chatterbox'
      ? resolveDeliveryInstructionsForEngine(instructions)
      : resolveDeliveryInstructions(instructions);

    log('info', 'delivery resolve: keyword resolver', { engine: engine ?? 'pocket', matched: resolved.matched.length, unmatched: resolved.unmatched.length });
    return json({
      resolved,
      source: 'keyword',
      model: null,
      note: 'Used the keyword resolver.',
      fallback: true,
    });
  });
}

function emptyResolved(): ResolvedDelivery {
  return { matched: [], unmatched: [], source: 'keyword' };
}
