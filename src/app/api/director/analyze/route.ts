import { z } from 'zod';
import { handle, json, parseBody, requireAuthedRequest } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { analyzeScript } from '@/lib/director/analyzer';
import { getPresetById } from '@/lib/director/presets';
import { analyzeWithDirector, benchmarkModel } from '@/lib/director/ollama-analyzer';
import type { AnalysisEngine, DirectorProfile } from '@/lib/director/types';
import { DIRECTOR_PROFILES, parseParamSize, selectModelForProfile } from '@/lib/director/types';

export const runtime = 'nodejs';

const analyzeSchema = z.object({
  script: z.string().min(10).max(10000),
  deliveryInstructions: z.string().max(2000).default(''),
  presetId: z.string().optional(),
  engine: z.enum(['auto', 'intelligent', 'deterministic']).default('auto'),
  profile: z.enum(['fast', 'balanced', 'deep']).default('balanced'),
  modelOverride: z.string().optional(),
  compare: z.boolean().optional(),
});

/**
 * POST /api/director/analyze — Run Director analysis.
 *
 * Single mode:
 *   { script, deliveryInstructions, engine: 'auto' | 'intelligent' | 'deterministic' }
 *
 * Compare mode:
 *   { script, deliveryInstructions, compare: true }
 *   Returns { deterministic: DeliveryPlan, intelligent: DeliveryPlan | null }
 */
export async function POST(req: Request) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    const body = await parseBody(analyzeSchema, req);

    const preset = body.presetId ? getPresetById(body.presetId) : undefined;
    const profile = body.profile as DirectorProfile;

    // Compare mode — generate both plans
    if (body.compare) {
      const detStart = Date.now();
      const detPlan = analyzeScript(body.script, body.deliveryInstructions, preset);
      detPlan.engine = 'deterministic';
      detPlan.profile = profile;
      detPlan.modelUsed = 'deterministic-v1';
      detPlan.analysisTimeMs = Date.now() - detStart;

      let intPlan = null;
      try {
        const result = await analyzeWithDirector({
          script: body.script,
          deliveryInstructions: body.deliveryInstructions,
          preset,
          engine: 'intelligent',
          profile,
          modelOverride: body.modelOverride,
        });
        intPlan = result.plan;
      } catch {
        // Intelligent analysis unavailable — that's fine for compare mode
      }

      return json({
        mode: 'compare',
        deterministic: detPlan,
        intelligent: intPlan,
      });
    }

    // 'auto' and 'deterministic' modes: return deterministic plan immediately.
    // AI enhancement is handled separately via POST /api/director/enhance.
    if (body.engine === 'auto' || body.engine === 'deterministic') {
      const detStart = Date.now();
      const detPlan = analyzeScript(body.script, body.deliveryInstructions, preset);
      detPlan.engine = 'deterministic';
      detPlan.profile = profile;
      detPlan.modelUsed = 'deterministic-v1';
      detPlan.analysisTimeMs = Date.now() - detStart;

      return json({
        mode: 'single',
        plan: detPlan,
        source: 'deterministic',
        model: 'deterministic-v1',
        profile,
        analysisTimeMs: detPlan.analysisTimeMs,
      });
    }

    // 'intelligent' mode: explicitly wait for Ollama (blocking)
    let result;
    try {
      result = await analyzeWithDirector({
        script: body.script,
        deliveryInstructions: body.deliveryInstructions,
        preset,
        engine: 'intelligent',
        profile,
        modelOverride: body.modelOverride,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Director analysis failed.';
      throw new ApiError(503, 'DIRECTOR_UNAVAILABLE', message);
    }

    return json({
      mode: 'single',
      plan: result.plan,
      source: result.source,
      model: result.model,
      profile: result.profile,
      analysisTimeMs: result.analysisTimeMs,
    });
  });
}
