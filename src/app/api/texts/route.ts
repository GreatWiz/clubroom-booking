import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSessionFromRequest } from '@/lib/auth/session';
import { getRepository } from '@/lib/sheets/repository';
import { DEFAULT_TEXTS, mergeTexts } from '@/lib/i18n/texts';

const putSchema = z.object({
  texts: z.record(z.string(), z.string()),
});

export async function GET() {
  const repo = getRepository();
  const overrides = await repo.getTexts();
  return NextResponse.json({
    texts: mergeTexts(overrides),
    overrides,
    defaults: DEFAULT_TEXTS,
  });
}

export async function PUT(req: NextRequest) {
  const session = await getSessionFromRequest();
  if (!session || session.role !== 'admin') {
    return NextResponse.json({ error: 'נדרשת הרשאת ועד הבית.' }, { status: 403 });
  }

  const json = await req.json();
  const parsed = putSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'פורמט טקסטים לא תקין.' }, { status: 400 });
  }

  // Only persist keys that differ from defaults (or keep clean custom overrides)
  const diff: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed.data.texts)) {
    const def = (DEFAULT_TEXTS as Record<string, string>)[k];
    if (v.trim() && v !== def) {
      diff[k] = v;
    }
  }

  const repo = getRepository();
  await repo.saveTexts(diff);
  await repo.appendAudit({
    timestamp: new Date().toISOString(),
    actor_id: session.resident_id,
    action: 'TEXTS_UPDATED',
    booking_id: '',
    status: 'ok',
    details: `Saved ${Object.keys(diff).length} custom text override(s)`,
  });

  return NextResponse.json({
    ok: true,
    texts: mergeTexts(diff),
    overrides: diff,
  });
}

export async function DELETE() {
  const session = await getSessionFromRequest();
  if (!session || session.role !== 'admin') {
    return NextResponse.json({ error: 'נדרשת הרשאת ועד הבית.' }, { status: 403 });
  }

  const repo = getRepository();
  await repo.saveTexts({});
  return NextResponse.json({ ok: true, texts: { ...DEFAULT_TEXTS }, overrides: {} });
}
