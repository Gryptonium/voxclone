import { handle, json } from '@/lib/api';
import { publicPlans } from '@/lib/entitlements';

export const runtime = 'nodejs';

/**
 * GET /api/subscription/plans — the public/sanitized plan catalogue.
 *
 * Serves the canonical server catalogue through the entitlement matrix's
 * sanitized projection: display values and truthful feature lists only.
 * Provider price IDs and internal metadata never leave the server, and
 * unimplemented capabilities (API access, team workspaces) appear under
 * futureFeatures — never as available features (Section Y truthfulness).
 *
 * Public by design (pricing page), like /api/config.
 */
export async function GET() {
  return handle(async () => {
    return json({ plans: publicPlans() });
  });
}
