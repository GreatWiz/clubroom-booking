import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSessionFromRequest } from '@/lib/auth/session';
import { getRepository } from '@/lib/sheets/repository';

const checkpointSchema = z.object({
  checkpoint_id: z.string().min(2).max(40),
  label: z.string().min(2).max(80),
  instructions: z.string().max(240).default(''),
  example_photo_url: z.string().max(300).default(''),
  stage: z.enum(['both', 'before', 'after', 'booking']),
  required: z.boolean().default(true),
  sort_order: z.coerce.number().int().min(1).max(999),
  active: z.boolean().default(true),
});

const putSchema = z.object({
  checkpoints: z.array(checkpointSchema).min(1),
});

export async function GET() {
  const repo = getRepository();
  const checkpoints = await repo.listCheckpoints();
  return NextResponse.json({ checkpoints });
}

export async function PUT(req: NextRequest) {
  const session = await getSessionFromRequest();
  if (!session || session.role !== 'admin') {
    return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
  }

  const json = await req.json();
  const parsed = putSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid checkpoints list' },
      { status: 400 }
    );
  }

  const repo = getRepository();
  const saved = await repo.saveCheckpoints(parsed.data.checkpoints);
  await repo.appendAudit({
    timestamp: new Date().toISOString(),
    actor_id: session.resident_id,
    action: 'CHECKPOINTS_UPDATED',
    booking_id: '',
    status: 'ok',
    details: `Saved ${saved.length} photo checkpoints`,
  });

  return NextResponse.json({ ok: true, checkpoints: saved });
}
