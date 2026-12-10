import { NextRequest, NextResponse, after } from 'next/server';
import { z } from 'zod';
import { requestLoginCode } from '@/lib/auth/login-flow';
import { getClientIp } from '@/lib/security/rate-limit';

const bodySchema = z.object({
  identifier: z.string().trim().min(3, 'Enter your email address or phone number').max(120),
});

export async function POST(req: NextRequest) {
  try {
    const json = await req.json().catch(() => null);
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid input' },
        { status: 400 }
      );
    }

    const result = await requestLoginCode({
      identifier: parsed.data.identifier,
      ip: getClientIp(req.headers),
    });

    if (result.deliver) {
      // Send the email after the response so registered and unknown identifiers take the
      // same time to answer (no timing oracle for resident enumeration — SEC-06).
      const deliver = result.deliver;
      after(async () => {
        try {
          await deliver();
        } catch (err) {
          console.error('[request-otp] delivery failed', err);
        }
      });
    }

    const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
    if (result.status === 429 && typeof result.body.retryAfterSeconds === 'number') {
      headers['Retry-After'] = String(result.body.retryAfterSeconds);
    }
    return NextResponse.json(result.body, { status: result.status, headers });
  } catch (err) {
    console.error('[request-otp]', err);
    return NextResponse.json({ error: 'Unable to send sign-in code.' }, { status: 500 });
  }
}
