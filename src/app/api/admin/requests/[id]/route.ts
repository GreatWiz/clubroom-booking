import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isErrorResponse, requireAdmin } from '@/lib/auth/guards';
import { reviewRegistrationRequest } from '@/lib/registry/service';

const schema = z.object({
  decision: z.enum(['approve', 'reject']),
  reviewNote: z.string().max(300).optional().default(''),
});

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin();
  if (isErrorResponse(auth)) return auth;

  const { id } = await context.params;
  const json = await req.json().catch(() => null);
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'החלטה לא תקינה' }, { status: 400 });
  }

  const result = await reviewRegistrationRequest(
    auth.resident,
    id,
    parsed.data.decision,
    parsed.data.reviewNote
  );
  if (result.error) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  return NextResponse.json({
    ok: true,
    request: result.request,
    resident: result.resident,
    createdCredentials: result.createdCredentials ?? [],
    cancelledBookings: result.cancelledBookings,
    queuedRevocations: result.queuedRevocations,
  });
}
