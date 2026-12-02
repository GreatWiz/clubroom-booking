import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth/session';
import { getRepository } from '@/lib/sheets/repository';
import { buildBookingIcs } from '@/lib/notifications/ics';
import { getConfig } from '@/lib/config';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getSessionFromRequest();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id } = await context.params;
  const repo = getRepository();
  const [booking, settings] = await Promise.all([
    repo.findBookingById(id),
    repo.getSettings(),
  ]);
  if (!booking) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (session.role !== 'admin' && booking.resident_id !== session.resident_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const ics = buildBookingIcs(booking, settings, getConfig().NEXT_PUBLIC_APP_URL);
  return new NextResponse(ics, {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="clubroom-${booking.date}.ics"`,
    },
  });
}
