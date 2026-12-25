/**
 * System API
 *
 * GET — Health report, hardware profile, or storage report
 * POST — Cleanup operations
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { getSystemHealth, getHardwareProfile } from '@/lib/system/health';
import { getStorageReport, cleanCategory, sweepOrphanedGenerations } from '@/lib/system/storage-manager';
import { nodeOnlyResponse } from '@/lib/api';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const hosted = nodeOnlyResponse('System maintenance');
  if (hosted) return hosted;
  await requireUser();
  const url = new URL(req.url);
  const action = url.searchParams.get('action');

  if (action === 'health') {
    const report = await getSystemHealth();
    return NextResponse.json({ report });
  }

  if (action === 'hardware') {
    const profile = getHardwareProfile();
    return NextResponse.json({ profile });
  }

  if (action === 'storage') {
    const report = await getStorageReport();
    return NextResponse.json({ report });
  }

  // Default: full system overview
  const [health, hardware, storage] = await Promise.all([
    getSystemHealth(),
    Promise.resolve(getHardwareProfile()),
    getStorageReport(),
  ]);

  return NextResponse.json({ health, hardware, storage });
}

export async function POST(req: NextRequest) {
  const hosted = nodeOnlyResponse('System maintenance');
  if (hosted) return hosted;
  await requireUser();
  const body = await req.json();
  const { action } = body;

  if (action === 'cleanup') {
    const { category, sweepOrphans } = body;
    if (!category) {
      return NextResponse.json({ error: 'category required' }, { status: 400 });
    }
    const result = await cleanCategory(category);
    // Optionally run the orphan sweep in the same operator action (never
    // user data: only unreferenced files in users/{uid}/generations/).
    const orphans = sweepOrphans ? await sweepOrphanedGenerations() : null;
    return NextResponse.json({ result, orphans });
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
}
