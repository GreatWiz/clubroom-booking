import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getClientIp } from '@/lib/security/rate-limit';
import { requestRegistrationOtp } from '@/lib/registry/service';

const schema = z.object({
  email: z.string().trim().email('כתובת אימייל לא תקינה'),
});

export async function POST(req: NextRequest) {
  const json = await req.json().catch(() => null);
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'כתובת אימייל לא תקינה' },
      { status: 400 }
    );
  }
  const result = await requestRegistrationOtp(parsed.data.email, getClientIp(req.headers));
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
      challengeToken: result.challengeToken,
      demoCode: result.demoCode,
      resendAfterSeconds: result.resendAfterSeconds,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
