import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getClientIp } from '@/lib/security/rate-limit';
import { verifyRegistrationOtp } from '@/lib/registry/service';

const schema = z.object({
  challengeToken: z.string().min(10),
  code: z.string().trim().regex(/^\d{6}$/, 'יש להזין קוד בן 6 ספרות'),
});

export async function POST(req: NextRequest) {
  const json = await req.json().catch(() => null);
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'נתוני אימות לא תקינים' },
      { status: 400 }
    );
  }
  const result = await verifyRegistrationOtp(
    parsed.data.challengeToken,
    parsed.data.code,
    getClientIp(req.headers)
  );
  if (!result.ok) {
    const headers: Record<string, string> = {};
    if (result.status === 429 && result.retryAfterSeconds) {
      headers['Retry-After'] = String(result.retryAfterSeconds);
    }
    return NextResponse.json({ error: result.error }, { status: result.status || 400, headers });
  }
  return NextResponse.json(
    {
      ok: true,
      registrationToken: result.registrationToken,
      email: result.email,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
