import { NextRequest, NextResponse } from 'next/server';
import { isErrorResponse, requireResident } from '@/lib/auth/guards';
import { getRepository } from '@/lib/sheets/repository';
import { buildBookingIcs } from '@/lib/notifications/ics';
import { getConfig } from '@/lib/config';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireResident();
  if (isErrorResponse(auth)) return auth;

  const { id } = await context.params;
  const repo = getRepository();
  const [booking, settings] = await Promise.all([
    repo.findBookingById(id),
    repo.getSettings(),
  ]);
  if (!booking) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (!auth.isAdmin && booking.resident_id !== auth.resident.resident_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const ics = buildBookingIcs(booking, settings, getConfig().NEXT_PUBLIC_APP_URL);
  return new NextResponse(ics, {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="clubroom-${booking.date}.ics"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
