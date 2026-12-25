import { requireUser } from '@/lib/auth';
import { handle, json, created, parseBody, requireAuthedRequest } from '@/lib/api';
import { pronunciationOverrideSchema } from '@/lib/validation';
import { listPronunciationOverrides, upsertPronunciationOverride } from '@/lib/services/pronunciation';
import { getBasePronunciationDictionary } from '@/lib/pronunciation-loader';

export const runtime = 'nodejs';

export async function GET() {
  return handle(async () => {
    const { dbUser } = await requireUser();
    const overrides = await listPronunciationOverrides(dbUser.id);
    // `builtins` is the operator-level base dictionary (built-ins + the
    // VOCLONE_PRONUNCIATION_FILE overlay) that user overrides merge on top of
    // — surfaced so the Settings UI can show and let users customize entries.
    const builtins = getBasePronunciationDictionary();
    return json({ overrides, builtins });
  });
}

export async function POST(req: Request) {
  return handle(async () => {
    const { dbUser } = await requireAuthedRequest(req);
    const body = await parseBody(pronunciationOverrideSchema, req);
    const override = await upsertPronunciationOverride(dbUser.id, body.word, body.replacement);
    return created({ override });
  });
}
