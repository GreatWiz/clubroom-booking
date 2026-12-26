import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isErrorResponse, requireResident, resolveApartmentMembership } from '@/lib/auth/guards';
import { getRepository } from '@/lib/sheets/repository';
import { endorseTenantRequest } from '@/lib/registry/service';
import { consume } from '@/lib/security/rate-limit';

const schema = z.object({
  decision: z.enum(['approve', 'reject']),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ requestId: string }> }
) {
  const auth = await requireResident('יש להתחבר.');
  if (isErrorResponse(auth)) return auth;

  if (!auth.isAdmin) {
    const rl = await consume(`apt:endorse:${auth.resident.resident_id}`, {
      limit: 20,
      windowMs: 24 * 60 * 60 * 1000,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'בוצעו יותר מדי פעולות היום. נסו שוב מחר.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } }
      );
    }
  }

  const { requestId } = await context.params;
  const json = await req.json().catch(() => null);
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'החלטה לא תקינה' }, { status: 400 });
  }

  const targetReq = await getRepository().findRegistrationRequestById(requestId);
  if (!targetReq) {
    return NextResponse.json({ error: 'הבקשה לא נמצאה.' }, { status: 404 });
  }
  const owner = (await resolveApartmentMembership(auth, targetReq.apartment)) ?? auth.resident;

  const result = await endorseTenantRequest(owner, requestId, parsed.data.decision);
  if (result.error) {
    return NextResponse.json({ error: result.error }, { status: 403 });
  }
  return NextResponse.json({ ok: true, request: result.request });
}
