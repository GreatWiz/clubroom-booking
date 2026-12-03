import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSessionFromRequest } from '@/lib/auth/session';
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
  const session = await getSessionFromRequest();
  const repo = getRepository();
  const [settings, allBookings, checkpoints] = await Promise.all([
    repo.getSettings(),
    repo.listBookings(),
    repo.listCheckpoints(),
  ]);

  const calendar: PublicCalendarEvent[] = allBookings
    .filter((b) => b.status === 'confirmed' || b.status === 'pending')
    .map((b) => {
      const isMine = Boolean(session && b.resident_id === session.resident_id);
      const isAdmin = session?.role === 'admin';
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

  const myBookings = session
    ? allBookings
        .filter((b) => b.resident_id === session.resident_id)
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
  const session = await getSessionFromRequest();
  if (!session) {
    return NextResponse.json({ error: 'Please sign in to book the club room.' }, { status: 401 });
  }

  const repo = getRepository();
  const resident = await repo.findResidentById(session.resident_id);
  if (!resident || resident.status !== 'active') {
    return NextResponse.json({ error: 'Resident account is not active.' }, { status: 403 });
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

    return NextResponse.json({ ok: true, booking: result.booking }, { status: 201 });
  } catch (err) {
    console.error('[POST /api/bookings]', err);
    return NextResponse.json({ error: 'Failed to create booking.' }, { status: 500 });
  }
}
