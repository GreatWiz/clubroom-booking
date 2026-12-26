import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isErrorResponse, requireResident, resolveApartmentMembership } from '@/lib/auth/guards';
import { submitAccessChangeRequest } from '@/lib/registry/service';
import { isValidSystemCredentialPair } from '@/lib/access/quotas';
import { consume } from '@/lib/security/rate-limit';

const schema = z
  .object({
    apartment: z.string().trim().min(1).max(20).optional(),
    system: z.enum(['parking', 'intercom']),
    action: z.enum(['add', 'replace', 'remove']),
    credentialType: z.enum(['gate_phone', 'license_plate', 'intercom_phone']),
    value: z.string().trim().max(30).optional(),
    label: z.string().trim().max(60).optional(),
    intercomDisplayName: z.string().trim().max(60).optional(),
    replacesCredentialId: z.string().trim().max(60).optional(),
  })
  .refine((d) => isValidSystemCredentialPair(d.system, d.credentialType), {
    message: 'התאמת מערכת וסוג זיהוי אינה תקינה.',
  });

export async function POST(req: NextRequest) {
  const auth = await requireResident('יש להתחבר כדי להגיש בקשת שינוי גישה.');
  if (isErrorResponse(auth)) return auth;

  if (!auth.isAdmin) {
    const rl = await consume(`apt:access:${auth.resident.resident_id}`, {
      limit: 15,
      windowMs: 24 * 60 * 60 * 1000,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'נשלחו יותר מדי בקשות עדכון היום. נסו שוב מחר או פנו לוועד הבית.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } }
      );
    }
  }

  const json = await req.json().catch(() => null);
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'נתונים לא תקינים' },
      { status: 400 }
    );
  }

  const apartment = parsed.data.apartment || auth.resident.apartment;
  const actor = await resolveApartmentMembership(auth, apartment);
  if (!actor) {
    return NextResponse.json({ error: 'אין הרשאה לעדכן גישות לדירה זו.' }, { status: 403 });
  }

  const result = await submitAccessChangeRequest(actor, {
    ...parsed.data,
    apartment,
  });

  if (result.error) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  return NextResponse.json(
    { ok: true, request: result.request, revokedCount: result.revokedCount },
    { status: 201 }
  );
}
