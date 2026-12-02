import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getConfig } from '@/lib/config';
import {
  checkOtpRequestRateLimit,
  createOtpChallenge,
  normalizeIdentifier,
} from '@/lib/auth/otp';
import { getRepository } from '@/lib/sheets/repository';
import { sendLoginOtpNotification } from '@/lib/notifications/router';

const bodySchema = z.object({
  identifier: z.string().min(3, 'Enter your email address or phone number'),
});

export async function POST(req: NextRequest) {
  try {
    const json = await req.json();
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid input' },
        { status: 400 }
      );
    }

    const normalized = normalizeIdentifier(parsed.data.identifier);
    if (!checkOtpRequestRateLimit(normalized.value)) {
      return NextResponse.json(
        { error: 'Too many code requests. Please wait a few minutes and try again.' },
        { status: 429 }
      );
    }

    const repo = getRepository();
    const [resident, settings] = await Promise.all([
      repo.findResidentByIdentifier(parsed.data.identifier),
      repo.getSettings(),
    ]);

    if (!resident || resident.status !== 'active') {
      // Return a helpful message in Demo Mode, generic response in production
      if (getConfig().DEMO_MODE) {
        return NextResponse.json(
          {
            error:
              'Resident not found in demo directory. Try admin@oakwood.house, dana@oakwood.house, or +972502222222.',
          },
          { status: 404 }
        );
      }
      return NextResponse.json({
        ok: true,
        message: 'If this email or phone is registered to an active resident, a 6-digit code has been sent.',
      });
    }

    const challenge = createOtpChallenge(resident.resident_id);
    await sendLoginOtpNotification(resident, challenge.code, settings);

    const cfg = getConfig();
    return NextResponse.json({
      ok: true,
      challengeToken: challenge.challengeToken,
      channel: 'email',
      maskedDestination: resident.email.replace(/(^.).+(@.+)/, '$1***$2'),
      // Expose code ONLY in Demo Mode + console email provider so local testing works seamlessly
      demoCode: cfg.DEMO_MODE && cfg.EMAIL_PROVIDER === 'console' ? challenge.code : undefined,
    });
  } catch (err) {
    console.error('[request-otp]', err);
    return NextResponse.json({ error: 'Unable to send sign-in code.' }, { status: 500 });
  }
}
