import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyOtpChallenge } from '@/lib/auth/otp';
import { buildSessionCookie, signSessionToken } from '@/lib/auth/session';
import { getRepository } from '@/lib/sheets/repository';

const bodySchema = z.object({
  challengeToken: z.string().min(10),
  code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
});

export async function POST(req: NextRequest) {
  try {
    const json = await req.json();
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid verification code' },
        { status: 400 }
      );
    }

    const verification = verifyOtpChallenge(parsed.data.challengeToken, parsed.data.code);
    if (!verification.valid || !verification.residentId) {
      const msg =
        verification.reason === 'expired'
          ? 'This verification code has expired. Please request a new one.'
          : verification.reason === 'rate_limited'
            ? 'Too many incorrect attempts. Please request a new code.'
            : 'Invalid verification code. Please check and try again.';
      return NextResponse.json({ error: msg }, { status: 401 });
    }

    const repo = getRepository();
    const resident = await repo.findResidentById(verification.residentId);
    if (!resident || resident.status !== 'active') {
      return NextResponse.json({ error: 'Resident account is not active.' }, { status: 403 });
    }

    const token = await signSessionToken(resident);
    const response = NextResponse.json({
      ok: true,
      resident: {
        resident_id: resident.resident_id,
        full_name: resident.full_name,
        apartment: resident.apartment,
        email: resident.email,
        phone_e164: resident.phone_e164,
        role: resident.role,
      },
      // Also returned for future Capacitor native app Bearer storage
      token,
    });
    response.cookies.set(buildSessionCookie(token));
    return response;
  } catch (err) {
    console.error('[verify-otp]', err);
    return NextResponse.json({ error: 'Verification failed.' }, { status: 500 });
  }
}
