import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isErrorResponse, requireResident, resolveApartmentMembership } from '@/lib/auth/guards';
import { getRepository } from '@/lib/sheets/repository';
import { offboardResident, submitMoveOutRequest } from '@/lib/registry/service';
import { consume } from '@/lib/security/rate-limit';

const schema = z.object({
  resident_id: z.string().trim().min(2).max(60),
  reason: z.string().trim().max(150).optional(),
});

export async function POST(req: NextRequest) {
  const auth = await requireResident('יש להתחבר.');
  if (isErrorResponse(auth)) return auth;

  const json = await req.json().catch(() => null);
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'נתוני דייר לא תקינים' }, { status: 400 });
  }

  const reason = parsed.data.reason || 'דיווח סיום שכירות / מעבר דירה';

  // Only the committee (admin) may execute resident offboarding directly.
  // Non-admin owners/residents submit a move_out request awaiting committee approval.
  if (!auth.isAdmin) {
    const rl = await consume(`apt:moveout:${auth.resident.resident_id}`, {
      limit: 10,
      windowMs: 24 * 60 * 60 * 1000,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'נשלחו יותר מדי דיווחים היום. נסו שוב מחר או פנו לוועד הבית.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } }
      );
    }

    const target = await getRepository().findResidentById(parsed.data.resident_id);
    if (!target) {
      return NextResponse.json({ error: 'הדייר לא נמצא.' }, { status: 404 });
    }
    const actor = (await resolveApartmentMembership(auth, target.apartment)) ?? auth.resident;

    const submitted = await submitMoveOutRequest(actor, parsed.data.resident_id, reason);
    if (submitted.error) {
      return NextResponse.json({ error: submitted.error }, { status: 403 });
    }
    return NextResponse.json(
      {
        ok: true,
        mode: 'pending_committee',
        request: submitted.request,
      },
      { status: 201 }
    );
  }

  const result = await offboardResident(auth.resident, parsed.data.resident_id, reason);
  if (result.error) {
    return NextResponse.json({ error: result.error }, { status: 403 });
  }
  return NextResponse.json({
    ok: true,
    mode: 'executed',
    resident: result.resident,
    cancelledBookings: result.cancelledBookings,
    queuedRevocations: result.queuedRevocations,
  });
}
