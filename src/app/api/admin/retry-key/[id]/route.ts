import { NextRequest, NextResponse } from 'next/server';
import { isErrorResponse, requireAdmin } from '@/lib/auth/guards';
import { retryNukiKey } from '@/lib/bookings/service';

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin();
  if (isErrorResponse(auth)) return auth;
  const admin = auth.resident;

  const { id } = await context.params;

  try {
    const updated = await retryNukiKey(admin, id);
    return NextResponse.json({ ok: true, booking: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Retry failed' },
      { status: 400 }
    );
  }
}
