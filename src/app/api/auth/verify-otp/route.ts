import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyLoginCode } from '@/lib/auth/login-flow';
import { buildSessionCookie, signSessionToken } from '@/lib/auth/session';
import { getRepository } from '@/lib/sheets/repository';
import { getClientIp } from '@/lib/security/rate-limit';
import { formatText, mergeTexts } from '@/lib/i18n/texts';

const bodySchema = z.object({
  challengeToken: z.string().min(10).max(2000),
  code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
});

export async function POST(req: NextRequest) {
  try {
    const json = await req.json().catch(() => null);
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid verification code' },
        { status: 400 }
      );
    }

    const verification = await verifyLoginCode({
      challengeToken: parsed.data.challengeToken,
      code: parsed.data.code,
      ip: getClientIp(req.headers),
    });
    if (!verification.ok) {
      return NextResponse.json(
        { error: verification.error },
        { status: verification.status, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const repo = getRepository();
    const resident = await repo.findResidentById(verification.residentId);
    if (!resident || resident.status !== 'active') {
      // Same response as a wrong code: never reveal account state.
      const texts = mergeTexts(await repo.getTexts().catch(() => ({})));
      return NextResponse.json({ error: formatText(texts, 'login.invalidCode') }, { status: 401 });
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
    response.headers.set('Cache-Control', 'no-store');
    response.cookies.set(buildSessionCookie(token));
    return response;
  } catch (err) {
    console.error('[verify-otp]', err);
    return NextResponse.json({ error: 'Verification failed.' }, { status: 500 });
  }
}
