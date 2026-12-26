import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthContext, isErrorResponse, requireClubroomAccess } from '@/lib/auth/guards';
import { LIMITS, checkLimit, consume } from '@/lib/security/rate-limit';
import { serverText } from '@/lib/i18n/server-texts';
import { getRepository } from '@/lib/sheets/repository';
import { createBookingForResident } from '@/lib/bookings/service';
import { getBookingEndDate } from '@/lib/bookings/rules';
import type { PublicCalendarEvent } from '@/lib/types';

const createSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  start_time: z.string().regex(/^\d{2}:\d{2}$/),
  end_time: z.string().regex(/^\d{2}:\d{2}$/),
  event_title: z.string().max(80).default('Private Event'),
  guests_count: z.coerce.number().int().min(1).max(200).default(10),
  accepted_rules: z.boolean(),
});

export async function GET() {
  // Suspended/removed residents are treated as anonymous (no PINs, no personal bookings). SEC-02/08.
  const auth = await getAuthContext();
  const viewerId = auth?.resident.resident_id;
  const isAdmin = Boolean(auth?.isAdmin);
  const repo = getRepository();
  const [settings, allBookings, checkpoints] = await Promise.all([
    repo.getSettings(),
    repo.listBookings(),
    repo.listCheckpoints(),
  ]);

  const calendar: PublicCalendarEvent[] = allBookings
    .filter((b) => b.status === 'confirmed' || b.status === 'pending')
    .map((b) => {
      const isMine = Boolean(viewerId && b.resident_id === viewerId);
      const showApt = isMine || isAdmin || settings.show_apartment_on_calendar;
      return {
        booking_id: b.booking_id,
        date: b.date,
        end_date: getBookingEndDate(b),
        start_time: b.start_time,
        end_time: b.end_time,
        start_iso: b.start_iso,
        end_iso: b.end_iso,
        status: b.status,
        label: isMine
          ? b.event_title || `ההזמנה שלך (דירה ${b.apartment})`
          : showApt
            ? `שמור · דירה ${b.apartment}`
            : b.status === 'pending'
              ? 'ממתין לאישור'
              : 'שמור',
        is_mine: isMine,
        apartment: showApt ? b.apartment : undefined,
      };
    });

  const myBookings = viewerId
    ? allBookings
        .filter((b) => b.resident_id === viewerId)
        .sort((a, b) => b.start_iso.localeCompare(a.start_iso))
    : [];

  return NextResponse.json({
    settings,
    calendar,
    myBookings,
    checkpoints: checkpoints.filter((c) => c.active),
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireClubroomAccess(
    'Please sign in to book the club room.',
    await serverText('errors.clubroomDisabled')
  );
  if (isErrorResponse(auth)) return auth;
  const resident = auth.resident;

  if (!auth.isAdmin) {
    const churn = await checkLimit(`booking:create:${resident.resident_id}`, LIMITS.bookingCreateDay);
    if (!churn.allowed) {
      return NextResponse.json(
        { error: await serverText('errors.tooManyBookings') },
        { status: 429, headers: { 'Retry-After': String(churn.retryAfterSeconds) } }
      );
    }
  }

  try {
    const json = await req.json();
    const parsed = createSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid booking details' },
        { status: 400 }
      );
    }

    const result = await createBookingForResident(resident, parsed.data);
    if (result.error || !result.booking) {
      return NextResponse.json({ error: result.error || 'Could not create booking' }, { status: 409 });
    }

    if (!auth.isAdmin) {
      await consume(`booking:create:${resident.resident_id}`, LIMITS.bookingCreateDay);
    }
    return NextResponse.json({ ok: true, booking: result.booking }, { status: 201 });
  } catch (err) {
    console.error('[POST /api/bookings]', err);
    return NextResponse.json({ error: 'Failed to create booking.' }, { status: 500 });
  }
}
