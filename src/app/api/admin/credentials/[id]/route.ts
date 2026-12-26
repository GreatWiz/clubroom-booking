import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isErrorResponse, requireAdmin } from '@/lib/auth/guards';
import { markCredentialDone } from '@/lib/registry/service';

const schema = z.object({
  status: z.enum(['active', 'revoked']),
  externalRef: z.string().max(80).optional().default(''),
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
    return NextResponse.json({ error: 'סטטוס לא תקין' }, { status: 400 });
  }

  const result = await markCredentialDone(
    auth.resident,
    id,
    parsed.data.status,
    parsed.data.externalRef
  );
  if (result.error) {
    return NextResponse.json({ error: result.error }, { status: 404 });
  }
  return NextResponse.json({ ok: true, credential: result.credential });
}
