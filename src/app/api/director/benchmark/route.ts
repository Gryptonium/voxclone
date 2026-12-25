import { z } from 'zod';
import { handle, json, parseBody, requireAuthedRequest } from '@/lib/api';
import { benchmarkModel, detectOllamaHealth } from '@/lib/director/ollama-analyzer';
import { DIRECTOR_PROFILES, selectModelForProfile } from '@/lib/director/types';
import type { DirectorProfile } from '@/lib/director/types';
import { requireNodeRuntime } from '@/lib/runtime';

export const runtime = 'nodejs';

const benchmarkSchema = z.object({
  models: z.array(z.string()).optional(),
  profile: z.enum(['fast', 'balanced', 'deep']).optional(),
});

/**
 * POST /api/director/benchmark — Benchmark installed Ollama models.
 *
 * Body: { models?: string[], profile?: DirectorProfile }
 *
 * If no models specified, benchmarks the best model for each profile.
 * Returns timing results for each model/profile combination.
 */
export async function POST(req: Request) {
  return handle(async () => {
    requireNodeRuntime('Model benchmarking');
    await requireAuthedRequest(req);
    const body = await parseBody(benchmarkSchema, req);

    const health = await detectOllamaHealth();
    if (!health.available) {
      return json({ error: 'Ollama is not available.', models: [] });
    }

    const profiles: DirectorProfile[] = body.profile ? [body.profile] : ['fast', 'balanced', 'deep'];
    const results: Array<{ profile: DirectorProfile; model: string; totalTimeMs: number; validJson: boolean; segmentsCount: number; error?: string }> = [];

    for (const profile of profiles) {
      let modelsToTest: string[];
      if (body.models && body.models.length > 0) {
        modelsToTest = body.models;
      } else {
        // Test the best model for this profile
        const selected = selectModelForProfile(health.models, profile);
        modelsToTest = selected ? [selected] : [];
      }

      for (const model of modelsToTest) {
        const result = await benchmarkModel(model, profile);
        results.push({
          profile,
          model: result.model,
          totalTimeMs: result.totalTimeMs,
          validJson: result.validJson,
          segmentsCount: result.segmentsCount,
          error: result.error,
        });
      }
    }

    // Build recommendations
    const recommendations: Record<string, { model: string; estimatedTimeMs: number }> = {};
    for (const profile of ['fast', 'balanced', 'deep'] as DirectorProfile[]) {
      const best = selectModelForProfile(health.models, profile);
      if (best) {
        const result = results.find((r) => r.profile === profile && r.model === best);
        recommendations[profile] = {
          model: best,
          estimatedTimeMs: result?.totalTimeMs ?? 0,
        };
      }
    }

    return json({
      results,
      recommendations,
      models: health.models.map((m) => ({
        name: m.name,
        parameterSize: m.parameterSize,
        family: m.family,
        size: m.size,
      })),
    });
  });
}
