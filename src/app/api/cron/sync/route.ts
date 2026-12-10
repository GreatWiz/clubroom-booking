import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getConfig } from '@/lib/config';
import { getAuthContext } from '@/lib/auth/guards';
import { runScheduledSync } from '@/lib/bookings/service';

function hasValidCronSecret(req: NextRequest): boolean {
  const secret = getConfig().CRON_SECRET;
  const auth = req.headers.get('authorization') || '';
  if (!secret || !auth.startsWith('Bearer ')) return false;
  const given = crypto.createHash('sha256').update(auth.slice(7).trim()).digest();
  const expected = crypto.createHash('sha256').update(secret).digest();
  return crypto.timingSafeEqual(given, expected);
}

/** Browsers send Sec-Fetch-Site; reject cross-site requests that ride on the admin cookie. */
function isSameOriginRequest(req: NextRequest): boolean {
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.get('origin');
  if (origin) {
    const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
    try {
      if (!host || new URL(origin).host !== host) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** Vercel Cron: GET with `Authorization: Bearer $CRON_SECRET` only (no cookie auth on GET — SEC-14). */
export async function GET(req: NextRequest) {
  if (!hasValidCronSecret(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const summary = await runScheduledSync();
  return NextResponse.json({ ok: true, summary });
}

/** Manual "run sync now" from the committee console: POST + active admin + same origin, or the cron secret. */
export async function POST(req: NextRequest) {
  if (!hasValidCronSecret(req)) {
    if (!isSameOriginRequest(req)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const auth = await getAuthContext();
    if (!auth?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }
  const summary = await runScheduledSync();
  return NextResponse.json({ ok: true, summary });
}
