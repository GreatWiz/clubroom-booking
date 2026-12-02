import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSessionFromRequest } from '@/lib/auth/session';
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
  const session = await getSessionFromRequest();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await context.params;
  const repo = getRepository();
  const booking = await repo.findBookingById(id);
  if (!booking) {
    return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
  }
  if (session.role !== 'admin' && booking.resident_id !== session.resident_id) {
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
  const session = await getSessionFromRequest();
  if (!session || session.role !== 'admin') {
    return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
  }

  const { id } = await context.params;
  const repo = getRepository();
  const admin = await repo.findResidentById(session.resident_id);
  if (!admin) return NextResponse.json({ error: 'Admin not found' }, { status: 403 });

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
    return NextResponse.json({ error: String(err) }, { status: 400 });
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getSessionFromRequest();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await context.params;
  const repo = getRepository();
  const actor = await repo.findResidentById(session.resident_id);
  if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const updated = await cancelBooking(actor, id);
    return NextResponse.json({ ok: true, booking: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to cancel booking';
    const status = message === 'Forbidden' ? 403 : message === 'Booking not found' ? 404 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
