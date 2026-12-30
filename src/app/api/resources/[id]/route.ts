import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  isErrorResponse,
  requireClubroomAccess,
  resolveApartmentMembership,
} from '@/lib/auth/guards';
import { LIMITS, checkLimit, consume } from '@/lib/security/rate-limit';
import { serverText } from '@/lib/i18n/server-texts';
import { getRepository } from '@/lib/sheets/repository';
import { cancelResourceLoan, markResourceLoanReturned } from '@/lib/resources/service';

const patchLoanSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('cancel'),
    reason: z.string().max(250).optional(),
  }),
  z.object({
    action: z.literal('mark_returned'),
    return_note: z.string().max(250).optional(),
  }),
]);

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireClubroomAccess(
    'יש להתחבר כדי לעדכן בקשת ציוד או מקרר.',
    await serverText('errors.clubroomDisabled')
  );
  if (isErrorResponse(auth)) return auth;

  const { id } = await context.params;
  if (!id || id.length > 60) {
    return NextResponse.json({ error: 'מזהה בקשה לא תקין.' }, { status: 400 });
  }

  try {
    const json = await req.json();
    const parsed = patchLoanSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'פעולה לא תקינה.' },
        { status: 400 }
      );
    }

    const repo = getRepository();
    const existing = await repo.findResourceLoanById(id);
    if (!existing) {
      return NextResponse.json({ error: 'הבקשה לא נמצאה.' }, { status: 404 });
    }

    // Resolve apartment membership (or allow admin across any apartment)
    let actor = auth.resident;
    if (!auth.isAdmin) {
      const membership = await resolveApartmentMembership(auth, existing.apartment);
      if (!membership) {
        return NextResponse.json({ error: 'אין הרשאה לעדכן בקשה של דירה אחרת.' }, { status: 403 });
      }
      const settings = await repo.getSettings();
      const memberEligible =
        membership.clubroom_enabled !== false ||
        (membership.occupancy_role === 'non_resident_owner' &&
          settings.allow_non_resident_owner_clubroom);
      if (!memberEligible) {
        return NextResponse.json(
          { error: await serverText('errors.clubroomDisabled') },
          { status: 403 }
        );
      }
      actor = membership;
      const aptRateKey = `loan:mutate:apt:${membership.apartment.trim().toLowerCase()}`;
      const lim = await checkLimit(aptRateKey, LIMITS.loanMutateAptDay);
      if (!lim.allowed) {
        return NextResponse.json(
          { error: 'חרגת ממספר העדכונים היומי לדירה. נסה שוב מאוחר יותר.' },
          { status: 429, headers: { 'Retry-After': String(lim.retryAfterSeconds) } }
        );
      }
    }

    const result =
      parsed.data.action === 'cancel'
        ? await cancelResourceLoan(actor, id, parsed.data.reason ?? '')
        : await markResourceLoanReturned(actor, id, parsed.data.return_note ?? '');

    if (result.error || !result.loan) {
      return NextResponse.json(
        { error: result.error || 'לא ניתן לעדכן את הבקשה.' },
        { status: result.statusCode ?? 400 }
      );
    }

    if (!auth.isAdmin) {
      await consume(
        `loan:mutate:apt:${actor.apartment.trim().toLowerCase()}`,
        LIMITS.loanMutateAptDay
      );
    }

    const sanitizedLoan = {
      ...result.loan,
      nuki_pickup_code: '',
      nuki_return_code: '',
      admin_notes: auth.isAdmin ? result.loan.admin_notes : '',
    };

    return NextResponse.json(
      { ok: true, loan: sanitizedLoan },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'שגיאת שרת' },
      { status: 500 }
    );
  }
}
