import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isErrorResponse, requireAdmin, requireResident } from '@/lib/auth/guards';
import { LIMITS, checkLimit, consume } from '@/lib/security/rate-limit';
import { serverText } from '@/lib/i18n/server-texts';
import { getRepository } from '@/lib/sheets/repository';
import { approveOrRejectBooking, cancelBooking } from '@/lib/bookings/service';

const patchSchema = z.object({
  action: z.enum(['approve', 'reject']),
  admin_notes: z.string().max(300).optional().default(''),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireResident();
  if (isErrorResponse(auth)) return auth;

  const { id } = await context.params;
  const repo = getRepository();
  const booking = await repo.findBookingById(id);
  if (!booking) {
    return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
  }
  if (!auth.isAdmin && booking.resident_id !== auth.resident.resident_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const [photos, checkpoints, settings] = await Promise.all([
    repo.listPhotos(booking.booking_id),
    repo.listCheckpoints(),
    repo.getSettings(),
  ]);

  return NextResponse.json({
    booking,
    photos,
    checkpoints: checkpoints.filter((c) => c.active),
    settings,
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin();
  if (isErrorResponse(auth)) return auth;
  const admin = auth.resident;

  const { id } = await context.params;

  const json = await req.json();
  const parsed = patchSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid approval payload' }, { status: 400 });
  }

  try {
    const updated = await approveOrRejectBooking(
      admin,
      id,
      parsed.data.action,
      parsed.data.admin_notes
    );
    return NextResponse.json({ ok: true, booking: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireResident();
  if (isErrorResponse(auth)) return auth;
  const actor = auth.resident;

  const { id } = await context.params;

  if (!auth.isAdmin) {
    const churn = await checkLimit(`booking:cancel:${actor.resident_id}`, LIMITS.bookingCancelDay);
    if (!churn.allowed) {
      return NextResponse.json(
        { error: await serverText('errors.tooManyCancels') },
        { status: 429, headers: { 'Retry-After': String(churn.retryAfterSeconds) } }
      );
    }
  }

  try {
    const updated = await cancelBooking(actor, id);
    if (!auth.isAdmin) {
      await consume(`booking:cancel:${actor.resident_id}`, LIMITS.bookingCancelDay);
    }
    return NextResponse.json({ ok: true, booking: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to cancel booking';
    const status = message === 'Forbidden' ? 403 : message === 'Booking not found' ? 404 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
