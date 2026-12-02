import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth/session';
import { getRepository } from '@/lib/sheets/repository';
import { retryNukiKey } from '@/lib/bookings/service';

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getSessionFromRequest();
  if (!session || session.role !== 'admin') {
    return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
  }

  const { id } = await context.params;
  const admin = await getRepository().findResidentById(session.resident_id);
  if (!admin) return NextResponse.json({ error: 'Admin not found' }, { status: 403 });

  try {
    const updated = await retryNukiKey(admin, id);
    return NextResponse.json({ ok: true, booking: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Retry failed' },
      { status: 500 }
    );
  }
}
